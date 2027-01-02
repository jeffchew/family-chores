// Tests for the guards (session, origin) and the /api/me and /api/admin routes. Permanent.
// Run by `npm test`.
//
// Why: these rules decide who may do what (ADR 0003). Each test pins one rule so a later change
// cannot quietly let a kid into a parent screen or let one person touch another's devices.
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { addDevice, call, resetAuthTables, signedIn, type Caller } from '../../helpers';

let parent: Caller;
let kidA: Caller;
let kidB: Caller;

beforeEach(async () => {
  await resetAuthTables();
  parent = await signedIn('parent', 'Pat');
  kidA = await signedIn('kid', 'Ana');
  kidB = await signedIn('kid', 'Ben');
});

describe('requireSession', () => {
  it('says who the caller is', async () => {
    const res = await call('GET', '/api/me', { as: kidA });
    expect(await res.json()).toEqual({
      id: kidA.id,
      role: 'kid',
      displayName: 'Ana',
      avatarVersion: null,
      timeZone: 'America/New_York',
    });
  });

  it('rejects a request with no cookie or a made-up one', async () => {
    expect((await call('GET', '/api/me')).status).toBe(401);
    expect((await call('GET', '/api/me', { as: { cookie: '__Host-session=nope' } })).status).toBe(
      401,
    );
  });

  it('rejects an expired session', async () => {
    const old = await signedIn('kid', 'Old', { expiresAt: 1 });
    expect((await call('GET', '/api/me', { as: old })).status).toBe(401);
  });

  it('rejects a revoked session and a deactivated person', async () => {
    await call('POST', '/api/me/logout', { as: kidA });
    expect((await call('GET', '/api/me', { as: kidA })).status).toBe(401);

    await call('PATCH', `/api/admin/people/${kidB.id}`, { as: parent, body: { active: false } });
    expect((await call('GET', '/api/me', { as: kidB })).status).toBe(401);
  });

  it('rolls the session forward and refreshes the cookie', async () => {
    // Make the session look unused for a day so the "at most once an hour" gap has passed.
    const longAgo = Math.floor(Date.now() / 1000) - 86400;
    await env.DB.prepare('UPDATE sessions SET last_seen_at = ? WHERE id_hash = ?')
      .bind(longAgo, kidA.sessionId)
      .run();
    const res = await call('GET', '/api/me', { as: kidA });
    expect(res.headers.get('Set-Cookie')).toContain('__Host-session=');

    const row = await env.DB.prepare('SELECT expires_at FROM sessions WHERE id_hash = ?')
      .bind(kidA.sessionId)
      .first<{ expires_at: number }>();
    // Was about 1000 seconds out. Now about 90 days out.
    expect(row!.expires_at).toBeGreaterThan(Date.now() / 1000 + 80 * 86400);

    // A second request straight after does not write or re-send the cookie.
    const again = await call('GET', '/api/me', { as: kidA });
    expect(again.headers.get('Set-Cookie')).toBeNull();
  });
});

describe('requireSameOrigin', () => {
  it('rejects a mutating request with a foreign or missing Origin', async () => {
    const foreign = await call('POST', '/api/me/logout', { as: kidA, origin: 'https://evil.test' });
    expect(foreign.status).toBe(403);
    const missing = await call('POST', '/api/me/logout', { as: kidA, origin: null });
    expect(missing.status).toBe(403);
    // And the session survived both.
    expect((await call('GET', '/api/me', { as: kidA })).status).toBe(200);
  });

  it('also guards sign-in', async () => {
    const res = await call('POST', '/api/auth/request', {
      body: { email: 'a@example.test' },
      origin: 'https://evil.test',
    });
    expect(res.status).toBe(403);
  });

  it('does not require Origin on reads', async () => {
    expect((await call('GET', '/api/me', { as: kidA, origin: null })).status).toBe(200);
  });
});

describe('/api/me devices', () => {
  it('lists my devices and marks the current one', async () => {
    const second = await addDevice(kidA.id);
    const res = await call('GET', '/api/me/sessions', { as: kidA });
    const { sessions } = (await res.json()) as { sessions: { id: string; current: boolean }[] };
    expect(sessions).toHaveLength(2);
    expect(sessions.find((s) => s.current)?.id).toBe(kidA.sessionId);
    expect(sessions.map((s) => s.id)).toContain(second.sessionId);
  });

  it('signs out one of my own devices', async () => {
    const second = await addDevice(kidA.id);
    const res = await call('DELETE', `/api/me/sessions/${second.sessionId}`, { as: kidA });
    expect(res.status).toBe(200);
    expect((await call('GET', '/api/me', { as: second })).status).toBe(401);
  });

  it("cannot sign out someone else's device (looks like not found)", async () => {
    const res = await call('DELETE', `/api/me/sessions/${kidB.sessionId}`, { as: kidA });
    expect(res.status).toBe(404);
    expect((await call('GET', '/api/me', { as: kidB })).status).toBe(200);
  });

  it('logout revokes this device and clears the cookie', async () => {
    const res = await call('POST', '/api/me/logout', { as: kidA });
    expect(res.headers.get('Set-Cookie')).toContain('__Host-session=;');
    expect((await call('GET', '/api/me', { as: kidA })).status).toBe(401);
  });
});

describe('/api/admin people', () => {
  it('lets a parent add, list and deactivate people', async () => {
    const add = await call('POST', '/api/admin/people', {
      as: parent,
      body: { displayName: ' Cy ', email: ' Cy@Example.test ', role: 'kid' },
    });
    expect(add.status).toBe(201);
    const { id } = (await add.json()) as { id: number };

    const list = (await (await call('GET', '/api/admin/people', { as: parent })).json()) as {
      people: { id: number; email: string; displayName: string; active: boolean }[];
    };
    const cy = list.people.find((p) => p.id === id)!;
    expect(cy).toMatchObject({ email: 'cy@example.test', displayName: 'Cy', active: true });

    await call('PATCH', `/api/admin/people/${id}`, { as: parent, body: { active: false } });
    const after = (await (await call('GET', '/api/admin/people', { as: parent })).json()) as {
      people: { id: number; active: boolean }[];
    };
    expect(after.people.find((p) => p.id === id)!.active).toBe(false);
  });

  it('rejects bad input and duplicate emails', async () => {
    const bad = (body: unknown) => call('POST', '/api/admin/people', { as: parent, body });
    expect((await bad({ displayName: 'X', email: 'nope', role: 'kid' })).status).toBe(400);
    expect((await bad({ displayName: '', email: 'x@example.test', role: 'kid' })).status).toBe(400);
    expect((await bad({ displayName: 'X', email: 'x@example.test', role: 'admin' })).status).toBe(
      400,
    );
    const dup = await bad({ displayName: 'Dup', email: 'ANA@example.test', role: 'kid' });
    expect(dup.status).toBe(409);
  });

  it('lets a parent edit a name and an email, but not to one already in use', async () => {
    const edit = (id: number, body: unknown) =>
      call('PATCH', `/api/admin/people/${id}`, { as: parent, body });
    const res = await edit(kidA.id, { displayName: ' Ana B ', email: ' New@Example.test ' });
    expect(res.status).toBe(200);
    const list = (await (await call('GET', '/api/admin/people', { as: parent })).json()) as {
      people: { id: number; email: string; displayName: string; active: boolean; role: string }[];
    };
    expect(list.people.find((p) => p.id === kidA.id)).toMatchObject({
      displayName: 'Ana B',
      email: 'new@example.test',
      active: true,
      role: 'kid',
    });

    // Keeping your own address is fine, taking someone else's is not.
    expect((await edit(kidA.id, { email: 'new@example.test' })).status).toBe(200);
    const other = list.people.find((p) => p.id === kidB.id)!;
    expect((await edit(kidA.id, { email: other.email.toUpperCase() })).status).toBe(409);
  });

  it('rejects an empty or bad edit, and an unknown person', async () => {
    const edit = (id: number, body: unknown) =>
      call('PATCH', `/api/admin/people/${id}`, { as: parent, body });
    expect((await edit(kidA.id, {})).status).toBe(400);
    expect((await edit(kidA.id, { displayName: '  ' })).status).toBe(400);
    expect((await edit(kidA.id, { email: 'nope' })).status).toBe(400);
    expect((await edit(kidA.id, { role: 'parent' })).status).toBe(400);
    expect((await edit(999999, { displayName: 'Ghost' })).status).toBe(404);
  });

  it('will not let a parent deactivate themselves', async () => {
    const res = await call('PATCH', `/api/admin/people/${parent.id}`, {
      as: parent,
      body: { active: false },
    });
    expect(res.status).toBe(400);
    expect((await call('GET', '/api/me', { as: parent })).status).toBe(200);
  });

  it("lets a parent see and revoke a kid's devices", async () => {
    const list = await call('GET', `/api/admin/people/${kidA.id}/sessions`, { as: parent });
    const { sessions } = (await list.json()) as { sessions: { id: string }[] };
    expect(sessions.map((s) => s.id)).toEqual([kidA.sessionId]);

    const del = await call('DELETE', `/api/admin/people/${kidA.id}/sessions/${kidA.sessionId}`, {
      as: parent,
    });
    expect(del.status).toBe(200);
    expect((await call('GET', '/api/me', { as: kidA })).status).toBe(401);
  });

  it('ties a device to its owner: wrong person id gives not found', async () => {
    const res = await call('DELETE', `/api/admin/people/${kidB.id}/sessions/${kidA.sessionId}`, {
      as: parent,
    });
    expect(res.status).toBe(404);
    expect((await call('GET', '/api/me', { as: kidA })).status).toBe(200);
  });

  it('revokes existing sessions and deletes push tokens when a person email changes, but not when unchanged', async () => {
    await call('PUT', '/api/me/push-token', { as: kidA, body: { token: 'fcm-kida-email-001' } });
    const secondDevice = await addDevice(kidA.id);
    await call('PUT', '/api/me/push-token', {
      as: secondDevice,
      body: { token: 'fcm-kida-email-002' },
    });

    // Submitting the same email (different case) or editing only displayName keeps sessions alive.
    expect(
      (
        await call('PATCH', `/api/admin/people/${kidA.id}`, {
          as: parent,
          body: { displayName: 'Ana Updated', email: 'ANA@example.test' },
        })
      ).status,
    ).toBe(200);
    expect((await call('GET', '/api/me', { as: kidA })).status).toBe(200);
    expect((await call('GET', '/api/me', { as: secondDevice })).status).toBe(200);

    // Changing to a new email revokes every existing session and removes their push tokens.
    expect(
      (
        await call('PATCH', `/api/admin/people/${kidA.id}`, {
          as: parent,
          body: { email: 'ana-new@example.test' },
        })
      ).status,
    ).toBe(200);
    expect((await call('GET', '/api/me', { as: kidA })).status).toBe(401);
    expect((await call('GET', '/api/me', { as: secondDevice })).status).toBe(401);

    const remainingTokens = await env.DB.prepare('SELECT token FROM push_tokens WHERE user_id = ?')
      .bind(kidA.id)
      .all<{ token: string }>();
    expect(remainingTokens.results).toEqual([]);
  });

  it('revokes sessions and deletes push tokens on deactivation so reactivation cannot resurrect old cookies', async () => {
    await call('PUT', '/api/me/push-token', { as: kidA, body: { token: 'fcm-kida-deact-001' } });
    const secondDevice = await addDevice(kidA.id);
    await call('PUT', '/api/me/push-token', {
      as: secondDevice,
      body: { token: 'fcm-kida-deact-002' },
    });

    expect(
      (
        await call('PATCH', `/api/admin/people/${kidA.id}`, {
          as: parent,
          body: { active: false },
        })
      ).status,
    ).toBe(200);
    expect((await call('GET', '/api/me', { as: kidA })).status).toBe(401);
    expect((await call('GET', '/api/me', { as: secondDevice })).status).toBe(401);

    const tokensAfterDeactivate = await env.DB.prepare(
      'SELECT token FROM push_tokens WHERE user_id = ?',
    )
      .bind(kidA.id)
      .all<{ token: string }>();
    expect(tokensAfterDeactivate.results).toEqual([]);

    // Reactivating the account must NOT resurrect previously issued session cookies.
    expect(
      (
        await call('PATCH', `/api/admin/people/${kidA.id}`, {
          as: parent,
          body: { active: true },
        })
      ).status,
    ).toBe(200);
    expect((await call('GET', '/api/me', { as: kidA })).status).toBe(401);
    expect((await call('GET', '/api/me', { as: secondDevice })).status).toBe(401);
  });

  it('deletes push tokens when a device is revoked via /api/me/sessions/:id or /api/admin/people/:id/sessions/:sessionId', async () => {
    const secondA = await addDevice(kidA.id);
    await call('PUT', '/api/me/push-token', { as: kidA, body: { token: 'fcm-a-primary-001' } });
    await call('PUT', '/api/me/push-token', { as: secondA, body: { token: 'fcm-a-second-002' } });
    await call('PUT', '/api/me/push-token', { as: kidB, body: { token: 'fcm-b-primary-001' } });

    // Attempting to revoke someone else's session returns 404 and leaves their push token intact.
    expect((await call('DELETE', `/api/me/sessions/${kidB.sessionId}`, { as: kidA })).status).toBe(
      404,
    );
    expect(
      await env.DB.prepare("SELECT 1 FROM push_tokens WHERE token = 'fcm-b-primary-001'").first(),
    ).not.toBeNull();

    // Self-revoking second device deletes only that device's push token.
    expect(
      (await call('DELETE', `/api/me/sessions/${secondA.sessionId}`, { as: kidA })).status,
    ).toBe(200);
    expect(
      await env.DB.prepare("SELECT 1 FROM push_tokens WHERE token = 'fcm-a-second-002'").first(),
    ).toBeNull();
    expect(
      await env.DB.prepare("SELECT 1 FROM push_tokens WHERE token = 'fcm-a-primary-001'").first(),
    ).not.toBeNull();

    // Parent revoking kidA's primary device deletes its push token too.
    expect(
      (
        await call('DELETE', `/api/admin/people/${kidA.id}/sessions/${kidA.sessionId}`, {
          as: parent,
        })
      ).status,
    ).toBe(200);
    expect(
      await env.DB.prepare("SELECT 1 FROM push_tokens WHERE token = 'fcm-a-primary-001'").first(),
    ).toBeNull();
  });

  it('turns concurrent users.email UNIQUE races into 409 email_taken on create and update', async () => {
    const createResults = await Promise.all([
      call('POST', '/api/admin/people', {
        as: parent,
        body: { displayName: 'Race 1', email: 'race@example.test', role: 'kid' },
      }),
      call('POST', '/api/admin/people', {
        as: parent,
        body: { displayName: 'Race 2', email: 'race@example.test', role: 'kid' },
      }),
    ]);
    const createStatuses = createResults.map((r) => r.status).sort();
    expect(createStatuses).toEqual([201, 409]);
    const conflictCreate = createResults.find((r) => r.status === 409)!;
    expect(await conflictCreate.json()).toEqual({ error: 'email_taken' });

    await call('PUT', '/api/me/push-token', { as: kidA, body: { token: 'fcm-race-kida-001' } });
    await call('PUT', '/api/me/push-token', { as: kidB, body: { token: 'fcm-race-kidb-001' } });

    const updateResults = await Promise.all([
      call('PATCH', `/api/admin/people/${kidA.id}`, {
        as: parent,
        body: { email: 'shared-target@example.test' },
      }),
      call('PATCH', `/api/admin/people/${kidB.id}`, {
        as: parent,
        body: { email: 'shared-target@example.test' },
      }),
    ]);
    const updateStatuses = updateResults.map((r) => r.status).sort();
    expect(updateStatuses).toEqual([200, 409]);
    const conflictUpdate = updateResults.find((r) => r.status === 409)!;
    expect(await conflictUpdate.json()).toEqual({ error: 'email_taken' });

    // The losing kid's batch rolled back, so their session and push token remain intact while the
    // winning kid's session and push token were revoked.
    const loser = updateResults[0]!.status === 409 ? kidA : kidB;
    const winner = updateResults[0]!.status === 200 ? kidA : kidB;
    const loserToken = loser === kidA ? 'fcm-race-kida-001' : 'fcm-race-kidb-001';
    const winnerToken = winner === kidA ? 'fcm-race-kida-001' : 'fcm-race-kidb-001';
    expect((await call('GET', '/api/me', { as: loser })).status).toBe(200);
    expect((await call('GET', '/api/me', { as: winner })).status).toBe(401);
    expect(
      await env.DB.prepare('SELECT 1 FROM push_tokens WHERE token = ?').bind(loserToken).first(),
    ).not.toBeNull();
    expect(
      await env.DB.prepare('SELECT 1 FROM push_tokens WHERE token = ?').bind(winnerToken).first(),
    ).toBeNull();
  });
});

describe('API security headers and session pruning on touch', () => {
  it('sets Cache-Control: no-store and X-Content-Type-Options: nosniff on /api/* JSON responses', async () => {
    const responses = await Promise.all([
      call('GET', '/api/me', { as: kidA }),
      call('GET', '/api/me/sessions', { as: kidA }),
      call('GET', '/api/admin/people', { as: parent }),
      call('GET', '/api/me'), // 401 unauthorized
      call('GET', '/api/admin/people', { as: kidA }), // 403 forbidden
      call('POST', '/api/me/logout', { as: kidA, origin: 'https://evil.example' }), // 403 bad_origin
    ]);
    for (const res of responses) {
      expect(res.headers.get('Cache-Control')).toBe('no-store');
      expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');
    }
  });

  it('prunes stale sessions, expired challenges, and old verify windows when rolling a live session forward', async () => {
    const now = Math.floor(Date.now() / 1000);
    const expired = await signedIn('kid', 'ExpiredKid', { expiresAt: 1 });
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO push_tokens (token, user_id, session_hash, updated_at)
         VALUES ('fcm-touch-expired', ?, ?, 1)`,
      ).bind(expired.id, expired.sessionId),
      env.DB.prepare(
        `INSERT INTO login_challenges (email, code_hmac, created_at, expires_at, ip_hash)
         VALUES ('old-touch@example.test', 'h1', ?, ?, 'ip1')`,
      ).bind(now - 3600, now - 3000),
      env.DB.prepare(
        `INSERT INTO login_challenges (email, code_hmac, created_at, expires_at, ip_hash)
         VALUES ('recent-touch@example.test', 'h2', ?, ?, 'ip2')`,
      ).bind(now - 700, now - 100),
      env.DB.prepare(
        `INSERT INTO auth_verify_limits (ip_hash, window_start, attempts) VALUES ('old-touch-ip', 0, 30)`,
      ),
    ]);

    const longAgo = now - 86400;
    await env.DB.prepare('UPDATE sessions SET last_seen_at = ? WHERE id_hash = ?')
      .bind(longAgo, kidA.sessionId)
      .run();

    expect((await call('GET', '/api/me', { as: kidA })).status).toBe(200);
    expect(
      await env.DB.prepare('SELECT 1 FROM sessions WHERE id_hash = ?')
        .bind(expired.sessionId)
        .first(),
    ).toBeNull();
    expect(
      await env.DB.prepare("SELECT 1 FROM push_tokens WHERE token = 'fcm-touch-expired'").first(),
    ).toBeNull();
    expect(
      await env.DB.prepare(
        "SELECT 1 FROM login_challenges WHERE email = 'old-touch@example.test'",
      ).first(),
    ).toBeNull();
    expect(
      await env.DB.prepare(
        "SELECT 1 FROM login_challenges WHERE email = 'recent-touch@example.test'",
      ).first(),
    ).not.toBeNull();
    expect(
      await env.DB.prepare(
        "SELECT 1 FROM auth_verify_limits WHERE ip_hash = 'old-touch-ip'",
      ).first(),
    ).toBeNull();
  });
});
