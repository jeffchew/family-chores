// Tests for the fetch helper in src/web/api.ts. Permanent.
//
// Why: every screen talks to the Worker through api(). It decides how a failure is read (a real
// refusal, or "no signal"), whose saved answer a screen may fall back to, and when the offline
// notice shows. A mistake here either hides a refusal behind an old copy or shows one person's
// data to another (spec section 6, ADR 0023). The Worker side of these answers is tested in the
// other suites; here `fetch` is a stub and IndexedDB is fake-indexeddb.
//
// The module keeps the signed-in person and the session epoch in module variables, so every test
// loads a fresh copy.
import { IDBFactory } from 'fake-indexeddb';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type ApiModule = typeof import('../../src/web/api');

/** Loads a fresh copy of api.ts (and its saved-answer store) on an empty IndexedDB. */
async function load(): Promise<ApiModule> {
  vi.resetModules();
  vi.stubGlobal('indexedDB', new IDBFactory());
  return import('../../src/web/api');
}

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

let fetchMock: ReturnType<typeof vi.fn>;

/** The `[path, init]` of the nth request. */
function request(n = 0): [string, RequestInit] {
  const call = fetchMock.mock.calls[n] as [string, RequestInit] | undefined;
  if (!call) throw new Error(`no request #${n}`);
  return call;
}

beforeEach(() => {
  fetchMock = vi.fn(() => Promise.resolve(json(200, { ok: true })));
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('ApiError', () => {
  it('carries the status and the short code the Worker sent', async () => {
    const { ApiError } = await load();
    const e = new ApiError(429, 'too_many_requests');
    expect(e).toBeInstanceOf(Error);
    expect(e.status).toBe(429);
    expect(e.code).toBe('too_many_requests');
    expect(e.message).toBe('429 too_many_requests');
  });
});

describe('error classification', () => {
  it('treats a failed fetch and a timeout as "could not reach the Worker"', async () => {
    const { isNetworkError, ApiError } = await load();
    expect(isNetworkError(new TypeError('Failed to fetch'))).toBe(true);
    expect(isNetworkError(new DOMException('timed out', 'TimeoutError'))).toBe(true);
    expect(isNetworkError(new DOMException('aborted', 'AbortError'))).toBe(true);
    expect(isNetworkError(new DOMException('other', 'DataError'))).toBe(false);
    expect(isNetworkError(new ApiError(500, 'boom'))).toBe(false);
    expect(isNetworkError(new Error('plain'))).toBe(false);
    expect(isNetworkError('TypeError')).toBe(false);
  });

  it('counts a 5xx as an outage but never a 4xx, which is a real answer', async () => {
    const { isOutage, ApiError } = await load();
    expect(isOutage(new TypeError('Failed to fetch'))).toBe(true);
    expect(isOutage(new ApiError(500, 'x'))).toBe(true);
    expect(isOutage(new ApiError(503, 'x'))).toBe(true);
    expect(isOutage(new ApiError(401, 'unauthorized'))).toBe(false);
    expect(isOutage(new ApiError(404, 'not_found'))).toBe(false);
    expect(isOutage(new ApiError(429, 'too_many_requests'))).toBe(false);
  });

  it('calls only a final 4xx a definite refusal, so a retry keeps its clientId otherwise', async () => {
    const { isDefiniteRefusal, ApiError } = await load();
    expect(isDefiniteRefusal(new ApiError(400, 'bad'))).toBe(true);
    expect(isDefiniteRefusal(new ApiError(403, 'forbidden'))).toBe(true);
    expect(isDefiniteRefusal(new ApiError(409, 'cap_reached'))).toBe(true);
    expect(isDefiniteRefusal(new ApiError(408, 'timeout'))).toBe(false);
    expect(isDefiniteRefusal(new ApiError(429, 'too_many_requests'))).toBe(false);
    expect(isDefiniteRefusal(new ApiError(500, 'boom'))).toBe(false);
    expect(isDefiniteRefusal(new TypeError('Failed to fetch'))).toBe(false);
  });
});

describe('current user and session epoch', () => {
  it('starts signed out', async () => {
    const m = await load();
    expect(m.getCurrentUserId()).toBeNull();
    expect(m.getSessionEpoch()).toBe(0);
  });

  it('bumps the epoch when a different person signs in, not when the same one is set again', async () => {
    const m = await load();
    m.setCurrentUser(7);
    expect(m.getCurrentUserId()).toBe(7);
    const first = m.getSessionEpoch();
    expect(first).toBeGreaterThan(0);
    m.setCurrentUser(7);
    expect(m.getSessionEpoch()).toBe(first);
    m.setCurrentUser(8);
    expect(m.getCurrentUserId()).toBe(8);
    expect(m.getSessionEpoch()).toBeGreaterThan(first);
  });

  it('bumps the epoch on every sign-out, even when already signed out (a 401 reset)', async () => {
    const m = await load();
    m.setCurrentUser(null);
    const a = m.getSessionEpoch();
    m.setCurrentUser(null);
    expect(m.getSessionEpoch()).toBeGreaterThan(a);
    expect(m.getCurrentUserId()).toBeNull();
  });
});

describe('timeouts', () => {
  it('gives the chore submit an 8 second limit', async () => {
    const { SUBMIT_TIMEOUT_MS } = await load();
    expect(SUBMIT_TIMEOUT_MS).toBe(8000);
  });
});

describe('avatarUrl', () => {
  it('is null when the person has no picture', async () => {
    const { avatarUrl } = await load();
    expect(avatarUrl({ id: 3, avatarVersion: null }, true)).toBeNull();
    expect(avatarUrl({ id: 3, avatarVersion: null }, false)).toBeNull();
  });

  it('puts the id and version in the URL so a changed picture is a new URL', async () => {
    const { avatarUrl } = await load();
    expect(avatarUrl({ id: 3, avatarVersion: 1700 }, true)).toBe('/api/me/avatar?u=3&v=1700');
    expect(avatarUrl({ id: 3, avatarVersion: 1700 }, false)).toBe(
      '/api/admin/people/3/avatar?u=3&v=1700',
    );
  });
});

describe('api() request shaping', () => {
  it('sends a GET with no body and no JSON header, and an 8 second read time limit', async () => {
    const { api } = await load();
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    await api('GET', '/api/me/home');
    const [path, init] = request();
    expect(path).toBe('/api/me/home');
    expect(init.method).toBe('GET');
    expect(init.body).toBeUndefined();
    expect(init.headers).toBeUndefined();
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(timeout).toHaveBeenCalledExactlyOnceWith(8000);
  });

  it('sends a body as JSON with the JSON header, and no time limit by default', async () => {
    const { api } = await load();
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    await api('POST', '/api/admin/templates', { title: 'Dishes', valueCents: 50 });
    expect(timeout).not.toHaveBeenCalled();
    const [, init] = request();
    expect(init.method).toBe('POST');
    expect(init.headers).toEqual({ 'Content-Type': 'application/json' });
    expect(JSON.parse(String(init.body))).toEqual({ title: 'Dishes', valueCents: 50 });
    expect(init.signal).toBeUndefined();
  });

  it('sends a write with no body without a header or body', async () => {
    const { api } = await load();
    await api('DELETE', '/api/me/sessions/abc');
    const [, init] = request();
    expect(init.method).toBe('DELETE');
    expect(init.headers).toBeUndefined();
    expect(init.body).toBeUndefined();
  });

  it('applies a time limit to a write only when one is asked for', async () => {
    const { api, SUBMIT_TIMEOUT_MS } = await load();
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    await api(
      'POST',
      '/api/me/chores/1/submit',
      { clientId: 'c' },
      { timeoutMs: SUBMIT_TIMEOUT_MS },
    );
    expect(request()[1].signal).toBeInstanceOf(AbortSignal);
    expect(timeout).toHaveBeenCalledExactlyOnceWith(SUBMIT_TIMEOUT_MS);
  });

  it('returns the parsed JSON of a success', async () => {
    const { api } = await load();
    fetchMock.mockResolvedValueOnce(json(201, { id: 12 }));
    await expect(api('POST', '/api/admin/templates', {})).resolves.toEqual({ id: 12 });
  });
});

describe('api() error mapping', () => {
  it('throws an ApiError with the status and the { error } code', async () => {
    const { api, ApiError } = await load();
    fetchMock.mockResolvedValueOnce(json(409, { error: 'cap_reached' }));
    const err = await api('POST', '/api/me/chores/1/submit', {}).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({ status: 409, code: 'cap_reached' });
  });

  it('falls back to "unknown" for a non-JSON error page or a body with no code', async () => {
    const { api } = await load();
    fetchMock.mockResolvedValueOnce(new Response('<html>Bad gateway</html>', { status: 502 }));
    await expect(api('POST', '/api/x', {})).rejects.toMatchObject({ status: 502, code: 'unknown' });
    fetchMock.mockResolvedValueOnce(json(400, { message: 'no error field' }));
    await expect(api('POST', '/api/x', {})).rejects.toMatchObject({ status: 400, code: 'unknown' });
    fetchMock.mockResolvedValueOnce(json(400, null));
    await expect(api('POST', '/api/x', {})).rejects.toMatchObject({ status: 400, code: 'unknown' });
  });

  it('lets a failed fetch through untouched so callers can queue the tap', async () => {
    const { api, isNetworkError } = await load();
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    const err = await api('POST', '/api/me/chores/1/submit', {}).catch((e: unknown) => e);
    expect(isNetworkError(err)).toBe(true);
  });
});

describe('api() saved answers for GET', () => {
  it('saves an answer and serves it when the Worker cannot be reached', async () => {
    const m = await load();
    const changes = vi.fn();
    m.onServedFromCacheChange(changes);
    m.setCurrentUser(7);
    fetchMock.mockResolvedValueOnce(json(200, { total: 5 }));
    await expect(m.api('GET', '/api/me/home')).resolves.toEqual({ total: 5 });
    expect(m.isServedFromCache()).toBe(false);

    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(m.api('GET', '/api/me/home')).resolves.toEqual({ total: 5 });
    expect(m.isServedFromCache()).toBe(true);
    expect(changes).toHaveBeenCalledTimes(1);

    // A second outage changes nothing, so the notice is not told again.
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await m.api('GET', '/api/me/home');
    expect(changes).toHaveBeenCalledTimes(1);

    // Any answer from the Worker turns the notice off.
    fetchMock.mockResolvedValueOnce(json(200, { total: 6 }));
    await m.api('GET', '/api/me/home');
    expect(m.isServedFromCache()).toBe(false);
    expect(changes).toHaveBeenCalledTimes(2);
  });

  it('serves a saved answer for a 5xx too', async () => {
    const m = await load();
    m.setCurrentUser(7);
    await m.api('GET', '/api/me/home');
    fetchMock.mockResolvedValueOnce(json(503, { error: 'unavailable' }));
    await expect(m.api('GET', '/api/me/home')).resolves.toEqual({ ok: true });
    expect(m.isServedFromCache()).toBe(true);
  });

  it('never hides a real refusal behind a saved answer', async () => {
    const m = await load();
    m.setCurrentUser(7);
    await m.api('GET', '/api/me/home');
    fetchMock.mockResolvedValueOnce(json(403, { error: 'forbidden' }));
    await expect(m.api('GET', '/api/me/home')).rejects.toMatchObject({ status: 403 });
    expect(m.isServedFromCache()).toBe(false);
  });

  it('rethrows the failure when nothing was saved for that path', async () => {
    const m = await load();
    m.setCurrentUser(7);
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(m.api('GET', '/api/me/home')).rejects.toBeInstanceOf(TypeError);
  });

  it('files answers under the person, so another person never gets them', async () => {
    const m = await load();
    m.setCurrentUser(7);
    await m.api('GET', '/api/me/home');
    m.setCurrentUser(8);
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(m.api('GET', '/api/me/home')).rejects.toBeInstanceOf(TypeError);
  });

  it('does not save anything while nobody is signed in, except /api/me for offline start-up', async () => {
    const m = await load();
    await m.api('GET', '/api/me/home');
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(m.api('GET', '/api/me/home')).rejects.toBeInstanceOf(TypeError);

    fetchMock.mockResolvedValueOnce(json(200, { id: 7, role: 'kid' }));
    await m.api('GET', '/api/me');
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(m.api('GET', '/api/me')).resolves.toEqual({ id: 7, role: 'kid' });
  });

  it('does not save or serve saved answers for a request that was in flight at sign-out', async () => {
    const m = await load();
    const changes = vi.fn();
    m.onServedFromCacheChange(changes);
    m.setCurrentUser(7);
    fetchMock.mockImplementationOnce(() => {
      m.setCurrentUser(null);
      return Promise.resolve(json(200, { late: true }));
    });
    await m.api('GET', '/api/me/home');
    expect(m.isServedFromCache()).toBe(false);

    // The late answer was not written back for the next person with the same id.
    m.setCurrentUser(7);
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(m.api('GET', '/api/me/home')).rejects.toBeInstanceOf(TypeError);
    expect(changes).not.toHaveBeenCalled();
  });

  it('turns the offline notice off on sign-out', async () => {
    const m = await load();
    m.setCurrentUser(7);
    await m.api('GET', '/api/me/home');
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await m.api('GET', '/api/me/home');
    expect(m.isServedFromCache()).toBe(true);
    m.setCurrentUser(null);
    expect(m.isServedFromCache()).toBe(false);
  });

  it('does not save the answer to a write', async () => {
    const m = await load();
    m.setCurrentUser(7);
    await m.api('POST', '/api/me/home', {});
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(m.api('GET', '/api/me/home')).rejects.toBeInstanceOf(TypeError);
  });

  it('carries on without a saved copy when device storage is blocked', async () => {
    const m = await load();
    vi.stubGlobal('indexedDB', {
      open: () => {
        throw new Error('storage blocked');
      },
    });
    m.setCurrentUser(7);
    await expect(m.api('GET', '/api/me/home')).resolves.toEqual({ ok: true });
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await expect(m.api('GET', '/api/me/home')).rejects.toBeInstanceOf(TypeError);
  });

  it('stops telling a listener that unsubscribed', async () => {
    const m = await load();
    const changes = vi.fn();
    const stop = m.onServedFromCacheChange(changes);
    stop();
    m.setCurrentUser(7);
    await m.api('GET', '/api/me/home');
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await m.api('GET', '/api/me/home');
    expect(changes).not.toHaveBeenCalled();
  });
});

describe('uploadAvatar', () => {
  it('PUTs the raw image with its own content type and returns the new version', async () => {
    const { uploadAvatar } = await load();
    fetchMock.mockResolvedValueOnce(json(200, { avatarVersion: 1800 }));
    const image = new Blob(['png-bytes'], { type: 'image/png' });
    await expect(uploadAvatar('/api/me/avatar', image)).resolves.toBe(1800);
    const [path, init] = request();
    expect(path).toBe('/api/me/avatar');
    expect(init.method).toBe('PUT');
    expect(init.headers).toEqual({ 'Content-Type': 'image/png' });
    expect(init.body).toBe(image);
  });

  it('maps a refusal to an ApiError, with "unknown" when the body has no code', async () => {
    const { uploadAvatar } = await load();
    const image = new Blob(['x'], { type: 'image/png' });
    fetchMock.mockResolvedValueOnce(json(413, { error: 'too_large' }));
    await expect(uploadAvatar('/api/me/avatar', image)).rejects.toMatchObject({
      status: 413,
      code: 'too_large',
    });
    fetchMock.mockResolvedValueOnce(new Response('nope', { status: 500 }));
    await expect(uploadAvatar('/api/me/avatar', image)).rejects.toMatchObject({
      status: 500,
      code: 'unknown',
    });
  });
});

describe('sendChatMessage', () => {
  const turns = [{ role: 'user' as const, text: 'How much do I have?' }];

  it('posts the conversation and returns the reply', async () => {
    const { sendChatMessage } = await load();
    fetchMock.mockResolvedValueOnce(json(200, { reply: 'You have $5.' }));
    await expect(sendChatMessage(turns)).resolves.toEqual({ reply: 'You have $5.' });
    const [path, init] = request();
    expect(path).toBe('/api/me/chat');
    expect(init.method).toBe('POST');
    expect(JSON.parse(String(init.body))).toEqual({ messages: turns });
  });

  it('accepts a bare AbortSignal as the second argument', async () => {
    const { sendChatMessage } = await load();
    const controller = new AbortController();
    await sendChatMessage(turns, controller.signal);
    expect(request()[1].signal).toBe(controller.signal);
  });

  it('sends the conversation details only when they are given', async () => {
    const { sendChatMessage } = await load();
    await sendChatMessage(turns, { conversationId: 'conv-1', usedStarter: false });
    expect(JSON.parse(String(request()[1].body))).toEqual({
      messages: turns,
      conversationId: 'conv-1',
      usedStarter: false,
    });
  });

  it('maps a refusal to an ApiError', async () => {
    const { sendChatMessage } = await load();
    fetchMock.mockResolvedValueOnce(json(429, { error: 'too_many_requests' }));
    await expect(sendChatMessage(turns)).rejects.toMatchObject({
      status: 429,
      code: 'too_many_requests',
    });
  });
});

describe('endpoint helpers', () => {
  it('builds the chat insights query from the range and optional kid', async () => {
    const { getChatInsightsSummary } = await load();
    await getChatInsightsSummary({ days: '30' });
    expect(request(0)[0]).toBe('/api/admin/chat-insights/summary?days=30');
    await getChatInsightsSummary({ days: '7', kidId: 4 });
    expect(request(1)[0]).toBe('/api/admin/chat-insights/summary?days=7&kidId=4');
  });

  it('uses the kid routes for a kid and the preview routes for a parent viewing as a kid', async () => {
    const { getKidSavings, depositToSavings, getKidInvestments } = await load();
    await getKidSavings();
    await getKidSavings(5);
    await depositToSavings({ amountCents: 100, clientId: 'c1' });
    await depositToSavings({ amountCents: 100, clientId: 'c1' }, 5);
    await getKidInvestments();
    await getKidInvestments(5);
    expect(fetchMock.mock.calls.map(([path]) => path)).toEqual([
      '/api/me/savings',
      '/api/admin/kids/5/savings',
      '/api/me/savings/deposit',
      '/api/admin/kids/5/savings/deposit',
      '/api/me/investments',
      '/api/admin/kids/5/investments',
    ]);
  });
});
