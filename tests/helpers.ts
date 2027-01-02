// Shared test helpers for route tests. Permanent. Used by the tests that need signed-in callers.
//
// Why: signing in through the email-code flow for every test would be slow and noisy, so these
// helpers create a person and a session straight in the database and give back the cookie a
// browser would send. The sign-in flow itself is covered by tests/auth.test.ts.
import { env } from 'cloudflare:workers';
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { createApp } from '../src/worker';
import type { Role } from '../src/worker/actor';
import { randomToken, sha256Hex } from '../src/worker/services/crypto';
import type { Mailer } from '../src/worker/services/mailer';
import { insertSession } from '../src/worker/repositories/sessions';
import { createUser } from '../src/worker/repositories/users';

// A mailer that never sends. Route tests do not care about email.
const silentMailer: Mailer = {
  async sendLoginCode() {},
  async sendAndroidRelease() {},
};

// The whole API, built once.
export const app = createApp(silentMailer);

// A person who is signed in: their id and the Cookie header value for their device.
export interface Caller {
  id: number;
  cookie: string;
  // Hash of this device's token, as the device list shows it.
  sessionId: string;
}

/**
 * Empties every auth and chore table (children first) so a test starts from nothing. The chore
 * tables point at users, so they must go before the users table or the delete is refused.
 */
export async function resetAuthTables(): Promise<void> {
  await env.DB.batch([
    // The ledgers point at users, so they go first. Only tests may delete from them.
    env.DB.prepare('DELETE FROM kid_chat_logs'),
    env.DB.prepare('DELETE FROM countdown_challenge_claims'),
    env.DB.prepare('DELETE FROM countdown_challenge_chores'),
    env.DB.prepare('DELETE FROM countdown_challenges'),
    env.DB.prepare('DELETE FROM chore_badge_claims'),
    env.DB.prepare('DELETE FROM chore_badges'),
    env.DB.prepare('DELETE FROM monthly_habit_claims'),
    env.DB.prepare('DELETE FROM weekly_habit_claims'),
    env.DB.prepare('DELETE FROM savings_ledger'),
    env.DB.prepare('DELETE FROM point_ledger'),
    env.DB.prepare('DELETE FROM investments'),
    env.DB.prepare('DELETE FROM savings_goals'),
    env.DB.prepare('DELETE FROM bonus_requests'),
    env.DB.prepare('DELETE FROM transfers'),
    env.DB.prepare('DELETE FROM adjustments'),
    env.DB.prepare('DELETE FROM reward_redemptions'),
    env.DB.prepare('DELETE FROM chore_submissions'),
    env.DB.prepare('DELETE FROM chore_occurrences'),
    env.DB.prepare('DELETE FROM chore_assignments'),
    env.DB.prepare('DELETE FROM chore_templates'),
    env.DB.prepare('DELETE FROM reward_kids'),
    env.DB.prepare('DELETE FROM reward_images'),
    env.DB.prepare('DELETE FROM rewards'),
    env.DB.prepare('DELETE FROM push_tokens'),
    env.DB.prepare('DELETE FROM sessions'),
    env.DB.prepare('DELETE FROM login_challenges'),
    env.DB.prepare('DELETE FROM auth_verify_limits'),
    env.DB.prepare('DELETE FROM kid_profiles'),
    env.DB.prepare('DELETE FROM user_avatars'),
    env.DB.prepare('DELETE FROM users'),
  ]);
}

/** Creates a person and one signed-in device for them. */
export async function signedIn(
  role: Role,
  name: string,
  opts: { expiresAt?: number } = {},
): Promise<Caller> {
  const now = Math.floor(Date.now() / 1000);
  const id = await createUser(env.DB, {
    role,
    displayName: name,
    email: `${name.toLowerCase()}@example.test`,
    now,
  });
  return { id, ...(await addDevice(id, opts)) };
}

/** Adds another signed-in device for an existing person. */
export async function addDevice(
  userId: number,
  opts: { expiresAt?: number } = {},
): Promise<Pick<Caller, 'cookie' | 'sessionId'>> {
  const token = randomToken();
  const now = Math.floor(Date.now() / 1000);
  const sessionId = await sha256Hex(token);
  await insertSession(env.DB, {
    idHash: sessionId,
    userId,
    deviceLabel: 'Test device',
    now,
    expiresAt: opts.expiresAt ?? now + 1000,
  });
  return { cookie: `__Host-session=${token}`, sessionId };
}

/**
 * Sends a request through the real API. Mutating requests get a same-site Origin by default,
 * like a real browser page would send. Pass `origin: null` to leave it off.
 */
export async function call(
  method: string,
  path: string,
  opts: {
    as?: Pick<Caller, 'cookie'>;
    body?: unknown;
    // Raw bytes to send as is, with their Content-Type (for file uploads such as avatars).
    bytes?: { data: Uint8Array; type: string };
    origin?: string | null;
  } = {},
): Promise<Response> {
  const headers: Record<string, string> = {};
  if (opts.as) headers.Cookie = opts.as.cookie;
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  if (opts.bytes) headers['Content-Type'] = opts.bytes.type;
  const origin = opts.origin === undefined ? 'http://localhost' : opts.origin;
  if (origin) headers.Origin = origin;
  const ctx = createExecutionContext();
  let body: BodyInit | undefined;
  if (opts.bytes) body = opts.bytes.data;
  else if (opts.body !== undefined) body = JSON.stringify(opts.body);
  const res = await app.fetch(
    new Request(`http://localhost${path}`, { method, headers, body }),
    env,
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return res;
}
