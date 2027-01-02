// Core fetch transport, error classification, session/cache state, and media upload helpers for
// the Worker API. Permanent.
// Why it exists: every view talks to /api/* the same way (JSON in, JSON out, same-origin cookie),
// so the plumbing, error shape, and offline read-through cache live in one small module instead
// of being mixed with domain response types (spec section 6, ADR 0023).
// Run by: src/web/api/* domain modules and re-exported through src/web/api.ts.

import { isRetryableStatus } from '../offline/offlineQueue';
import { readKey, readThrough } from '../offline/offlineReads';
import { readStore } from '../offline/offlineStore';

/**
 * Thrown for any non-2xx answer. `status` is the HTTP status and `code` is the short machine
 * string the Worker sends in `{ error }` (for example `too_many_requests`), so views can show
 * a specific message without parsing text.
 */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(`${status} ${code}`);
  }
}

// Who is signed in, for filing saved answers under the right person. Set by App.tsx the moment
// it knows, and cleared on sign-out. Not React state: api() is called outside components.
let currentUserId: number | null = null;
// Bumped whenever the active session changes (sign-in, sign-out or 401 reset), so an in-flight
// GET from a previous session cannot write back into IndexedDB or flip `servedFromCache`.
let sessionEpoch = 0;

/**
 * Tells the saved-answers cache whose answers these are. Pass null when signed out, which also
 * clears `servedFromCache` and bumps the session epoch to invalidate in-flight reads.
 */
export function setCurrentUser(id: number | null): void {
  if (id !== currentUserId || id === null) sessionEpoch += 1;
  currentUserId = id;
  if (id === null) setServedFromCache(false);
}

/** Who the cache currently files answers under, or null when nobody is signed in. */
export function getCurrentUserId(): number | null {
  return currentUserId;
}

/** Current session generation, bumped on sign-in, sign-out and 401 reset. */
export function getSessionEpoch(): number {
  return sessionEpoch;
}

// True while the last GET was answered from the device instead of the Worker. Drives the offline
// notice. Any answer from the Worker turns it off again.
let servedFromCache = false;
const cacheListeners = new Set<() => void>();

/** Whether the screen is showing saved answers right now. */
export function isServedFromCache(): boolean {
  return servedFromCache;
}

/** Calls `listener` whenever that changes. Returns the way to stop. */
export function onServedFromCacheChange(listener: () => void): () => void {
  cacheListeners.add(listener);
  return () => cacheListeners.delete(listener);
}

// Records where the last answer came from and tells the listeners when it changed.
function setServedFromCache(value: boolean): void {
  if (servedFromCache === value) return;
  servedFromCache = value;
  cacheListeners.forEach((l) => l());
}

/**
 * True when fetch itself failed to reach the Worker (no signal or timed out), as opposed to
 * receiving an HTTP response. Used to decide when a kid's chore submit should queue offline on
 * the device.
 */
export function isNetworkError(e: unknown): boolean {
  return (
    e instanceof TypeError ||
    // A request that waited too long (READ_TIMEOUT_MS / SUBMIT_TIMEOUT_MS) is given up on the same way.
    (e instanceof DOMException && (e.name === 'TimeoutError' || e.name === 'AbortError'))
  );
}

/**
 * True when an error means "the Worker could not be reached": fetch gives a TypeError with no
 * signal, a request timed out, or a 5xx means the Worker or its database is having a bad moment.
 * A 4xx is a real answer (signed out, not found) and must never be replaced by an old copy.
 */
export function isOutage(e: unknown): boolean {
  return isNetworkError(e) || (e instanceof ApiError && e.status >= 500);
}

/**
 * True when an error is a definite 4xx refusal from the Worker rather than a network outage or
 * transient status (5xx, 408 timeout, 429 rate limit). Idempotent write callers only clear a
 * stored `clientId` when this is true: on a network failure or transient error the Worker may have
 * committed before failing (or asked to retry later), so keeping the same `clientId` lets a retry
 * replay safely instead of creating a duplicate write.
 */
export function isDefiniteRefusal(e: unknown): boolean {
  return e instanceof ApiError && !isRetryableStatus(e.status);
}

// How long a read waits for the Worker before the saved copy is used instead. A phone that has
// just lost signal can leave a request waiting for a minute or more, and the screen would hang.
// Writes are not given a limit by default: a slow send is better than a tap reported as failed
// when it worked. Idempotent chore submits that can queue offline pass SUBMIT_TIMEOUT_MS so a
// blackholed connection queues cleanly instead of hanging indefinitely.
const READ_TIMEOUT_MS = 8000;
export const SUBMIT_TIMEOUT_MS = 8000;

export interface ApiOptions {
  timeoutMs?: number;
}

/**
 * Plain JSON request with no offline read-through caching. Used directly by online-only endpoints
 * (insights, chat insights, profiles, auth mode) and wrapped by `api()` for cached reads.
 */
export async function send<T>(
  method: string,
  path: string,
  body?: unknown,
  timeoutMs?: number,
): Promise<T> {
  const effectiveTimeout = timeoutMs ?? (method === 'GET' ? READ_TIMEOUT_MS : undefined);
  const res = await fetch(path, {
    method,
    signal: effectiveTimeout !== undefined ? AbortSignal.timeout(effectiveTimeout) : undefined,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  // Error bodies are `{ error }`. A non-JSON body (a proxy error page, say) falls back to 'unknown'.
  const data: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const code =
      typeof data === 'object' && data !== null && 'error' in data ? String(data.error) : 'unknown';
    throw new ApiError(res.status, code);
  }
  return data as T;
}

/**
 * Calls the API and returns the parsed JSON. Cookies go with same-origin requests by default,
 * and the browser adds the Origin header on POST, PATCH and DELETE, which the Worker checks
 * (requireSameOrigin), so nothing extra is needed here.
 * A GET is saved on the device, and when the Worker cannot be reached the last saved answer for
 * that person is returned instead. Writes are never saved or faked.
 */
export async function api<T>(
  method: string,
  path: string,
  body?: unknown,
  options?: ApiOptions,
): Promise<T> {
  if (method !== 'GET') return send<T>(method, path, body, options?.timeoutMs);
  const epoch = sessionEpoch;
  const isCurrent = () => sessionEpoch === epoch;
  const { value, fromCache } = await readThrough(
    readStore,
    readKey(currentUserId, path),
    () => send<T>(method, path, body, options?.timeoutMs),
    isOutage,
    isCurrent,
  );
  if (isCurrent()) setServedFromCache(fromCache);
  return value;
}

/**
 * Where a profile image is fetched from, or null when the person has none (ADR 0026).
 * `own` is the signed-in person's picture; anyone else's goes through the parent-only route.
 * The id and version are in the URL so a changed picture is a new URL (the Worker lets each
 * one be kept for a year), and so the service worker's saved copy never mixes up two people.
 */
export function avatarUrl(
  person: { id: number; avatarVersion: number | null },
  own: boolean,
  profile = false,
): string | null {
  if (person.avatarVersion === null) return null;
  const base = own
    ? '/api/me/avatar'
    : profile
      ? `/api/profiles/${person.id}/avatar`
      : `/api/admin/people/${person.id}/avatar`;
  return `${base}?u=${person.id}&v=${person.avatarVersion}`;
}

/**
 * Sends a cropped image as the raw body of a PUT (not JSON, so api() cannot do it).
 * Resolves with the new avatarVersion.
 */
export async function uploadAvatar(path: string, image: Blob): Promise<number> {
  const res = await fetch(path, {
    method: 'PUT',
    headers: { 'Content-Type': image.type },
    body: image,
  });
  const data: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const code =
      typeof data === 'object' && data !== null && 'error' in data ? String(data.error) : 'unknown';
    throw new ApiError(res.status, code);
  }
  return (data as { avatarVersion: number }).avatarVersion;
}

/**
 * Where a reward's photo is fetched from, or null when it has none (ADR 0044). The URL carries
 * `?v=<imageVersion>` so replacements bust private and service-worker caches immediately.
 */
export function rewardImageUrl(
  rewardId: number,
  imageVersion: number | null | undefined,
): string | null {
  if (imageVersion === null || imageVersion === undefined) return null;
  return `/api/me/rewards/${rewardId}/image?v=${imageVersion}`;
}

/**
 * Uploads a compressed reward photo as raw binary bytes (PUT /api/admin/rewards/:id/image).
 * Resolves with the new imageVersion.
 */
export async function uploadRewardImage(rewardId: number, image: Blob): Promise<number> {
  const res = await fetch(`/api/admin/rewards/${rewardId}/image`, {
    method: 'PUT',
    headers: { 'Content-Type': image.type },
    body: image,
  });
  const data: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const code =
      typeof data === 'object' && data !== null && 'error' in data ? String(data.error) : 'unknown';
    throw new ApiError(res.status, code);
  }
  return (data as { imageVersion: number }).imageVersion;
}

/** Removes a reward's photo so it reverts to its Carbon icon. */
export async function deleteRewardImage(rewardId: number): Promise<void> {
  await api('DELETE', `/api/admin/rewards/${rewardId}/image`);
}
