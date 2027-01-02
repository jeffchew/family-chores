// Core account, session, avatar, and push-token routes for the signed-in person: `/api/me/*`.
// Permanent.
//
// Why under `/api/me`: ADR 0003 says kid-facing routes never accept a user id. The id comes from
// the session (`c.get('actor')`), so nothing in the URL can reach a sibling's data. Domain-specific
// `/api/me/*` routes (chores, rewards, transfers, home, savings, investments, goals, achievements,
// insights, profiles, chat) live alongside their admin twins in their own domain route files.
import { Hono } from 'hono';
import { deleteCookie, setCookie } from 'hono/cookie';
import type { AppContext } from '../bindings';
import { nowSeconds } from '../domain/clock';
import { getTimeZone } from '../domain/recurrence';
import { SESSION_COOKIE } from '../middleware';
import { deleteAvatar, getAvatarVersion } from '../repositories/avatars';
import { deletePushTokensForSession, upsertPushToken } from '../repositories/pushTokens';
import {
  insertSession,
  listSessionsForUser,
  pruneStaleSessions,
  revokeSession,
} from '../repositories/sessions';
import { findActiveUserByEmail } from '../repositories/users';
import { randomToken, sha256Hex } from '../services/crypto';
import {
  DEMO_PERSONAS,
  DEMO_SESSION_TTL_SECONDS,
  isDemoMode,
  parseDemoPersona,
} from '../services/demo';
import { deviceLabel } from '../services/deviceLabel';
import { saveUploadedAvatar, sendAvatar } from './media';

// FCM registration tokens are opaque ASCII strings (usually ~150 characters). Bounds stop an
// empty value, whitespace, or an oversized body.
const MIN_PUSH_TOKEN_LENGTH = 10;
const MAX_PUSH_TOKEN_LENGTH = 512;

/** Validates a device FCM token from a request body. Returns the trimmed token or null. */
function parsePushToken(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const token = raw.trim();
  if (
    token.length < MIN_PUSH_TOKEN_LENGTH ||
    token.length > MAX_PUSH_TOKEN_LENGTH ||
    /\s/.test(token)
  ) {
    return null;
  }
  return token;
}

export function createMeRoutes(): Hono<AppContext> {
  const me = new Hono<AppContext>();

  // Who am I? The web app calls this on start to decide between the sign-in screen and the app.
  // avatarVersion is when my picture was saved, or null if I have none (ADR 0026).
  // timeZone lets the browser format dates in the same household zone the Worker enforces.
  me.get('/', async (c) => {
    const { id, role, displayName } = c.get('actor');
    const demo = isDemoMode(c.env);
    const demoPersona = demo
      ? DEMO_PERSONAS.find((p) => p.role === role && p.displayName === displayName)?.key
      : undefined;
    return c.json({
      id,
      role,
      displayName,
      avatarVersion: await getAvatarVersion(c.env.DB, id),
      timeZone: getTimeZone(),
      ...(demo ? { isDemo: true, ...(demoPersona ? { demoPersona } : {}) } : {}),
    });
  });

  // Instant persona switch for demo mode (ADR 0037). Returns 404 outside demo mode.
  me.post('/demo-switch', async (c) => {
    if (!isDemoMode(c.env)) return c.json({ error: 'not_found' }, 404);
    const body: unknown = await c.req.json().catch(() => null);
    const input =
      typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
    const persona = parseDemoPersona(input.persona);
    if (!persona) return c.json({ error: 'invalid_input' }, 400);

    const user = await findActiveUserByEmail(c.env.DB, persona.email);
    if (!user) return c.json({ error: 'demo_unavailable' }, 503);

    const now = nowSeconds();
    const token = randomToken();
    await revokeSession(c.env.DB, c.get('actor').id, c.get('sessionHash'), now);
    await insertSession(c.env.DB, {
      idHash: await sha256Hex(token),
      userId: user.id,
      deviceLabel: deviceLabel(c.req.header('User-Agent') ?? null),
      now,
      expiresAt: now + DEMO_SESSION_TTL_SECONDS,
    });
    c.executionCtx.waitUntil(
      pruneStaleSessions(c.env.DB, now).catch((err) => console.error('session prune failed', err)),
    );
    setCookie(c, SESSION_COOKIE, token, {
      httpOnly: true,
      sameSite: 'Strict',
      maxAge: DEMO_SESSION_TTL_SECONDS,
      prefix: 'host',
    });
    return c.json({
      ok: true,
      user: { id: user.id, displayName: user.displayName, role: user.role },
    });
  });

  // My profile picture (ADR 0026). Parent and kid alike: everyone has one of their own.
  me.get('/avatar', (c) => sendAvatar(c, c.get('actor').id));
  me.put('/avatar', (c) => {
    if (isDemoMode(c.env)) return c.json({ error: 'demo_uploads_disabled' }, 403);
    return saveUploadedAvatar(c, c.get('actor').id);
  });
  me.delete('/avatar', async (c) => {
    if (isDemoMode(c.env)) return c.json({ error: 'demo_uploads_disabled' }, 403);
    await deleteAvatar(c.env.DB, c.get('actor').id);
    return c.json({ ok: true });
  });

  // Register this phone's FCM push token for the current session (ADR 0028).
  me.put('/push-token', async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    const input =
      typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
    const token = parsePushToken(input.token);
    if (!token) return c.json({ error: 'invalid_input' }, 400);
    await upsertPushToken(c.env.DB, {
      token,
      userId: c.get('actor').id,
      sessionHash: c.get('sessionHash'),
      now: nowSeconds(),
    });
    return c.json({ ok: true });
  });

  // Unregister push notifications for this device/session (ADR 0028).
  me.delete('/push-token', async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    let token: string | undefined;
    if (body !== null) {
      if (typeof body !== 'object' || Array.isArray(body)) {
        return c.json({ error: 'invalid_input' }, 400);
      }
      const raw = (body as Record<string, unknown>).token;
      if (raw !== undefined && raw !== null) {
        const parsed = parsePushToken(raw);
        if (!parsed) return c.json({ error: 'invalid_input' }, 400);
        token = parsed;
      }
    }
    await deletePushTokensForSession(c.env.DB, c.get('sessionHash'), token);
    return c.json({ ok: true });
  });

  // My signed-in devices, with a flag for the one making this request ("this device").
  me.get('/sessions', async (c) => {
    const sessions = await listSessionsForUser(c.env.DB, c.get('actor').id, nowSeconds());
    const current = c.get('sessionHash');
    return c.json({ sessions: sessions.map((s) => ({ ...s, current: s.id === current })) });
  });

  // Sign one of my own devices out.
  me.delete('/sessions/:id', async (c) => {
    const ok = await revokeSession(c.env.DB, c.get('actor').id, c.req.param('id'), nowSeconds());
    return ok ? c.json({ ok: true }) : c.json({ error: 'not_found' }, 404);
  });

  // Sign out of this device: revoke the session (which also deletes its push tokens) and drop the
  // cookie.
  me.post('/logout', async (c) => {
    const sessionHash = c.get('sessionHash');
    await revokeSession(c.env.DB, c.get('actor').id, sessionHash, nowSeconds());
    deleteCookie(c, SESSION_COOKIE, { prefix: 'host' });
    return c.json({ ok: true });
  });

  return me;
}
