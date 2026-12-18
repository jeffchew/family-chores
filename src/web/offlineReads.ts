// Read-through cache for API GETs, so the app can show what it saw last when there is no signal.
// Permanent.
//
// Why it lives in the app and not in the service worker: the session cookie is HttpOnly, so a
// service worker cannot tell whose response it is holding. Keeping the copies here, keyed by the
// signed-in person, means one person's data is never shown to another and a sign-out can wipe it
// (ADR 0023, spec section 6).
//
// Written without browser types, like offlineQueue.ts, so tests can run it with a Map as the store.

// Where saved answers are kept. IndexedDB in the app, a Map in tests.
export interface ReadStore {
  get(key: string): Promise<unknown>;
  put(key: string, value: unknown): Promise<void>;
}

// Bounds for cached GET answers so date-parameterized views (?date=YYYY-MM-DD) cannot grow
// device storage forever.
export const READ_CACHE_TTL_MS = 14 * 24 * 60 * 60 * 1000;
export const READ_CACHE_MAX_ENTRIES = 100;

// Envelope stored in IndexedDB around each cached GET answer. Recognizable via a sentinel field
// so legacy unwrapped entries saved before this change still read cleanly.
export interface CachedReadEnvelope {
  __cachedRead: 1;
  savedAt: number;
  value: unknown;
}

export function isCachedReadEnvelope(raw: unknown): raw is CachedReadEnvelope {
  return (
    typeof raw === 'object' &&
    raw !== null &&
    '__cachedRead' in raw &&
    (raw as { __cachedRead?: unknown }).__cachedRead === 1 &&
    'savedAt' in raw &&
    typeof (raw as { savedAt?: unknown }).savedAt === 'number' &&
    'value' in raw
  );
}

/** Wraps a cached GET answer with the timestamp it was saved. */
export function wrapCachedRead(value: unknown, nowMs: number = Date.now()): CachedReadEnvelope {
  return { __cachedRead: 1, savedAt: nowMs, value };
}

/**
 * Unwraps a stored read entry, returning `undefined` when missing or older than `ttlMs`.
 * Legacy unwrapped entries are returned as-is so existing offline copies survive an upgrade.
 */
export function unwrapCachedRead(
  raw: unknown,
  nowMs: number = Date.now(),
  ttlMs: number = READ_CACHE_TTL_MS,
): unknown {
  if (raw === undefined) return undefined;
  if (!isCachedReadEnvelope(raw)) return raw;
  if (nowMs - raw.savedAt > ttlMs) return undefined;
  return raw.value;
}

export interface CachedReadMeta {
  key: string;
  // Epoch ms when saved, or null for a legacy unwrapped record.
  savedAt: number | null;
}

/**
 * Selects keys to evict from the read cache:
 * 1. Entries older than `ttlMs`.
 * 2. If more than `maxEntries` remain, the oldest entries first (legacy records with `savedAt: null`
 *    evict first, and `'me'` evicts last so offline startup still knows who is signed in).
 */
export function selectKeysToEvict(
  entries: readonly CachedReadMeta[],
  nowMs: number = Date.now(),
  opts: { maxEntries?: number; ttlMs?: number } = {},
): string[] {
  const maxEntries = opts.maxEntries ?? READ_CACHE_MAX_ENTRIES;
  const ttlMs = opts.ttlMs ?? READ_CACHE_TTL_MS;
  const toDelete: string[] = [];
  const live: CachedReadMeta[] = [];

  for (const entry of entries) {
    if (entry.savedAt !== null && nowMs - entry.savedAt > ttlMs) {
      toDelete.push(entry.key);
    } else {
      live.push(entry);
    }
  }

  if (live.length > maxEntries) {
    live.sort((a, b) => {
      if (a.key === 'me' && b.key !== 'me') return 1;
      if (b.key === 'me' && a.key !== 'me') return -1;
      const aTime = a.savedAt ?? -Infinity;
      const bTime = b.savedAt ?? -Infinity;
      if (aTime !== bTime) return aTime - bTime;
      return a.key.localeCompare(b.key);
    });
    const excess = live.length - maxEntries;
    for (let i = 0; i < excess; i += 1) {
      const item = live[i];
      if (item) toDelete.push(item.key);
    }
  }

  return toDelete;
}

// The saved answer for a request, and whether it came from the device instead of the Worker.
export interface ReadResult<T> {
  value: T;
  fromCache: boolean;
}

/**
 * The key a GET is saved under. `/api/me` has no person yet when the app starts offline, so it
 * has a key of its own. Everything else is keyed by the person, or is not saved at all (null)
 * when nobody is known, so an answer can never be filed under the wrong person.
 */
export function readKey(userId: number | null, path: string): string | null {
  if (path === '/api/me') return 'me';
  return userId === null ? null : `${userId}:${path}`;
}

/**
 * Asks the Worker first and saves the answer. When the Worker cannot be reached (`isOutage` says
 * so for this error) it hands back the last saved answer instead, or rethrows when there is none.
 * Any other error, such as a 403 or a 404, is a real answer and is passed on untouched, so
 * the cache never hides a refusal.
 * `isCurrent` guards against a sign-out or session change while `load` is in flight: if the
 * session moved on, the late answer is not written back into the store and no cached copy is read.
 * A broken store (IndexedDB blocked in a private window) only turns the cache off.
 */
export async function readThrough<T>(
  store: ReadStore,
  key: string | null,
  load: () => Promise<T>,
  isOutage: (e: unknown) => boolean,
  isCurrent: () => boolean = () => true,
): Promise<ReadResult<T>> {
  try {
    const value = await load();
    if (key !== null && isCurrent()) await store.put(key, value).catch(() => undefined);
    return { value, fromCache: false };
  } catch (e) {
    if (key === null || !isOutage(e) || !isCurrent()) throw e;
    const saved = await store.get(key).catch(() => undefined);
    if (saved === undefined || !isCurrent()) throw e;
    return { value: saved as T, fromCache: true };
  }
}
