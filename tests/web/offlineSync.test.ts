// Tests for the offline storage and replay glue: src/web/offlineStore.ts and offlineSync.ts.
// Permanent.
//
// Why: spec section 6 (AC7) promises a tap made with no signal is sent once when the phone is back
// online, that one person's saved taps and refusal messages never reach another, and that a
// sign-out wipes the saved answers. offlineQueue.test.ts covers the replay rules against the real
// API. These tests cover the two files that connect those rules to the device and the screens.
//
// How: the modules run in workerd. IndexedDB is replaced by fake-indexeddb (a real implementation
// of the API in plain JS, so the real store code runs) and `fetch` by a stub. Both modules keep
// state in module variables, so every test loads fresh copies.
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { QueuedSubmit } from '../../src/web/offline/offlineQueue';

interface Modules {
  api: typeof import('../../src/web/api');
  sync: typeof import('../../src/web/offline/offlineSync');
  store: typeof import('../../src/web/offline/offlineStore');
}

/** Loads fresh copies of the modules on top of an empty in-memory IndexedDB. */
async function load(): Promise<Modules> {
  vi.resetModules();
  vi.stubGlobal('indexedDB', new IDBFactory());
  return {
    api: await import('../../src/web/api'),
    sync: await import('../../src/web/offline/offlineSync'),
    store: await import('../../src/web/offline/offlineStore'),
  };
}

type Entry = Omit<QueuedSubmit, 'seq' | 'userId'>;

/** A saved tap as MyChores.tsx would build it. */
function tap(n: number, overrides: Partial<Entry> = {}): Entry {
  return {
    choreId: 100 + n,
    title: `Chore ${n}`,
    clientId: `client-${n}`,
    comment: null,
    queuedAt: 1_000 + n,
    ...overrides,
  };
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

// Answers by chore id. Anything not listed is a normal success.
let answers: Map<number, () => Response | Promise<Response>>;
let fetchMock: ReturnType<typeof vi.fn>;

/** The chore ids POSTed so far, in order. */
function sentChoreIds(): number[] {
  return fetchMock.mock.calls.map(([path]) => Number(String(path).match(/chores\/(\d+)\//)?.[1]));
}

beforeEach(() => {
  answers = new Map();
  fetchMock = vi.fn((path: string) => {
    const id = Number(path.match(/chores\/(\d+)\//)?.[1]);
    return Promise.resolve(answers.get(id)?.() ?? json(200, { ok: true }));
  });
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('queueStore (IndexedDB)', () => {
  it('hands out rising seq numbers and lists one person oldest first', async () => {
    const { store } = await load();
    await store.queueStore.add({ ...tap(1), userId: 7 });
    await store.queueStore.add({ ...tap(2), userId: 8 });
    await store.queueStore.add({ ...tap(3), userId: 7 });

    const seven = await store.queueStore.list(7);
    expect(seven.map((r) => r.choreId)).toEqual([101, 103]);
    expect(seven[0]?.seq).toBeLessThan(seven[1]?.seq ?? 0);
    expect((await store.queueStore.list(8)).map((r) => r.choreId)).toEqual([102]);
    expect(await store.queueStore.list(9)).toEqual([]);
  });

  it('removes one entry by seq and leaves the rest', async () => {
    const { store } = await load();
    await store.queueStore.add({ ...tap(1), userId: 7 });
    await store.queueStore.add({ ...tap(2), userId: 7 });
    const [first, second] = await store.queueStore.list(7);
    await store.queueStore.remove(first?.seq ?? -1);
    expect((await store.queueStore.list(7)).map((r) => r.seq)).toEqual([second?.seq]);
  });

  it('keeps a tap that the Worker has not settled when saved answers are wiped', async () => {
    const { store } = await load();
    await store.queueStore.add({ ...tap(1), userId: 7 });
    await store.readStore.put('7:/api/me/chores', { chores: [] });
    await store.clearReads();
    expect(await store.readStore.get('7:/api/me/chores')).toBeUndefined();
    expect(await store.queueStore.list(7)).toHaveLength(1);
  });
});

describe('readStore (IndexedDB)', () => {
  it('returns what was saved, and undefined for a key never saved', async () => {
    const { store } = await load();
    await store.readStore.put('7:/api/me/home', { total: 5 });
    expect(await store.readStore.get('7:/api/me/home')).toEqual({ total: 5 });
    expect(await store.readStore.get('7:/api/other')).toBeUndefined();
  });

  it('ignores a saved answer older than the time limit', async () => {
    const { store } = await load();
    const { READ_CACHE_TTL_MS } = await import('../../src/web/offline/offlineReads');
    const now = Date.now();
    const spy = vi.spyOn(Date, 'now');
    spy.mockReturnValue(now - READ_CACHE_TTL_MS - 1000);
    await store.readStore.put('old', { v: 1 });
    spy.mockReturnValue(now);
    await store.readStore.put('fresh', { v: 2 });
    expect(await store.readStore.get('old')).toBeUndefined();
    expect(await store.readStore.get('fresh')).toEqual({ v: 2 });
  });

  it('does not write a late answer back after the saved answers were wiped', async () => {
    const { store } = await load();
    // put() notes the wipe counter, then waits for the database to open. The wipe runs in between.
    const late = store.readStore.put('7:/api/me/home', { stale: true });
    const wipe = store.clearReads();
    await Promise.all([late, wipe]);
    expect(await store.readStore.get('7:/api/me/home')).toBeUndefined();
  });

  it('prunes old and surplus answers, keeping the "me" answer last to go', async () => {
    const { store } = await load();
    const { READ_CACHE_MAX_ENTRIES } = await import('../../src/web/offline/offlineReads');
    const base = Date.now();
    const spy = vi.spyOn(Date, 'now');
    // "me" is the oldest of all, yet must survive. Pruning runs on the first put and every 25th.
    for (let i = 0; i <= READ_CACHE_MAX_ENTRIES; i += 1) {
      spy.mockReturnValue(base + i);
      await store.readStore.put(i === 0 ? 'me' : `k${i}`, { i });
    }
    expect(await store.readStore.get('me')).toEqual({ i: 0 });
    expect(await store.readStore.get('k1')).toBeUndefined();
    expect(await store.readStore.get('k2')).toEqual({ i: 2 });
  });
});

describe('queueSubmit and waitingSubmits', () => {
  it('refuses to save a tap when nobody is signed in', async () => {
    const { sync } = await load();
    expect(await sync.queueSubmit(tap(1))).toBe(false);
    expect(await sync.waitingSubmits()).toEqual([]);
  });

  it('files a tap under the signed-in person and lists only their taps', async () => {
    const { api, sync } = await load();
    api.setCurrentUser(7);
    expect(await sync.queueSubmit(tap(1))).toBe(true);
    api.setCurrentUser(8);
    expect(await sync.queueSubmit(tap(2))).toBe(true);

    expect((await sync.waitingSubmits()).map((r) => [r.userId, r.choreId])).toEqual([[8, 102]]);
    api.setCurrentUser(7);
    expect((await sync.waitingSubmits()).map((r) => [r.userId, r.choreId])).toEqual([[7, 101]]);
  });

  it('says false, and lists nothing, when device storage is blocked', async () => {
    const { api, sync } = await load();
    vi.stubGlobal('indexedDB', {
      open: () => {
        throw new Error('storage blocked');
      },
    });
    api.setCurrentUser(7);
    expect(await sync.queueSubmit(tap(1))).toBe(false);
    expect(await sync.waitingSubmits()).toEqual([]);
  });
});

describe('syncQueue', () => {
  it('does nothing when nobody is signed in', async () => {
    const { sync } = await load();
    await sync.syncQueue();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends each saved tap once, in order, with the same clientId and a time limit', async () => {
    const { api, sync } = await load();
    api.setCurrentUser(7);
    await sync.queueSubmit(tap(1, { comment: 'done', tierLabel: 'Large' }));
    await sync.queueSubmit(tap(2));

    await sync.syncQueue();

    expect(sentChoreIds()).toEqual([101, 102]);
    const [path, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(path).toBe('/api/me/chores/101/submit');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({
      clientId: 'client-1',
      comment: 'done',
      tierLabel: 'Large',
    });
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(await sync.waitingSubmits()).toEqual([]);
  });

  it('tells screens once per replay, however many taps were sent', async () => {
    const { api, sync } = await load();
    const listener = vi.fn();
    sync.onQueueSynced(listener);
    api.setCurrentUser(7);
    await sync.queueSubmit(tap(1));
    await sync.queueSubmit(tap(2));
    await sync.syncQueue();
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it('stays quiet when there was nothing to send, and stops telling a screen that left', async () => {
    const { api, sync } = await load();
    const stays = vi.fn();
    const leaves = vi.fn();
    sync.onQueueSynced(stays);
    const stop = sync.onQueueSynced(leaves);
    api.setCurrentUser(7);

    await sync.syncQueue();
    expect(stays).not.toHaveBeenCalled();

    stop();
    await sync.queueSubmit(tap(1));
    await sync.syncQueue();
    expect(stays).toHaveBeenCalledTimes(1);
    expect(leaves).not.toHaveBeenCalled();
  });

  it('runs one replay when two triggers fire together, so no tap goes out twice', async () => {
    const { api, sync } = await load();
    api.setCurrentUser(7);
    await sync.queueSubmit(tap(1));
    await sync.queueSubmit(tap(2));
    await Promise.all([sync.syncQueue(), sync.syncQueue()]);
    expect(sentChoreIds()).toEqual([101, 102]);
  });

  it('drops a refused tap, reports it once, and carries on with the next', async () => {
    const { api, sync } = await load();
    const listener = vi.fn();
    sync.onQueueSynced(listener);
    answers.set(101, () => json(409, { error: 'cap_reached' }));
    api.setCurrentUser(7);
    await sync.queueSubmit(tap(1, { title: 'Dishes' }));
    await sync.queueSubmit(tap(2));

    await sync.syncQueue();

    expect(sentChoreIds()).toEqual([101, 102]);
    expect(await sync.waitingSubmits()).toEqual([]);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(sync.takeRefusals()).toEqual(['"Dishes" was not recorded: limit reached.']);
    expect(sync.takeRefusals()).toEqual([]);
  });

  it('keeps the refusal for the person it belongs to, and gives it to nobody else', async () => {
    const { api, sync } = await load();
    answers.set(101, () => json(409, { error: 'not_open' }));
    api.setCurrentUser(7);
    await sync.queueSubmit(tap(1));
    await sync.syncQueue();

    api.setCurrentUser(8);
    expect(sync.takeRefusals()).toEqual([]);
    api.setCurrentUser(7);
    expect(sync.takeRefusals()).toHaveLength(1);
  });

  it('clearRefusals drops every waiting message', async () => {
    const { api, sync } = await load();
    answers.set(101, () => json(409, { error: 'not_open' }));
    api.setCurrentUser(7);
    await sync.queueSubmit(tap(1));
    await sync.syncQueue();
    sync.clearRefusals();
    expect(sync.takeRefusals()).toEqual([]);
  });

  it.each([
    ['a server error', () => json(503, { error: 'unavailable' })],
    ['too many requests', () => json(429, { error: 'too_many_requests' })],
    ['no signal', () => Promise.reject(new TypeError('Failed to fetch'))],
  ])('keeps the tap and stops in order after %s', async (_name, answer) => {
    const { api, sync } = await load();
    const listener = vi.fn();
    sync.onQueueSynced(listener);
    answers.set(101, answer);
    api.setCurrentUser(7);
    await sync.queueSubmit(tap(1));
    await sync.queueSubmit(tap(2));

    await sync.syncQueue();

    expect(sentChoreIds()).toEqual([101]);
    expect((await sync.waitingSubmits()).map((r) => r.choreId)).toEqual([101, 102]);
    expect(listener).not.toHaveBeenCalled();
    expect(sync.takeRefusals()).toEqual([]);
  });

  it('keeps the taps and clears waiting messages when the session is gone (401)', async () => {
    const { api, sync } = await load();
    const listener = vi.fn();
    sync.onQueueSynced(listener);
    answers.set(102, () => json(401, { error: 'unauthorized' }));
    answers.set(101, () => json(409, { error: 'not_open' }));
    api.setCurrentUser(7);
    await sync.queueSubmit(tap(1));
    await sync.queueSubmit(tap(2));

    await sync.syncQueue();

    expect((await sync.waitingSubmits()).map((r) => r.choreId)).toEqual([102]);
    expect(sync.takeRefusals()).toEqual([]);
    expect(listener).not.toHaveBeenCalled();
  });

  it('ignores the result when a different person signed in during the replay', async () => {
    const { api, sync } = await load();
    const listener = vi.fn();
    sync.onQueueSynced(listener);
    answers.set(101, () => {
      api.setCurrentUser(8);
      return json(409, { error: 'not_open' });
    });
    api.setCurrentUser(7);
    await sync.queueSubmit(tap(1));

    await sync.syncQueue();

    expect(listener).not.toHaveBeenCalled();
    expect(sync.takeRefusals()).toEqual([]);
    api.setCurrentUser(7);
    expect(sync.takeRefusals()).toEqual([]);
  });

  it('ignores the result when the same person signed out and back in during the replay', async () => {
    const { api, sync } = await load();
    const listener = vi.fn();
    sync.onQueueSynced(listener);
    answers.set(101, () => {
      api.setCurrentUser(null);
      api.setCurrentUser(7);
      return json(409, { error: 'not_open' });
    });
    api.setCurrentUser(7);
    await sync.queueSubmit(tap(1));

    await sync.syncQueue();

    expect(listener).not.toHaveBeenCalled();
    expect(sync.takeRefusals()).toEqual([]);
  });

  it('leaves the taps saved when storage fails during the replay', async () => {
    const { api, sync, store } = await load();
    const listener = vi.fn();
    sync.onQueueSynced(listener);
    api.setCurrentUser(7);
    await sync.queueSubmit(tap(1));
    vi.spyOn(store.queueStore, 'list').mockRejectedValueOnce(new Error('disk full'));

    await expect(sync.syncQueue()).resolves.toBeUndefined();

    expect(fetchMock).not.toHaveBeenCalled();
    expect(listener).not.toHaveBeenCalled();
    expect(await sync.waitingSubmits()).toHaveLength(1);
  });
});
