// Sign-in tests: /api/auth/request, /api/auth/verify and session lookup. Permanent.
// Run by `npm test`.
//
// Why: sign-in is the front door of the app, and a mistake here locks the family out or lets a
// stranger in. Each test below pins down one rule from ADR 0001 (codes are single use, expire,
// allow 5 attempts, never reveal who is registered, and so on) so a later change cannot break
// it silently. A fake mailer records the codes instead of sending real email.
import { env } from 'cloudflare:workers';
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../../src/worker';
import { sha256Hex } from '../../../src/worker/services/crypto';
import type { Mailer } from '../../../src/worker/services/mailer';
import { findActorBySession } from '../../../src/worker/repositories/sessions';
import { createUser } from '../../../src/worker/repositories/users';

// Codes the fake mailer was asked to send, newest last.
let sent: { email: string; code: string }[] = [];
// When true the fake mailer throws, to prove a delivery failure is not visible to the caller.
let mailerFails = false;
const fakeMailer: Mailer = {
  async sendLoginCode(email, code) {
    if (mailerFails) throw new Error('boom');
    sent.push({ email, code });
  },
  async sendAndroidRelease() {},
};
const app = createApp(fakeMailer);

// Sends a JSON POST through the real routes, and waits for background work (the email send)
// to finish so tests can inspect `sent` straight afterwards.
async function post(path: string, body: unknown, headers: Record<string, string> = {}) {
  const ctx = createExecutionContext();
  const res = await app.fetch(
    new Request(`http://localhost${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'http://localhost', ...headers },
      body: JSON.stringify(body),
    }),
    env,
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return res;
}

const requestCode = (email: string, headers?: Record<string, string>) =>
  post('/api/auth/request', { email }, headers);
const verify = (email: string, code: string, headers?: Record<string, string>) =>
  post('/api/auth/verify', { email, code }, headers);

// The newest code the fake mailer sent to this address.
const lastCode = (email: string) => sent.filter((m) => m.email === email).at(-1)!.code;

// Replaces a code with one that is certainly wrong.
const wrongCode = (code: string) => (code === '000000' ? '111111' : '000000');

// Starts every test with empty tables (children first) and a fresh parent and kid.
beforeEach(async () => {
  sent = [];
  mailerFails = false;
  await env.DB.batch([
    env.DB.prepare('DELETE FROM push_tokens'),
    env.DB.prepare('DELETE FROM sessions'),
    env.DB.prepare('DELETE FROM login_challenges'),
    env.DB.prepare('DELETE FROM auth_verify_limits'),
    env.DB.prepare('DELETE FROM users'),
  ]);
  await createUser(env.DB, {
    role: 'parent',
    displayName: 'Pat',
    email: 'pat@example.test',
    now: 1,
  });
  await createUser(env.DB, { role: 'kid', displayName: 'Kim', email: 'kim@example.test', now: 1 });
});

describe('POST /api/auth/request', () => {
  it('emails a 6-digit code to a registered person', async () => {
    const res = await requestCode('pat@example.test');
    expect(res.status).toBe(200);
    expect(sent).toHaveLength(1);
    expect(sent[0]!.code).toMatch(/^\d{6}$/);
  });

  it('gives the identical response for an unregistered email and sends nothing', async () => {
    const known = await requestCode('pat@example.test');
    const unknown = await requestCode('stranger@example.test');
    expect(unknown.status).toBe(known.status);
    expect(await unknown.json()).toEqual(await known.json());
    expect(sent.map((m) => m.email)).toEqual(['pat@example.test']);
  });

  it('treats email case and spaces as irrelevant', async () => {
    await requestCode('  PAT@Example.TEST ');
    expect(sent[0]!.email).toBe('pat@example.test');
  });

  it('rejects something that is not an email', async () => {
    expect((await requestCode('not an email')).status).toBe(400);
  });

  it('stores only a hash of the code, never the code', async () => {
    await requestCode('pat@example.test');
    const row = await env.DB.prepare('SELECT code_hmac FROM login_challenges').first<{
      code_hmac: string;
    }>();
    expect(row!.code_hmac).not.toContain(sent[0]!.code);
    expect(row!.code_hmac).toMatch(/^[0-9a-f]{64}$/);
  });

  it('does not reveal a delivery failure to the caller', async () => {
    mailerFails = true;
    const res = await requestCode('pat@example.test');
    expect(res.status).toBe(200);
  });

  it('limits requests per email, with the same answer for unregistered emails', async () => {
    // Different IPs, so only the per-email limit can be the one that triggers.
    for (const email of ['pat@example.test', 'stranger@example.test']) {
      for (let i = 0; i < 5; i++) {
        expect((await requestCode(email, { 'CF-Connecting-IP': `10.0.0.${i}` })).status).toBe(200);
      }
      expect((await requestCode(email, { 'CF-Connecting-IP': '10.0.0.99' })).status).toBe(429);
    }
  });

  it('limits requests per IP address across different emails', async () => {
    for (let i = 0; i < 20; i++) {
      expect(
        (await requestCode(`user${i}@example.test`, { 'CF-Connecting-IP': '9.9.9.9' })).status,
      ).toBe(200);
    }
    expect(
      (await requestCode('another@example.test', { 'CF-Connecting-IP': '9.9.9.9' })).status,
    ).toBe(429);
  });

  it('enforces per-email rate limit atomically under concurrent requests', async () => {
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        requestCode('pat@example.test', { 'CF-Connecting-IP': `10.1.0.${i}` }),
      ),
    );
    const okCount = results.filter((r) => r.status === 200).length;
    const limitedCount = results.filter((r) => r.status === 429).length;
    expect(okCount).toBe(5);
    expect(limitedCount).toBe(5);

    const row = await env.DB.prepare(
      "SELECT COUNT(*) AS n FROM login_challenges WHERE email = 'pat@example.test'",
    ).first<{ n: number }>();
    expect(row?.n).toBe(5);
  });

  it('does not collapse requests missing CF-Connecting-IP into a shared unknown IP bucket', async () => {
    for (let i = 0; i < 25; i++) {
      expect((await requestCode(`noip${i}@example.test`)).status).toBe(200);
    }
    // Per-email limit still applies even when CF-Connecting-IP is absent.
    for (let i = 0; i < 5; i++) {
      expect((await requestCode('same-noip@example.test')).status).toBe(200);
    }
    expect((await requestCode('same-noip@example.test')).status).toBe(429);
  });
  it('shares one per-IP bucket across an IPv6 /64, so rotating host bits cannot dodge the limit', async () => {
    for (let i = 0; i < 20; i++) {
      const ip = `2001:db8:abcd:12::${(i + 1).toString(16)}`;
      expect((await requestCode(`v6-${i}@example.test`, { 'CF-Connecting-IP': ip })).status).toBe(
        200,
      );
    }
    const blocked = await requestCode('v6-next@example.test', {
      'CF-Connecting-IP': '2001:db8:abcd:12:dead:beef:0:1',
    });
    expect(blocked.status).toBe(429);
    // A different /64 is a different bucket.
    const other = await requestCode('v6-other@example.test', {
      'CF-Connecting-IP': '2001:db8:abcd:13::1',
    });
    expect(other.status).toBe(200);
  });

  it('does not bucket a blank CF-Connecting-IP header', async () => {
    for (let i = 0; i < 25; i++) {
      expect(
        (await requestCode(`blank${i}@example.test`, { 'CF-Connecting-IP': '   ' })).status,
      ).toBe(200);
    }
  });

  it('opportunistically prunes expired challenges outside the rate-limit window and old verify windows', async () => {
    const now = Math.floor(Date.now() / 1000);
    const oldCreated = now - 3600;
    const recentCreated = now - 700; // expired (>10 min) but still inside 15-min rate window
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO login_challenges (email, code_hmac, created_at, expires_at, ip_hash)
         VALUES ('old@example.test', 'h1', ?, ?, 'ip1')`,
      ).bind(oldCreated, oldCreated + 600),
      env.DB.prepare(
        `INSERT INTO login_challenges (email, code_hmac, created_at, expires_at, ip_hash)
         VALUES ('recent-expired@example.test', 'h2', ?, ?, 'ip2')`,
      ).bind(recentCreated, recentCreated + 600),
      env.DB.prepare(
        `INSERT INTO auth_verify_limits (ip_hash, window_start, attempts) VALUES ('old-ip', 0, 5)`,
      ),
    ]);

    const res = await requestCode('pat@example.test');
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');

    const oldRow = await env.DB.prepare(
      "SELECT 1 FROM login_challenges WHERE email = 'old@example.test'",
    ).first();
    const recentRow = await env.DB.prepare(
      "SELECT 1 FROM login_challenges WHERE email = 'recent-expired@example.test'",
    ).first();
    const oldLimit = await env.DB.prepare(
      "SELECT 1 FROM auth_verify_limits WHERE ip_hash = 'old-ip'",
    ).first();
    expect(oldRow).toBeNull();
    expect(recentRow).not.toBeNull();
    expect(oldLimit).toBeNull();
  });

  it('returns JSON 500 via global error handler when AUTH_SECRET is missing', async () => {
    const ctx = createExecutionContext();
    const res = await app.fetch(
      new Request('http://localhost/api/auth/request', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'http://localhost' },
        body: JSON.stringify({ email: 'pat@example.test' }),
      }),
      { ...env, AUTH_SECRET: '' },
      ctx,
    );
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(500);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    expect(res.headers.get('Permissions-Policy')).toBe(
      'camera=(), microphone=(), geolocation=(), payment=()',
    );
    expect(await res.json()).toEqual({ error: 'internal_error' });
  });
});

describe('POST /api/auth/verify', () => {
  it('signs in with the right code: sets a cookie and stores only its hash', async () => {
    await requestCode('pat@example.test');
    const res = await verify('pat@example.test', lastCode('pat@example.test'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, user: { displayName: 'Pat', role: 'parent' } });

    const cookie = res.headers.get('Set-Cookie')!;
    expect(cookie).toContain('__Host-session=');
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('Secure');
    expect(cookie).toContain('SameSite=Strict');

    // The database must hold the hash of the token, not the token itself.
    const token = /__Host-session=([^;]+)/.exec(cookie)![1]!;
    const row = await env.DB.prepare('SELECT id_hash FROM sessions').first<{ id_hash: string }>();
    expect(row!.id_hash).toBe(await sha256Hex(token));
    expect(row!.id_hash).not.toBe(token);
  });
  it('lets only one of several simultaneous verifies with the same code create a session', async () => {
    await requestCode('pat@example.test');
    const code = lastCode('pat@example.test');
    const results = await Promise.all(
      Array.from({ length: 4 }, () => verify('pat@example.test', code)),
    );
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 401)).toHaveLength(3);
    const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM sessions').first<{ n: number }>();
    expect(row?.n).toBe(1);
  });

  it('labels the device from the User-Agent', async () => {
    await requestCode('pat@example.test');
    const ctx = createExecutionContext();
    await app.fetch(
      new Request('http://localhost/api/auth/verify', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Origin: 'http://localhost',
          'User-Agent':
            'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/120.0 Mobile Safari/537.36',
        },
        body: JSON.stringify({ email: 'pat@example.test', code: lastCode('pat@example.test') }),
      }),
      env,
      ctx,
    );
    await waitOnExecutionContext(ctx);
    const row = await env.DB.prepare('SELECT device_label FROM sessions').first<{
      device_label: string;
    }>();
    expect(row!.device_label).toBe('Android Chrome');
  });

  it('rejects a wrong code with the same answer as an unknown email', async () => {
    await requestCode('pat@example.test');
    const wrong = await verify('pat@example.test', wrongCode(lastCode('pat@example.test')));
    const unknown = await verify('stranger@example.test', '123456');
    expect(wrong.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(await unknown.json()).toEqual(await wrong.json());
  });

  it('allows a code to be used only once', async () => {
    await requestCode('pat@example.test');
    const code = lastCode('pat@example.test');
    expect((await verify('pat@example.test', code)).status).toBe(200);
    expect((await verify('pat@example.test', code)).status).toBe(401);
  });

  it('kills the code after 5 wrong guesses, even if the next guess is right', async () => {
    await requestCode('pat@example.test');
    const code = lastCode('pat@example.test');
    for (let i = 0; i < 5; i++) {
      expect((await verify('pat@example.test', wrongCode(code))).status).toBe(401);
    }
    expect((await verify('pat@example.test', code)).status).toBe(401);
  });

  it('rejects an expired code', async () => {
    await requestCode('pat@example.test');
    await env.DB.prepare('UPDATE login_challenges SET expires_at = 1').run();
    expect((await verify('pat@example.test', lastCode('pat@example.test'))).status).toBe(401);
  });

  it('only accepts the newest code, so asking again retires the older one', async () => {
    await requestCode('pat@example.test');
    const first = lastCode('pat@example.test');
    // created_at has one-second resolution, so push the first code back in time to keep the
    // ordering unambiguous.
    await env.DB.prepare('UPDATE login_challenges SET created_at = created_at - 10').run();
    await requestCode('pat@example.test');
    const second = lastCode('pat@example.test');
    // On the astronomically unlikely chance both random codes match, the assertion below is moot.
    if (first !== second) expect((await verify('pat@example.test', first)).status).toBe(401);
    expect((await verify('pat@example.test', second)).status).toBe(200);
  });

  it("does not accept one person's code for another email", async () => {
    await requestCode('pat@example.test');
    await requestCode('kim@example.test');
    const patsCode = lastCode('pat@example.test');
    // Kim's newest code is a different one, so Pat's code must not work for Kim.
    if (patsCode !== lastCode('kim@example.test')) {
      expect((await verify('kim@example.test', patsCode)).status).toBe(401);
    }
  });

  it('blocks a deactivated person even with a valid code', async () => {
    await requestCode('kim@example.test');
    const code = lastCode('kim@example.test');
    await env.DB.prepare("UPDATE users SET active = 0 WHERE email = 'kim@example.test'").run();
    expect((await verify('kim@example.test', code)).status).toBe(401);
  });

  it('rejects malformed input', async () => {
    expect((await verify('pat@example.test', '12345')).status).toBe(400);
    expect((await verify('pat@example.test', 'abcdef')).status).toBe(400);
    expect((await verify('nope', '123456')).status).toBe(400);
  });

  it('throttles verify attempts by IP before touching login_challenges', async () => {
    await requestCode('pat@example.test', { 'CF-Connecting-IP': '1.2.3.4' });
    const code = lastCode('pat@example.test');
    const attackerIp = { 'CF-Connecting-IP': '5.6.7.8' };

    for (let i = 0; i < 30; i++) {
      const res = await verify(`probe${i}@example.test`, '123456', attackerIp);
      expect(res.status).toBe(401);
    }

    // 31st attempt from the same IP is rejected with 429 before spending an attempt on pat's code.
    const throttled = await verify('pat@example.test', wrongCode(code), attackerIp);
    expect(throttled.status).toBe(429);
    expect(await throttled.json()).toEqual({ error: 'too_many_requests' });

    const row = await env.DB.prepare(
      "SELECT attempts FROM login_challenges WHERE email = 'pat@example.test'",
    ).first<{ attempts: number }>();
    expect(row?.attempts).toBe(0);

    // A different IP can still verify cleanly.
    const ok = await verify('pat@example.test', code, { 'CF-Connecting-IP': '1.2.3.4' });
    expect(ok.status).toBe(200);
  });

  it('opportunistically prunes expired and revoked sessions (and their push tokens) on sign-in', async () => {
    const userRow = await env.DB.prepare(
      "SELECT id FROM users WHERE email = 'pat@example.test'",
    ).first<{ id: number }>();
    const userId = userRow!.id;
    const now = Math.floor(Date.now() / 1000);
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO sessions (id_hash, user_id, device_label, created_at, expires_at, revoked_at, last_seen_at)
         VALUES ('expired-sess', ?, 'Old', 1, 2, NULL, 1)`,
      ).bind(userId),
      env.DB.prepare(
        `INSERT INTO sessions (id_hash, user_id, device_label, created_at, expires_at, revoked_at, last_seen_at)
         VALUES ('revoked-sess', ?, 'Revoked', 1, ?, 10, 1)`,
      ).bind(userId, now + 3600),
      env.DB.prepare(
        `INSERT INTO sessions (id_hash, user_id, device_label, created_at, expires_at, revoked_at, last_seen_at)
         VALUES ('live-sess', ?, 'Live', 1, ?, NULL, 1)`,
      ).bind(userId, now + 3600),
      env.DB.prepare(
        `INSERT INTO push_tokens (token, user_id, session_hash, updated_at)
         VALUES ('fcm-expired-001', ?, 'expired-sess', 1)`,
      ).bind(userId),
      env.DB.prepare(
        `INSERT INTO push_tokens (token, user_id, session_hash, updated_at)
         VALUES ('fcm-live-001', ?, 'live-sess', 1)`,
      ).bind(userId),
    ]);

    await requestCode('pat@example.test');
    const res = await verify('pat@example.test', lastCode('pat@example.test'));
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('no-store');
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');

    const remainingSessions = (
      await env.DB.prepare('SELECT id_hash FROM sessions').all<{ id_hash: string }>()
    ).results.map((r) => r.id_hash);
    expect(remainingSessions).not.toContain('expired-sess');
    expect(remainingSessions).not.toContain('revoked-sess');
    expect(remainingSessions).toContain('live-sess');

    const remainingTokens = (
      await env.DB.prepare('SELECT token FROM push_tokens').all<{ token: string }>()
    ).results.map((r) => r.token);
    expect(remainingTokens).toEqual(['fcm-live-001']);
  });
});

describe('findActorBySession', () => {
  // Signs Pat in and returns the hash the database stores for the session.
  async function signIn(): Promise<string> {
    await requestCode('pat@example.test');
    await verify('pat@example.test', lastCode('pat@example.test'));
    const row = await env.DB.prepare('SELECT id_hash FROM sessions').first<{ id_hash: string }>();
    return row!.id_hash;
  }
  const now = () => Math.floor(Date.now() / 1000);

  it('finds the actor for a live session', async () => {
    const hash = await signIn();
    expect(await findActorBySession(env.DB, hash, now())).toMatchObject({
      role: 'parent',
      displayName: 'Pat',
    });
  });

  it('returns null for an unknown token', async () => {
    expect(await findActorBySession(env.DB, 'nope', now())).toBeNull();
  });

  it('returns null once the session is revoked', async () => {
    const hash = await signIn();
    await env.DB.prepare('UPDATE sessions SET revoked_at = 1').run();
    expect(await findActorBySession(env.DB, hash, now())).toBeNull();
  });

  it('returns null once the session has expired', async () => {
    const hash = await signIn();
    expect(await findActorBySession(env.DB, hash, now() + 91 * 24 * 60 * 60)).toBeNull();
  });

  it('returns null once the person is deactivated', async () => {
    const hash = await signIn();
    await env.DB.prepare('UPDATE users SET active = 0').run();
    expect(await findActorBySession(env.DB, hash, now())).toBeNull();
  });
});
