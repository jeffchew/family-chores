// Request guards shared by every route group. Permanent. Part of ADR 0003.
//
// Why a separate file: authorization must be impossible to forget. Instead of each route
// checking "is this person signed in?" by hand, routes are mounted behind these guards in
// src/worker/index.ts, and tests/authorization-matrix.test.ts proves every route is covered.
import { createMiddleware } from 'hono/factory';
import { getCookie, setCookie } from 'hono/cookie';
import type { AppContext } from './bindings';
import type { Role } from './actor';
import { sha256Hex } from './services/crypto';
import { isDemoMode } from './services/demo';
import { pruneOldExpiredOccurrences } from './repositories/choreOccurrences';
import { AUTH_RATE_WINDOW_SECONDS, pruneExpiredChallenges } from './repositories/loginChallenges';
import { findSessionForRequest, pruneStaleSessions, touchSession } from './repositories/sessions';

// Cookie that carries the session token, and how long it lasts. The sign-in route imports these
// so setting and reading the cookie can never disagree. Hono adds the "__Host-" prefix itself
// (`prefix: 'host'`), so the name here has none and the browser sees `__Host-session`. That
// prefix makes browsers refuse the cookie unless it is Secure with Path=/ and no Domain, so no
// sibling subdomain can overwrite it.
export const SESSION_COOKIE = 'session';
export const SESSION_TTL_SECONDS = 90 * 24 * 60 * 60;
// A session is only written to at most this often (D1 writes are the scarce resource).
const TOUCH_GAP_SECONDS = 60 * 60;

/** Current time as UTC epoch seconds, the unit used for every timestamp in the database. */
export const nowSeconds = () => Math.floor(Date.now() / 1000);

// Methods that cannot change anything. Everything else needs the Origin check.
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Sets baseline API security headers on responses under `/api/*`.
 * Always adds `X-Content-Type-Options: nosniff` and adds `Cache-Control: no-store` to JSON
 * responses without overwriting explicit caching on binary endpoints (such as versioned avatars
 * or APK downloads).
 */
export const setApiSecurityHeaders = createMiddleware<AppContext>(async (c, next) => {
  await next();
  if (!c.res.headers.has('X-Content-Type-Options')) {
    c.res.headers.set('X-Content-Type-Options', 'nosniff');
  }
  if (!c.res.headers.has('X-Frame-Options')) {
    c.res.headers.set('X-Frame-Options', 'DENY');
  }
  if (!c.res.headers.has('Referrer-Policy')) {
    c.res.headers.set('Referrer-Policy', 'no-referrer');
  }
  if (!c.res.headers.has('Permissions-Policy')) {
    c.res.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=()');
  }
  if (!c.res.headers.has('Content-Security-Policy')) {
    c.res.headers.set('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
  }
  if (!c.res.headers.has('Strict-Transport-Security')) {
    c.res.headers.set('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  }
  const contentType = (c.res.headers.get('Content-Type') ?? '').toLowerCase();
  if (contentType.includes('application/json') && !c.res.headers.has('Cache-Control')) {
    c.res.headers.set('Cache-Control', 'no-store');
  }
});

/**
 * CSRF defense (ADR 0003, item 5), on top of SameSite=Strict cookies: a request that changes
 * data must come from this site's own pages. Browsers always send an Origin header on such
 * requests, so a missing or foreign one is rejected. Applied to ALL /api mutations, including
 * sign-in (which stops "login CSRF", where a stranger signs you in to their account).
 */
export const requireSameOrigin = createMiddleware<AppContext>(async (c, next) => {
  if (!SAFE_METHODS.has(c.req.method)) {
    if (c.req.header('Origin') !== new URL(c.req.url).origin) {
      return c.json({ error: 'bad_origin' }, 403);
    }
  }
  await next();
});

/**
 * Turns the session cookie into an Actor and stores it on the request. Anything that fails
 * (no cookie, unknown, expired, revoked, deactivated person) is the same 401, so the caller
 * learns nothing about why. Also rolls the session forward when it is used.
 */
export const requireSession = createMiddleware<AppContext>(async (c, next) => {
  const token = getCookie(c, SESSION_COOKIE, 'host');
  if (!token) return c.json({ error: 'unauthorized' }, 401);

  const idHash = await sha256Hex(token);
  const now = nowSeconds();
  const session = await findSessionForRequest(c.env.DB, idHash, now);
  if (!session) return c.json({ error: 'unauthorized' }, 401);

  // Rolling expiry: only run the D1 UPDATE when the session has not been touched within
  // TOUCH_GAP_SECONDS, avoiding a redundant sequential write round-trip on ~99% of requests.
  // Demo sessions are 24-hour non-rolling (ADR 0037), so they never roll forward.
  if (
    !isDemoMode(c.env) &&
    session.lastSeenAt <= now - TOUCH_GAP_SECONDS &&
    (await touchSession(c.env.DB, idHash, now, now + SESSION_TTL_SECONDS, TOUCH_GAP_SECONDS))
  ) {
    setCookie(c, SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: 'Strict',
      maxAge: SESSION_TTL_SECONDS,
      prefix: 'host',
    });
    // Runs at most once an hour per active device, keeping stale sessions, login challenges,
    // verify rate-limit windows, and old unsubmitted expired occurrences pruned.
    c.executionCtx.waitUntil(
      Promise.all([
        pruneStaleSessions(c.env.DB, now).catch((err) =>
          console.error('session prune failed', err),
        ),
        pruneExpiredChallenges(c.env.DB, now, AUTH_RATE_WINDOW_SECONDS).catch((err) =>
          console.error('login challenge prune failed', err),
        ),
        pruneOldExpiredOccurrences(c.env.DB, new Date(now * 1000)).catch((err) =>
          console.error('expired occurrence prune failed', err),
        ),
      ]),
    );
  }

  c.set('actor', session.actor);
  c.set('sessionHash', idHash);
  await next();
});

/**
 * Allows only one role through. Must run after requireSession. A signed-in person with the
 * wrong role gets 403 (we know who they are, they just may not do this).
 */
export const requireRole = (role: Role) =>
  createMiddleware<AppContext>(async (c, next) => {
    if (c.get('actor').role !== role) return c.json({ error: 'forbidden' }, 403);
    await next();
  });
