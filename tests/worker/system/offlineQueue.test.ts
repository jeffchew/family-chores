// Tests for the offline "I did it" queue and the offline read cache. Permanent.
//
// Why: spec section 6 (AC7) promises a tap made with no signal is recorded once when the phone is
// back online, a tap over the cap is reported instead of lost, and one person's saved screens are
// never shown to another. The replay code in src/web/offlineQueue.ts is browser-type-free, so it
// is run here against the real API (through `call`) with an in-memory store in place of IndexedDB.
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  createRefusalInbox,
  flushQueue,
  isRetryableStatus,
  outcomeFromStatus,
  refusedMessage,
  type QueuedSubmit,
  type QueueStore,
  type SendOutcome,
} from '../../../src/web/offline/offlineQueue';
import {
  readKey,
  readThrough,
  selectKeysToEvict,
  unwrapCachedRead,
  wrapCachedRead,
  type ReadStore,
} from '../../../src/web/offline/offlineReads';
import { call, resetAuthTables, signedIn, type Caller } from '../../helpers';

let parent: Caller;
let ava: Caller;
let ben: Caller;

// A queue kept in memory, with the same behaviour as the IndexedDB one: entries get a rising seq
// and are listed per person in arrival order.
function memoryQueue(): QueueStore & { all: () => QueuedSubmit[] } {
  let next = 1;
  let rows: QueuedSubmit[] = [];
  return {
    all: () => rows,
    list: (userId) => Promise.resolve(rows.filter((r) => r.userId === userId)),
    add: (entry) => {
      rows.push({ ...entry, seq: next++ });
      return Promise.resolve();
    },
    remove: (seq) => {
      rows = rows.filter((r) => r.seq !== seq);
      return Promise.resolve();
    },
  };
}

// Makes a chore and gives it to the kids, as the parent does in the app. Returns its id as the
// first kid sees it.
async function chore(title: string, maxPerPeriod: number, kids: Caller[]): Promise<number> {
  const t = await call('POST', '/api/admin/templates', {
    as: parent,
    body: { title, description: '', valueCents: 50, maxPerPeriod },
  });
  const templateId = ((await t.json()) as { id: number }).id;
  const a = await call('POST', '/api/admin/assignments', {
    as: parent,
    body: {
      templateId,
      kidIds: kids.map((k) => k.id),
      kind: 'recurring',
      cadence: { type: 'daily' },
    },
  });
  expect(a.status).toBe(201);
  const first = kids[0];
  if (!first) throw new Error('need a kid');
  const list = await call('GET', '/api/me/chores', { as: first });
  const found = ((await list.json()) as { chores: { id: number; title: string }[] }).chores.find(
    (c) => c.title === title,
  );
  if (!found) throw new Error(`expected ${title} in the kid's list`);
  return found.id;
}

// Builds a saved tap, as the app would when the phone has no signal.
function tap(who: Caller, choreId: number, title: string, clientId: string) {
  return { userId: who.id, choreId, title, clientId, comment: null, queuedAt: 0 };
}

// Sends one saved tap to the real API and records that a request was made.
function sender(as: Caller | undefined, calls: string[]) {
  return async (entry: QueuedSubmit): Promise<SendOutcome> => {
    calls.push(entry.clientId);
    const res = await call('POST', `/api/me/chores/${entry.choreId}/submit`, {
      ...(as ? { as } : {}),
      body: {
        clientId: entry.clientId,
        comment: entry.comment ?? undefined,
        tierLabel: entry.tierLabel ?? undefined,
      },
    });
    const code = res.ok ? null : ((await res.json()) as { error?: string }).error;
    return outcomeFromStatus(res.status, code ?? null);
  };
}

// How many submissions the Worker holds for a kid.
async function recorded(who: Caller): Promise<number> {
  const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM chore_submissions WHERE kid_id = ?')
    .bind(who.id)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

describe('offline queue replay', () => {
  beforeEach(async () => {
    await resetAuthTables();
    parent = await signedIn('parent', 'Pat');
    ava = await signedIn('kid', 'Ava');
    ben = await signedIn('kid', 'Ben');
  });

  it('syncs a saved tap exactly once, even if it is saved and replayed again', async () => {
    const id = await chore('Take out trash', 1, [ava]);
    const store = memoryQueue();
    await store.add(tap(ava, id, 'Take out trash', 'client-once-1'));

    const first = await flushQueue(store, ava.id, sender(ava, []));
    expect(first.sent).toHaveLength(1);
    expect(first.remaining).toBe(0);

    // The same tap comes back (a crash before removal, or a double save): same clientId.
    await store.add(tap(ava, id, 'Take out trash', 'client-once-1'));
    const second = await flushQueue(store, ava.id, sender(ava, []));
    expect(second.sent).toHaveLength(1);
    expect(second.refused).toHaveLength(0);

    expect(await recorded(ava)).toBe(1);
    expect(store.all()).toHaveLength(0);
  });

  it('sends in the order the taps were made', async () => {
    const a = await chore('Make bed', 1, [ava]);
    const b = await chore('Dishes', 1, [ava]);
    const store = memoryQueue();
    await store.add(tap(ava, b, 'Dishes', 'client-order-b'));
    await store.add(tap(ava, a, 'Make bed', 'client-order-a'));

    const calls: string[] = [];
    const result = await flushQueue(store, ava.id, sender(ava, calls));
    expect(calls).toEqual(['client-order-b', 'client-order-a']);
    expect(result.sent).toHaveLength(2);
    expect(await recorded(ava)).toBe(2);
  });

  it('reports a tap over the cap instead of losing it silently', async () => {
    const id = await chore('Take out trash', 1, [ava]);
    const store = memoryQueue();
    await store.add(tap(ava, id, 'Take out trash', 'client-cap-1'));
    await store.add(tap(ava, id, 'Take out trash', 'client-cap-2'));

    const result = await flushQueue(store, ava.id, sender(ava, []));
    expect(result.sent).toHaveLength(1);
    expect(result.refused).toHaveLength(1);
    const refused = result.refused[0];
    expect(refused?.code).toBe('cap_reached');
    expect(refusedMessage(refused?.entry.title ?? '', refused?.code ?? '')).toBe(
      '"Take out trash" was not recorded: limit reached.',
    );
    expect(store.all()).toHaveLength(0);
    expect(await recorded(ava)).toBe(1);
  });

  it('keeps the entries and stops when the Worker cannot be reached, then sends them later', async () => {
    const a = await chore('Make bed', 1, [ava]);
    const b = await chore('Dishes', 1, [ava]);
    const store = memoryQueue();
    await store.add(tap(ava, a, 'Make bed', 'client-retry-a'));
    await store.add(tap(ava, b, 'Dishes', 'client-retry-b'));

    const calls: string[] = [];
    const down = await flushQueue(store, ava.id, (entry) => {
      calls.push(entry.clientId);
      return Promise.resolve<SendOutcome>({ kind: 'retry' });
    });
    expect(down.remaining).toBe(2);
    expect(down.signedOut).toBe(false);
    expect(calls).toEqual(['client-retry-a']);
    expect(store.all()).toHaveLength(2);
    expect(await recorded(ava)).toBe(0);

    const back = await flushQueue(store, ava.id, sender(ava, []));
    expect(back.sent).toHaveLength(2);
    expect(back.signedOut).toBe(false);
    expect(await recorded(ava)).toBe(2);
  });

  it('keeps the entry when the session is gone', async () => {
    const id = await chore('Take out trash', 1, [ava]);
    const store = memoryQueue();
    await store.add(tap(ava, id, 'Take out trash', 'client-401-aaa'));

    const result = await flushQueue(store, ava.id, sender(undefined, []));
    expect(result.sent).toHaveLength(0);
    expect(result.remaining).toBe(1);
    expect(result.signedOut).toBe(true);
    expect(store.all()).toHaveLength(1);
    expect(await recorded(ava)).toBe(0);
  });

  it("never sends another person's saved taps", async () => {
    const id = await chore('Take out trash', 1, [ava, ben]);
    const store = memoryQueue();
    await store.add(tap(ava, id, 'Take out trash', 'client-other-1'));

    const calls: string[] = [];
    const result = await flushQueue(store, ben.id, sender(ben, calls));
    expect(calls).toEqual([]);
    expect(result.sent).toHaveLength(0);
    expect(store.all()).toHaveLength(1);
  });

  it('keeps the entry on 408 or 429 and sends it once the transient limit clears', async () => {
    const id = await chore('Take out trash', 1, [ava]);
    const store = memoryQueue();
    await store.add(tap(ava, id, 'Take out trash', 'client-429-1'));

    for (const status of [408, 429]) {
      const transient = await flushQueue(store, ava.id, () =>
        Promise.resolve(outcomeFromStatus(status, null)),
      );
      expect(transient.sent).toHaveLength(0);
      expect(transient.refused).toHaveLength(0);
      expect(transient.remaining).toBe(1);
      expect(transient.signedOut).toBe(false);
      expect(store.all()).toHaveLength(1);
    }

    const back = await flushQueue(store, ava.id, sender(ava, []));
    expect(back.sent).toHaveLength(1);
    expect(back.refused).toHaveLength(0);
    expect(store.all()).toHaveLength(0);
    expect(await recorded(ava)).toBe(1);
  });

  it('maps Worker answers to what to do with the entry', () => {
    expect(outcomeFromStatus(201, null)).toEqual({ kind: 'sent' });
    expect(outcomeFromStatus(200, null)).toEqual({ kind: 'sent' });
    expect(outcomeFromStatus(401, null)).toEqual({ kind: 'signed_out' });
    expect(outcomeFromStatus(408, null)).toEqual({ kind: 'retry' });
    expect(outcomeFromStatus(429, 'too_many_requests')).toEqual({ kind: 'retry' });
    expect(outcomeFromStatus(503, null)).toEqual({ kind: 'retry' });
    expect(outcomeFromStatus(409, 'cap_reached')).toEqual({ kind: 'refused', code: 'cap_reached' });
    expect(outcomeFromStatus(400, 'note_required')).toEqual({
      kind: 'refused',
      code: 'note_required',
    });
    expect(outcomeFromStatus(400, 'tier_required')).toEqual({
      kind: 'refused',
      code: 'tier_required',
    });
    expect(outcomeFromStatus(404, null)).toEqual({ kind: 'refused', code: 'unknown' });
    expect(refusedMessage('Read', 'note_required')).toBe(
      '"Read" was not recorded: a note is required.',
    );
    expect(refusedMessage('Wash dishes', 'tier_required')).toBe(
      '"Wash dishes" was not recorded: pick a current size option.',
    );
    expect(refusedMessage('Wash dishes', 'invalid_tier')).toBe(
      '"Wash dishes" was not recorded: pick a current size option.',
    );
  });

  it('replays a queued tiered + require-note submission and preserves tierLabel', async () => {
    await call('POST', '/api/admin/chores', {
      as: parent,
      body: {
        title: 'Wash dishes',
        description: '',
        valueCents: 25,
        maxPerPeriod: 2,
        requireNote: true,
        tiers: [
          { label: 'Small', valueCents: 25 },
          { label: 'Large', valueCents: 100 },
        ],
        kidIds: [ava.id],
        kind: 'recurring',
        cadence: { type: 'daily' },
      },
    });
    const list = await call('GET', '/api/me/chores', { as: ava });
    const id = ((await list.json()) as { chores: { id: number }[] }).chores[0]!.id;

    const store = memoryQueue();
    await store.add({
      userId: ava.id,
      choreId: id,
      title: 'Wash dishes',
      clientId: 'client-tier-offline-1',
      comment: 'Did dinner dishes',
      tierLabel: 'Large',
      queuedAt: 0,
    });

    const result = await flushQueue(store, ava.id, sender(ava, []));
    expect(result.sent).toHaveLength(1);
    expect(result.refused).toHaveLength(0);

    const pending = await call('GET', '/api/admin/submissions', { as: parent });
    const subs = (
      (await pending.json()) as {
        submissions: { tierLabel: string | null; valueCents: number; kidComment: string | null }[];
      }
    ).submissions;
    expect(subs[0]).toMatchObject({
      tierLabel: 'Large',
      valueCents: 100,
      kidComment: 'Did dinner dishes',
    });
  });

  it('classifies transient statuses as retryable and other 4xx statuses as final', () => {
    for (const status of [408, 429, 500, 502, 503, 504]) {
      expect(isRetryableStatus(status)).toBe(true);
    }
    for (const status of [400, 401, 403, 404, 409, 422]) {
      expect(isRetryableStatus(status)).toBe(false);
    }
  });

  it('runs a follow-up pass when a new tap is queued while a flush is already in flight', async () => {
    const a = await chore('Make bed', 1, [ava]);
    const b = await chore('Dishes', 1, [ava]);
    const store = memoryQueue();
    await store.add(tap(ava, a, 'Make bed', 'client-concurrent-a'));

    const calls: string[] = [];
    const realSend = sender(ava, calls);
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let blockedOnce = false;

    const gatedSend = async (entry: QueuedSubmit): Promise<SendOutcome> => {
      if (!blockedOnce) {
        blockedOnce = true;
        await firstGate;
      }
      return realSend(entry);
    };

    const firstFlush = flushQueue(store, ava.id, gatedSend);
    // Queue a second tap and trigger an overlapping flush while the first send is in flight.
    await store.add(tap(ava, b, 'Dishes', 'client-concurrent-b'));
    const overlapping = await flushQueue(store, ava.id, gatedSend);
    expect(overlapping.sent).toEqual([]);

    releaseFirst();
    const result = await firstFlush;
    expect(calls).toEqual(['client-concurrent-a', 'client-concurrent-b']);
    expect(result.sent.map((e) => e.clientId)).toEqual([
      'client-concurrent-a',
      'client-concurrent-b',
    ]);
    expect(result.remaining).toBe(0);
    expect(store.all()).toHaveLength(0);
    expect(await recorded(ava)).toBe(2);
  });
});

describe('offline refusal inbox', () => {
  it('scopes unreported refusals by userId so another person never sees them', () => {
    const inbox = createRefusalInbox();
    inbox.add(1, ['"Secret chore" was not recorded: limit reached.']);

    expect(inbox.take(null)).toEqual([]);
    expect(inbox.take(2)).toEqual([]);
    expect(inbox.take(1)).toEqual(['"Secret chore" was not recorded: limit reached.']);
    expect(inbox.take(1)).toEqual([]);
  });

  it('drops all pending refusals when cleared on sign-out or 401', () => {
    const inbox = createRefusalInbox();
    inbox.add(1, ['"Trash" was not recorded.']);
    inbox.add(2, ['"Dishes" was not recorded.']);

    inbox.clear();

    expect(inbox.take(1)).toEqual([]);
    expect(inbox.take(2)).toEqual([]);
  });
});

describe('offline read cache', () => {
  // A store kept in a Map, standing in for IndexedDB.
  function mapStore(): ReadStore & { map: Map<string, unknown> } {
    const map = new Map<string, unknown>();
    return {
      map,
      get: (key) => Promise.resolve(map.get(key)),
      put: (key, value) => {
        map.set(key, value);
        return Promise.resolve();
      },
    };
  }
  // Only a failed fetch (a TypeError in the browser) counts as "no signal".
  const outage = (e: unknown): boolean => e instanceof TypeError;

  it('files answers under the person, with /api/me on its own', () => {
    expect(readKey(7, '/api/me/chores')).toBe('7:/api/me/chores');
    expect(readKey(null, '/api/me')).toBe('me');
    expect(readKey(7, '/api/me')).toBe('me');
    expect(readKey(null, '/api/me/chores')).toBeNull();
  });

  it('saves the live answer and falls back to it when there is no signal', async () => {
    const store = mapStore();
    const live = await readThrough(store, '7:/x', () => Promise.resolve({ n: 1 }), outage);
    expect(live).toEqual({ value: { n: 1 }, fromCache: false });

    const offline = await readThrough(
      store,
      '7:/x',
      () => Promise.reject(new TypeError('Failed to fetch')),
      outage,
    );
    expect(offline).toEqual({ value: { n: 1 }, fromCache: true });
  });

  it('passes a real refusal on even when a saved copy exists', async () => {
    const store = mapStore();
    await store.put('7:/x', { n: 1 });
    await expect(
      readThrough(store, '7:/x', () => Promise.reject(new Error('403')), outage),
    ).rejects.toThrow('403');
  });

  it('rethrows when there is no signal and nothing saved', async () => {
    await expect(
      readThrough(mapStore(), '7:/x', () => Promise.reject(new TypeError('offline')), outage),
    ).rejects.toThrow('offline');
  });

  it("never serves one person's copy to another", async () => {
    const store = mapStore();
    await readThrough(store, readKey(1, '/api/me/chores'), () => Promise.resolve('Ava'), outage);
    await expect(
      readThrough(
        store,
        readKey(2, '/api/me/chores'),
        () => Promise.reject(new TypeError('offline')),
        outage,
      ),
    ).rejects.toThrow('offline');
  });

  it('still returns the live answer when the store is broken', async () => {
    const broken: ReadStore = {
      get: () => Promise.reject(new Error('blocked')),
      put: () => Promise.reject(new Error('blocked')),
    };
    const live = await readThrough(broken, '7:/x', () => Promise.resolve(5), outage);
    expect(live).toEqual({ value: 5, fromCache: false });
  });

  it('does not write an in-flight GET back into the store after the session changes', async () => {
    const store = mapStore();
    let epoch = 1;
    let resolveLoad!: (value: { secret: string }) => void;
    const load = () =>
      new Promise<{ secret: string }>((resolve) => {
        resolveLoad = resolve;
      });

    const startEpoch = epoch;
    const pending = readThrough(store, '7:/api/me/home', load, outage, () => epoch === startEpoch);

    // Sign-out bumps the epoch and clears the store while the GET is still in flight.
    epoch += 1;
    store.map.clear();

    resolveLoad({ secret: 'User A data' });
    const res = await pending;
    expect(res).toEqual({ value: { secret: 'User A data' }, fromCache: false });
    expect(store.map.size).toBe(0);
  });

  it('does not serve cached data for an in-flight GET that times out after sign-out', async () => {
    const store = mapStore();
    await store.put('7:/api/me/home', { secret: 'User A cached' });
    let epoch = 1;
    let rejectLoad!: (err: unknown) => void;
    const load = () =>
      new Promise<unknown>((_resolve, reject) => {
        rejectLoad = reject;
      });

    const startEpoch = epoch;
    const pending = readThrough(store, '7:/api/me/home', load, outage, () => epoch === startEpoch);

    // Session changes before the outage error lands.
    epoch += 1;
    rejectLoad(new TypeError('Failed to fetch'));

    await expect(pending).rejects.toThrow('Failed to fetch');
  });

  it('wraps and unwraps cached reads with TTL expiry and legacy compatibility', () => {
    const now = 1_700_000_000_000;
    const wrapped = wrapCachedRead({ ok: true }, now);
    expect(unwrapCachedRead(wrapped, now + 1000, 60_000)).toEqual({ ok: true });
    expect(unwrapCachedRead(wrapped, now + 60_001, 60_000)).toBeUndefined();
    // Legacy unwrapped records survive upgrade.
    expect(unwrapCachedRead({ legacy: 42 }, now, 60_000)).toEqual({ legacy: 42 });
    expect(unwrapCachedRead(undefined, now, 60_000)).toBeUndefined();
  });

  it('evicts expired entries and trims oldest entries above the cap while preserving me', () => {
    const now = 1_700_000_000_000;
    const evict = selectKeysToEvict(
      [
        { key: 'me', savedAt: now - 5000 },
        { key: '7:/api/me/chores?date=2026-01-01', savedAt: now - 100_000 },
        { key: '7:/api/me/chores?date=2026-01-02', savedAt: null },
        { key: '7:/api/me/chores?date=2026-01-03', savedAt: now - 4000 },
        { key: '7:/api/me/chores?date=2026-01-04', savedAt: now - 2000 },
        { key: '7:/api/me/chores?date=2026-01-05', savedAt: now - 1000 },
      ],
      now,
      { maxEntries: 3, ttlMs: 10_000 },
    );

    // 01-01 is expired by TTL; 01-02 (legacy) and 01-03 (oldest remaining) are trimmed to fit cap=3
    // while keeping 'me', 01-04, and 01-05.
    expect(evict).toEqual([
      '7:/api/me/chores?date=2026-01-01',
      '7:/api/me/chores?date=2026-01-02',
      '7:/api/me/chores?date=2026-01-03',
    ]);
  });
});
