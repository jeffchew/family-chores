// Sign-in routes: POST /api/auth/request and POST /api/auth/verify. Permanent.
//
// Flow (ADR 0001, docs/architecture.md section 4.1):
//   1. The person types their email. We email a 6-digit code (only if they are registered)
//      and ALWAYS answer the same way, so nobody can use this screen to find out who is registered.
//   2. They type the code. If it is right, we create a session and set a cookie.
// Routes stay thin: all SQL is in src/worker/repositories, all crypto in src/worker/services/crypto.ts.
import { Hono } from 'hono';
import { setCookie } from 'hono/cookie';
import type { AppContext } from '../bindings';
import { nowSeconds, SESSION_COOKIE, SESSION_TTL_SECONDS } from '../middleware';
import { deviceLabel } from '../services/deviceLabel';
import { generateCode, hmacHex, randomToken, sha256Hex, timingSafeEqual } from '../services/crypto';
import {
  DEMO_SESSION_TTL_SECONDS,
  isDemoMode,
  parseDemoPersona,
  publicDemoPersonas,
  requiresDemoAccessCode,
  verifyDemoAccessCode,
} from '../services/demo';
import type { Mailer } from '../services/mailer';
import {
  AUTH_RATE_WINDOW_SECONDS,
  consumeChallenge,
  pruneExpiredChallenges,
  recordVerifyAttempt,
  spendAttempt,
  tryInsertChallenge,
} from '../repositories/loginChallenges';
import { insertSession, pruneStaleSessions } from '../repositories/sessions';
import { findActiveUserByEmail } from '../repositories/users';

// How long a code works, and how many wrong guesses it tolerates (ADR 0001).
const CODE_TTL_SECONDS = 10 * 60;
const MAX_ATTEMPTS = 5;
// Rate limits over a 15-minute window. Generous for four family members, tight for an attacker.
const RATE_WINDOW_SECONDS = AUTH_RATE_WINDOW_SECONDS;
const MAX_REQUESTS_PER_EMAIL = 5;
const MAX_REQUESTS_PER_IP = 20;
const MAX_VERIFY_ATTEMPTS_PER_IP = 30;
const MAX_DEMO_ATTEMPTS_PER_IP = 30;

// Normal-looking email: something@something, no spaces, at most 254 characters (the SMTP limit).
// Deliberately loose. Whether the address really works is proven by the code arriving.
function normalizeEmail(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  return email.length <= 254 && /^[^\s@]+@[^\s@]+$/.test(email) ? email : null;
}

/**
 * Normalizes an IPv6 address to its /64 network prefix so rotating host bits within an ISP /64
 * allocation cannot bypass per-IP rate limits. Returns IPv4 (or unparseable strings) trimmed as-is.
 */
export function normalizeClientIp(raw: string): string {
  const ip = raw.trim().toLowerCase();
  if (!ip.includes(':')) return ip;
  // Strip optional zone ID (e.g. fe80::1%eth0).
  const withoutZone = ip.split('%')[0] ?? ip;
  // Convert IPv4-mapped suffix (::ffff:192.0.2.1) into two 16-bit hex groups if present.
  let normalized = withoutZone;
  const ipv4Match = normalized.match(/^(.*:)(\d+\.\d+\.\d+\.\d+)$/);
  if (ipv4Match) {
    const octets = (ipv4Match[2] ?? '').split('.').map(Number);
    if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      return ip;
    }
    const hi = (((octets[0] ?? 0) << 8) | (octets[1] ?? 0)).toString(16);
    const lo = (((octets[2] ?? 0) << 8) | (octets[3] ?? 0)).toString(16);
    normalized = `${ipv4Match[1] ?? ''}${hi}:${lo}`;
  }
  const halves = normalized.split('::');
  if (halves.length > 2) return ip;
  const left = halves[0] ? halves[0].split(':') : [];
  const right = halves[1] ? halves[1].split(':') : [];
  const missing = halves.length === 2 ? 8 - (left.length + right.length) : 0;
  if (missing < 0 || (halves.length === 1 && left.length !== 8)) return ip;
  const groups = [...left, ...Array<string>(missing).fill('0'), ...right];
  if (groups.length !== 8 || groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return ip;
  const prefix = groups
    .slice(0, 4)
    .map((g) => g.padStart(4, '0'))
    .join(':');
  return `${prefix}::/64`;
}

// Reads Cloudflare's client IP header without collapsing missing headers into a shared bucket.
function readClientIp(header: string | undefined): string | null {
  const trimmed = header?.trim();
  return trimmed ? normalizeClientIp(trimmed) : null;
}

// The code is bound to the email it was issued for, so a code for one address can never be
// replayed against another.
function codeHmac(secret: string, email: string, code: string): Promise<string> {
  return hmacHex(secret, `code:${email}:${code}`);
}

/**
 * Builds the /api/auth routes.
 *
 * @param mailer How codes are delivered. Passed in (not imported) so tests can substitute a
 *               fake that records codes instead of sending real email.
 */
export function createAuthRoutes(mailer: Mailer): Hono<AppContext> {
  const auth = new Hono<AppContext>();

  // Tells the sign-in screen whether demo mode is active and whether an access code is required
  // (ADR 0037). Returns `{ demoMode: false, requiresCode: false, personas: [] }` on normal deploys.
  auth.get('/mode', (c) => {
    const demoMode = isDemoMode(c.env);
    return c.json({
      demoMode,
      requiresCode: demoMode && requiresDemoAccessCode(c.env),
      personas: demoMode ? publicDemoPersonas() : [],
    });
  });

  // One-click demo persona sign-in (ADR 0037). Disabled (404) unless DEMO_MODE = "true".
  auth.post('/demo', async (c) => {
    if (!isDemoMode(c.env)) return c.json({ error: 'not_found' }, 404);
    const secret = c.env.AUTH_SECRET;
    if (!secret) throw new Error('AUTH_SECRET is not set');

    const now = nowSeconds();
    const clientIp = readClientIp(c.req.header('CF-Connecting-IP'));
    if (clientIp) {
      const ipHash = await hmacHex(secret, `demo-ip:${clientIp}`);
      const windowStart = Math.floor(now / RATE_WINDOW_SECONDS) * RATE_WINDOW_SECONDS;
      const allowed = await recordVerifyAttempt(
        c.env.DB,
        ipHash,
        windowStart,
        MAX_DEMO_ATTEMPTS_PER_IP,
      );
      if (!allowed) return c.json({ error: 'too_many_requests' }, 429);
    }

    const body: unknown = await c.req.json().catch(() => null);
    const input =
      typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
    const persona = parseDemoPersona(input.persona);
    if (!persona) return c.json({ error: 'invalid_input' }, 400);

    if (!(await verifyDemoAccessCode(c.env, input.code))) {
      return c.json({ error: 'invalid_code' }, 401);
    }

    const user = await findActiveUserByEmail(c.env.DB, persona.email);
    if (!user) return c.json({ error: 'demo_unavailable' }, 503);

    const token = randomToken();
    await insertSession(c.env.DB, {
      idHash: await sha256Hex(token),
      userId: user.id,
      deviceLabel: deviceLabel(c.req.header('User-Agent') ?? null),
      now,
      expiresAt: now + DEMO_SESSION_TTL_SECONDS,
    });
    c.executionCtx.waitUntil(
      Promise.all([
        pruneStaleSessions(c.env.DB, now).catch((err) =>
          console.error('session prune failed', err),
        ),
        pruneExpiredChallenges(c.env.DB, now, RATE_WINDOW_SECONDS).catch((err) =>
          console.error('login challenge prune failed', err),
        ),
      ]),
    );
    setCookie(c, SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: 'Strict',
      maxAge: DEMO_SESSION_TTL_SECONDS,
      prefix: 'host',
    });
    return c.json({ ok: true, user: { displayName: user.displayName, role: user.role } });
  });

  // Step 1: ask for a code. Disabled in demo mode (ADR 0037).
  auth.post('/request', async (c) => {
    if (isDemoMode(c.env)) return c.json({ error: 'not_found' }, 404);
    // Without a secret the code hashes would be trivially guessable, so refuse to run at all.
    const secret = c.env.AUTH_SECRET;
    if (!secret) throw new Error('AUTH_SECRET is not set');

    const body = await c.req.json().catch(() => null);
    const email = normalizeEmail(body?.email);
    if (!email) return c.json({ error: 'invalid_email' }, 400);

    // The IP is stored only as a keyed hash. If the header is absent (local dev/tests), skip the
    // IP bucket instead of lumping unrelated callers into a shared 'unknown' bucket.
    const clientIp = readClientIp(c.req.header('CF-Connecting-IP'));
    const ipHash = clientIp ? await hmacHex(secret, `ip:${clientIp}`) : null;
    const now = nowSeconds();
    const code = generateCode();
    // Rate-limit check and insert happen atomically in one statement so concurrent requests
    // cannot slip past MAX_REQUESTS_PER_EMAIL / MAX_REQUESTS_PER_IP. A row is written even for
    // unknown emails so probing is rate-limited the same way.
    const inserted = await tryInsertChallenge(c.env.DB, {
      email,
      codeHmac: await codeHmac(secret, email, code),
      ipHash,
      now,
      expiresAt: now + CODE_TTL_SECONDS,
      windowStart: now - RATE_WINDOW_SECONDS,
      maxPerEmail: MAX_REQUESTS_PER_EMAIL,
      maxPerIp: MAX_REQUESTS_PER_IP,
    });
    if (!inserted) {
      return c.json({ error: 'too_many_requests' }, 429);
    }

    c.executionCtx.waitUntil(
      pruneExpiredChallenges(c.env.DB, now, RATE_WINDOW_SECONDS).catch((err) =>
        console.error('login challenge prune failed', err),
      ),
    );

    const user = await findActiveUserByEmail(c.env.DB, email);
    if (user) {
      // Sending takes about 1.5 seconds. Doing it after the response is sent means a
      // registered email and an unknown one take the same time to answer, so response timing
      // cannot reveal who is registered. A delivery failure is logged, not reported, for the same reason.
      c.executionCtx.waitUntil(
        mailer
          .sendLoginCode(email, code)
          .catch((err) => console.error('login code email failed', err)),
      );
    }
    return c.json({ ok: true });
  });

  // Step 2: prove you have the code, get a session. Disabled in demo mode (ADR 0037).
  auth.post('/verify', async (c) => {
    if (isDemoMode(c.env)) return c.json({ error: 'not_found' }, 404);
    const secret = c.env.AUTH_SECRET;
    if (!secret) throw new Error('AUTH_SECRET is not set');

    const body = await c.req.json().catch(() => null);
    const email = normalizeEmail(body?.email);
    const code = typeof body?.code === 'string' ? body.code.trim() : '';
    if (!email || !/^\d{6}$/.test(code)) return c.json({ error: 'invalid_code' }, 400);

    // Every failure below returns this same response, so a caller cannot tell whether the
    // email is unknown, the code expired, was used, or was simply wrong.
    const invalid = () => c.json({ error: 'invalid_code' }, 401);
    const now = nowSeconds();

    // Throttle by IP before touching login_challenges so flooding arbitrary emails cannot generate
    // unbounded D1 UPDATE write load.
    const clientIp = readClientIp(c.req.header('CF-Connecting-IP'));
    if (clientIp) {
      const ipHash = await hmacHex(secret, `ip:${clientIp}`);
      const windowStart = Math.floor(now / RATE_WINDOW_SECONDS) * RATE_WINDOW_SECONDS;
      const allowed = await recordVerifyAttempt(
        c.env.DB,
        ipHash,
        windowStart,
        MAX_VERIFY_ATTEMPTS_PER_IP,
      );
      if (!allowed) return c.json({ error: 'too_many_requests' }, 429);
    }

    // Spend a guess first (atomic), then compare. A wrong code still costs an attempt.
    const challenge = await spendAttempt(c.env.DB, email, now, MAX_ATTEMPTS);
    if (!challenge) return invalid();
    if (!(await timingSafeEqual(challenge.codeHmac, await codeHmac(secret, email, code)))) {
      return invalid();
    }

    // The person must still be active. Checked after the code so an unknown email behaves
    // exactly like a wrong code.
    const user = await findActiveUserByEmail(c.env.DB, email);
    if (!user) return invalid();

    // Mark the code used. If another request already used it, stop: only one session per code.
    if (!(await consumeChallenge(c.env.DB, challenge.id, now))) return invalid();

    // The browser gets the random token. The database keeps only its hash.
    const token = randomToken();
    await insertSession(c.env.DB, {
      idHash: await sha256Hex(token),
      userId: user.id,
      deviceLabel: deviceLabel(c.req.header('User-Agent') ?? null),
      now,
      expiresAt: now + SESSION_TTL_SECONDS,
    });
    c.executionCtx.waitUntil(
      pruneStaleSessions(c.env.DB, now).catch((err) => console.error('session prune failed', err)),
    );
    setCookie(c, SESSION_COOKIE, token, {
      // JavaScript on the page cannot read the cookie, which limits damage from an XSS bug.
      httpOnly: true,
      // The browser never sends it from another site, which blocks cross-site request forgery.
      sameSite: 'Strict',
      maxAge: SESSION_TTL_SECONDS,
      // Applies Secure and Path=/ as the __Host- prefix requires.
      prefix: 'host',
    });
    return c.json({ ok: true, user: { displayName: user.displayName, role: user.role } });
  });

  return auth;
}
