// Tests for the push token repository (src/worker/repositories/pushTokens.ts). Permanent.
//
// Why: a push token ties a phone to one signed-in person on one device. The rules around it keep
// alerts private and bounded (ADR 0028): a rotated token replaces the old one, a phone handed to
// another person stops alerting the first, a revoked or expired device and a deactivated person
// get nothing, and one person can never fan out past the limits Cloudflare puts on a request.
// tests/push.test.ts covers the routes and the message wording; these tests go straight to the
// real test D1 so each insert, replace, expire and delete path is checked on its own.
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  deletePushTokens,
  deletePushTokensForSession,
  getBonusRequestPushContext,
  getRedemptionPushContext,
  getSubmissionPushContext,
  getTransferPushContext,
  listLivePushTokensForParents,
  listLivePushTokensForUser,
  loadBonusRequestedPushData,
  loadChoreSubmittedPushData,
  loadRewardRequestedPushData,
  upsertPushToken,
} from '../../../src/worker/repositories/pushTokens';
import { addDevice, resetAuthTables, signedIn, type Caller } from '../../helpers';

const NOW = 2_000_000;
const MISSING_ID = 999_999;

let parentA: Caller;
let parentB: Caller;
let kid: Caller;

/** Registers a token for a signed-in device, as the push-token route does. */
async function register(token: string, who: Pick<Caller, 'id' | 'sessionId'>, now = NOW) {
  await upsertPushToken(env.DB, { token, userId: who.id, sessionHash: who.sessionId, now });
}

/** Every stored token, oldest name first. */
async function allTokens(): Promise<string[]> {
  const { results } = await env.DB.prepare('SELECT token FROM push_tokens ORDER BY token').all<{
    token: string;
  }>();
  return results.map((r) => r.token);
}

/** A device that is signed in now, with every token it needs to count as live at `NOW`. */
async function liveDevice(userId: number): Promise<Caller> {
  const device = await addDevice(userId, { expiresAt: NOW + 10_000 });
  return { id: userId, ...device };
}

beforeEach(async () => {
  await resetAuthTables();
  parentA = await signedIn('parent', 'Alex', { expiresAt: NOW + 10_000 });
  parentB = await signedIn('parent', 'Morgan', { expiresAt: NOW + 10_000 });
  kid = await signedIn('kid', 'Leo', { expiresAt: NOW + 10_000 });
});

describe('upsertPushToken', () => {
  it('stores a token for the person and the session it was registered from', async () => {
    await register('fcm-leo-0001', kid);
    const row = await env.DB.prepare('SELECT * FROM push_tokens WHERE token = ?')
      .bind('fcm-leo-0001')
      .first();
    expect(row).toEqual({
      token: 'fcm-leo-0001',
      user_id: kid.id,
      session_hash: kid.sessionId,
      updated_at: NOW,
    });
  });

  it('replaces the old token of the same session when the phone rotates its token', async () => {
    await register('fcm-leo-old1', kid);
    await register('fcm-leo-new1', kid, NOW + 1);
    expect(await allTokens()).toEqual(['fcm-leo-new1']);
  });

  it('refreshes the time when the same token is registered again', async () => {
    await register('fcm-leo-0001', kid);
    await register('fcm-leo-0001', kid, NOW + 50);
    const row = await env.DB.prepare('SELECT updated_at FROM push_tokens').first<{
      updated_at: number;
    }>();
    expect(row?.updated_at).toBe(NOW + 50);
    expect(await allTokens()).toEqual(['fcm-leo-0001']);
  });

  it('leaves the tokens of the same person on other devices alone', async () => {
    const tablet = await liveDevice(kid.id);
    await register('fcm-leo-phone', kid);
    await register('fcm-leo-tablet', tablet);
    expect(await allTokens()).toEqual(['fcm-leo-phone', 'fcm-leo-tablet']);
  });

  it('hands a phone to the next person who signs in on it, so the first stops getting alerts', async () => {
    await register('fcm-shared-phone', kid);
    await register('fcm-shared-phone', parentA, NOW + 5);
    const row = await env.DB.prepare('SELECT user_id, session_hash FROM push_tokens').first<{
      user_id: number;
      session_hash: string;
    }>();
    expect(row).toEqual({ user_id: parentA.id, session_hash: parentA.sessionId });
    expect(await listLivePushTokensForUser(env.DB, kid.id, NOW)).toEqual([]);
    expect(await listLivePushTokensForUser(env.DB, parentA.id, NOW)).toEqual(['fcm-shared-phone']);
  });

  it('keeps only the newest ten tokens for one person', async () => {
    for (let i = 1; i <= 12; i += 1) {
      const device = await liveDevice(kid.id);
      await register(`fcm-leo-${String(i).padStart(2, '0')}`, device, NOW + i);
    }
    const tokens = await allTokens();
    expect(tokens).toHaveLength(10);
    expect(tokens).not.toContain('fcm-leo-01');
    expect(tokens).not.toContain('fcm-leo-02');
    expect(tokens).toContain('fcm-leo-12');
  });

  it('drops the same tokens every time when several share one timestamp', async () => {
    for (let i = 1; i <= 12; i += 1) {
      const device = await liveDevice(kid.id);
      await register(`fcm-leo-${String(i).padStart(2, '0')}`, device, NOW);
    }
    const tokens = await allTokens();
    expect(tokens).toHaveLength(10);
    expect(tokens).not.toContain('fcm-leo-01');
    expect(tokens).not.toContain('fcm-leo-02');
  });

  it('does not count one person’s tokens against another’s limit', async () => {
    for (let i = 1; i <= 10; i += 1) {
      const device = await liveDevice(kid.id);
      await register(`fcm-leo-${String(i).padStart(2, '0')}`, device, NOW + i);
    }
    await register('fcm-alex-001', parentA, NOW + 100);
    expect(await allTokens()).toHaveLength(11);
  });
});

describe('deletePushTokensForSession', () => {
  it('removes the one token it is given for that session', async () => {
    const tablet = await liveDevice(kid.id);
    await register('fcm-leo-phone', kid);
    await register('fcm-leo-tablet', tablet);
    await deletePushTokensForSession(env.DB, kid.sessionId, 'fcm-leo-phone');
    expect(await allTokens()).toEqual(['fcm-leo-tablet']);
  });

  it('never removes a token that belongs to a different session', async () => {
    await register('fcm-leo-phone', kid);
    await deletePushTokensForSession(env.DB, parentA.sessionId, 'fcm-leo-phone');
    expect(await allTokens()).toEqual(['fcm-leo-phone']);
  });

  it('removes every token of the session when no token is named, and no one else’s', async () => {
    await register('fcm-leo-phone', kid);
    await register('fcm-alex-phone', parentA);
    await deletePushTokensForSession(env.DB, kid.sessionId);
    expect(await allTokens()).toEqual(['fcm-alex-phone']);
  });
});

describe('deletePushTokens', () => {
  it('does nothing for an empty list', async () => {
    await register('fcm-leo-phone', kid);
    await deletePushTokens(env.DB, []);
    expect(await allTokens()).toEqual(['fcm-leo-phone']);
  });

  it('removes the named tokens, ignores unknown ones and keeps the rest', async () => {
    await register('fcm-leo-phone', kid);
    await register('fcm-alex-phone', parentA);
    await deletePushTokens(env.DB, ['fcm-leo-phone', 'fcm-never-saved']);
    expect(await allTokens()).toEqual(['fcm-alex-phone']);
  });

  it('removes a long list in chunks so no single statement passes the bind limit', async () => {
    const tokens = Array.from({ length: 120 }, (_, i) => `fcm-bulk-${String(i).padStart(3, '0')}`);
    await env.DB.batch(
      tokens.map((token) =>
        env.DB.prepare(
          'INSERT INTO push_tokens (token, user_id, session_hash, updated_at) VALUES (?, ?, ?, ?)',
        ).bind(token, kid.id, kid.sessionId, NOW),
      ),
    );
    await register('fcm-keep-me-1', parentA);
    await deletePushTokens(env.DB, tokens);
    expect(await allTokens()).toEqual(['fcm-keep-me-1']);
  });
});

describe('listLivePushTokensForUser', () => {
  it('lists the newest token first', async () => {
    const tablet = await liveDevice(kid.id);
    await register('fcm-leo-phone', kid, NOW);
    await register('fcm-leo-tablet', tablet, NOW + 10);
    expect(await listLivePushTokensForUser(env.DB, kid.id, NOW)).toEqual([
      'fcm-leo-tablet',
      'fcm-leo-phone',
    ]);
  });

  it('only lists the person’s own tokens', async () => {
    await register('fcm-leo-phone', kid);
    await register('fcm-alex-phone', parentA);
    expect(await listLivePushTokensForUser(env.DB, kid.id, NOW)).toEqual(['fcm-leo-phone']);
  });

  it('drops a device that was signed out (revoked)', async () => {
    await register('fcm-leo-phone', kid);
    await env.DB.prepare('UPDATE sessions SET revoked_at = ? WHERE id_hash = ?')
      .bind(NOW - 1, kid.sessionId)
      .run();
    expect(await listLivePushTokensForUser(env.DB, kid.id, NOW)).toEqual([]);
  });

  it('drops a device whose sign-in has expired, and keeps it until the second it does', async () => {
    const short = await addDevice(kid.id, { expiresAt: NOW + 100 });
    await register('fcm-leo-short', { id: kid.id, sessionId: short.sessionId });
    expect(await listLivePushTokensForUser(env.DB, kid.id, NOW + 99)).toEqual(['fcm-leo-short']);
    expect(await listLivePushTokensForUser(env.DB, kid.id, NOW + 100)).toEqual([]);
  });

  it('drops everything for a deactivated person', async () => {
    await register('fcm-leo-phone', kid);
    await env.DB.prepare('UPDATE users SET active = 0 WHERE id = ?').bind(kid.id).run();
    expect(await listLivePushTokensForUser(env.DB, kid.id, NOW)).toEqual([]);
  });

  it('returns at most 40 tokens in one send', async () => {
    await env.DB.batch(
      Array.from({ length: 45 }, (_, i) =>
        env.DB.prepare(
          'INSERT INTO push_tokens (token, user_id, session_hash, updated_at) VALUES (?, ?, ?, ?)',
        ).bind(`fcm-many-${String(i).padStart(2, '0')}`, kid.id, kid.sessionId, NOW + i),
      ),
    );
    const tokens = await listLivePushTokensForUser(env.DB, kid.id, NOW);
    expect(tokens).toHaveLength(40);
    expect(tokens[0]).toBe('fcm-many-44');
  });
});

describe('listLivePushTokensForParents', () => {
  it('lists parent tokens only, never a kid’s', async () => {
    await register('fcm-leo-phone', kid);
    await register('fcm-alex-phone', parentA, NOW + 1);
    await register('fcm-morgan-phone', parentB, NOW + 2);
    expect(await listLivePushTokensForParents(env.DB, NOW)).toEqual([
      'fcm-morgan-phone',
      'fcm-alex-phone',
    ]);
  });

  it('skips the parent who acted, so they do not notify themselves', async () => {
    await register('fcm-alex-phone', parentA, NOW + 1);
    await register('fcm-morgan-phone', parentB, NOW + 2);
    expect(await listLivePushTokensForParents(env.DB, NOW, parentA.id)).toEqual([
      'fcm-morgan-phone',
    ]);
  });

  it('drops revoked devices and deactivated parents', async () => {
    await register('fcm-alex-phone', parentA);
    await register('fcm-morgan-phone', parentB);
    await env.DB.prepare('UPDATE sessions SET revoked_at = ? WHERE id_hash = ?')
      .bind(NOW - 1, parentA.sessionId)
      .run();
    expect(await listLivePushTokensForParents(env.DB, NOW)).toEqual(['fcm-morgan-phone']);
    await env.DB.prepare('UPDATE users SET active = 0 WHERE id = ?').bind(parentB.id).run();
    expect(await listLivePushTokensForParents(env.DB, NOW)).toEqual([]);
  });

  it('drops expired sign-ins', async () => {
    await register('fcm-alex-phone', parentA);
    expect(await listLivePushTokensForParents(env.DB, NOW + 10_000)).toEqual([]);
  });
});

describe('notification context lookups for something that no longer exists', () => {
  it('give back null instead of throwing, so a missing row never breaks a user’s action', async () => {
    expect(await getSubmissionPushContext(env.DB, MISSING_ID)).toBeNull();
    expect(await getRedemptionPushContext(env.DB, MISSING_ID)).toBeNull();
    expect(await getTransferPushContext(env.DB, MISSING_ID)).toBeNull();
    expect(await getBonusRequestPushContext(env.DB, MISSING_ID)).toBeNull();
  });

  it('still return the live parent tokens when the thing they describe is missing', async () => {
    await register('fcm-alex-phone', parentA);
    const expected = { context: null, tokens: ['fcm-alex-phone'] };
    expect(await loadChoreSubmittedPushData(env.DB, MISSING_ID, NOW)).toEqual(expected);
    expect(await loadRewardRequestedPushData(env.DB, MISSING_ID, NOW)).toEqual(expected);
    expect(await loadBonusRequestedPushData(env.DB, MISSING_ID, NOW)).toEqual(expected);
  });

  it('leave the acting parent out of the tokens', async () => {
    await register('fcm-alex-phone', parentA);
    await register('fcm-morgan-phone', parentB);
    const res = await loadBonusRequestedPushData(env.DB, MISSING_ID, NOW, parentA.id);
    expect(res.tokens).toEqual(['fcm-morgan-phone']);
  });
});
