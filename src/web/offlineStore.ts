// IndexedDB storage for the offline features: saved answers (reads) and saved taps (the queue).
// Permanent.
//
// Why it exists: offlineReads.ts and offlineQueue.ts only describe what to keep and when to send.
// This file is where it is kept on the device. IndexedDB is used because localStorage is small,
// blocks the page and only holds strings, and the service worker cannot hold per-person data
// (ADR 0023).
//
// Every call opens the database the same way and can fail (a private window, a full disk). Callers
// treat a failure as "no offline copy", never as a reason to break the screen.

import type { QueuedSubmit, QueueStore } from './offlineQueue';
import {
  isCachedReadEnvelope,
  selectKeysToEvict,
  unwrapCachedRead,
  wrapCachedRead,
  type CachedReadMeta,
  type ReadStore,
} from './offlineReads';

// The database and its two stores. Bump DB_VERSION whenever object stores or indexes change.
const DB_NAME = 'family-chores';
const DB_VERSION = 1;
const READS = 'reads';
const QUEUE = 'queue';

// Prune the offline read store periodically rather than scanning every entry on every single GET.
const PRUNE_EVERY_PUTS = 25;
const PRUNE_INTERVAL_MS = 5 * 60 * 1000;
let putsSincePrune = 0;
let lastPrunedAt = 0;

/**
 * Opens the database, creating the stores the first time. Kept as a promise so each call
 * waits for the same open instead of racing a second one, and cleared if the connection closes
 * or another tab triggers a version change.
 */
let opening: Promise<IDBDatabase> | null = null;
function openDb(): Promise<IDBDatabase> {
  if (opening) return opening;
  const promise = new Promise<IDBDatabase>((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      // Saved answers: the key is made by readKey(), so the store has no key path of its own.
      if (!db.objectStoreNames.contains(READS)) {
        db.createObjectStore(READS);
      }
      // Saved taps: `seq` is the arrival order and is handed out by the store.
      if (!db.objectStoreNames.contains(QUEUE)) {
        const queue = db.createObjectStore(QUEUE, { keyPath: 'seq', autoIncrement: true });
        queue.createIndex('userId', 'userId');
      }
    };
    req.onsuccess = () => {
      const db = req.result;
      const resetIfCurrent = () => {
        if (opening === promise) opening = null;
      };
      db.onclose = resetIfCurrent;
      db.onversionchange = () => {
        db.close();
        resetIfCurrent();
      };
      resolve(db);
    };
    req.onerror = () => {
      // Forget the failed open so the next call can try again.
      if (opening === promise) opening = null;
      reject(req.error ?? new Error('indexeddb_open_failed'));
    };
    req.onblocked = () => {
      if (opening === promise) opening = null;
      reject(new Error('indexeddb_open_blocked'));
    };
  });
  opening = promise;
  return promise;
}

/**
 * Runs one request inside a transaction on an already-open database and resolves once the
 * transaction has committed, so a caller never sees a write that is not on disk yet.
 */
function runWithDb<T>(
  db: IDBDatabase,
  store: string,
  mode: IDBTransactionMode,
  action: (s: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const req = action(tx.objectStore(store));
    tx.oncomplete = () => resolve(req.result);
    tx.onerror = () => reject(tx.error ?? new Error('indexeddb_failed'));
    tx.onabort = () => reject(tx.error ?? new Error('indexeddb_aborted'));
  });
}

/** Opens the database if needed, then runs one request inside a transaction. */
async function run<T>(
  store: string,
  mode: IDBTransactionMode,
  action: (s: IDBObjectStore) => IDBRequest<T>,
): Promise<T> {
  return runWithDb(await openDb(), store, mode, action);
}

// Bumped synchronously whenever saved reads are wiped, so a put that was awaiting openDb() before
// clearReads() ran cannot open a transaction afterwards and write stale data back.
let readsGeneration = 0;

// Saved answers for offlineReads.ts. Entries are wrapped with a timestamp and pruned to a TTL
// and max entry cap so date-parameterized GETs (?date=...) do not grow unboundedly.
export const readStore: ReadStore = {
  get: async (key) => {
    const raw = await run<unknown>(READS, 'readonly', (s) => s.get(key));
    return unwrapCachedRead(raw);
  },
  put: async (key, value) => {
    const gen = readsGeneration;
    const db = await openDb();
    if (gen !== readsGeneration) return;
    const now = Date.now();
    putsSincePrune += 1;
    const shouldPrune =
      putsSincePrune >= PRUNE_EVERY_PUTS || now - lastPrunedAt >= PRUNE_INTERVAL_MS;
    if (shouldPrune) {
      putsSincePrune = 0;
      lastPrunedAt = now;
    }
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(READS, 'readwrite');
      const store = tx.objectStore(READS);
      store.put(wrapCachedRead(value, now), key);

      if (shouldPrune) {
        const entries: CachedReadMeta[] = [];
        const cursorReq = store.openCursor();
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          if (cursor) {
            const raw: unknown = cursor.value;
            entries.push({
              key: String(cursor.key),
              savedAt: isCachedReadEnvelope(raw) ? raw.savedAt : null,
            });
            cursor.continue();
            return;
          }
          for (const staleKey of selectKeysToEvict(entries, now)) {
            store.delete(staleKey);
          }
        };
      }

      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error ?? new Error('indexeddb_failed'));
      tx.onabort = () => reject(tx.error ?? new Error('indexeddb_aborted'));
    });
  },
};

// Saved taps for offlineQueue.ts. `list` queries the `userId` index and returns one person's taps
// oldest first, which is the order of `seq`, so replay order is arrival order.
export const queueStore: QueueStore = {
  list: async (userId) => {
    const rows = await run<QueuedSubmit[]>(QUEUE, 'readonly', (s) =>
      s.index('userId').getAll(userId),
    );
    return rows.sort((a, b) => a.seq - b.seq);
  },
  add: async (entry) => {
    await run(QUEUE, 'readwrite', (s) => s.add(entry));
  },
  remove: async (seq) => {
    await run(QUEUE, 'readwrite', (s) => s.delete(seq));
  },
};

/**
 * Forgets every saved answer. Called on sign-out and when the session turns out to be gone, so a
 * shared phone never opens offline into the last person's data. The queue is not touched: a tap
 * that was not sent yet is still that kid's and is sent after they sign in again (ADR 0023).
 */
export async function clearReads(): Promise<void> {
  readsGeneration += 1;
  try {
    await run(READS, 'readwrite', (s) => s.clear());
  } catch {
    // Nothing was saved, or storage is blocked. Either way there is nothing to wipe.
  }
}
