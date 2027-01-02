// Tests for the read-only, PII-free operational diagnostics endpoint (`GET /api/diagnostics/snapshot`).
// Permanent. Run by `npm test`.
import { env } from 'cloudflare:workers';
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../../src/worker';
import type { AppEnv } from '../../../src/worker/bindings';
import type { Mailer } from '../../../src/worker/services/mailer';
import { silentPushSender } from '../../../src/worker/services/push';
import { addDays, localDate } from '../../../src/worker/domain/recurrence';
import {
  getDiagnosticsSnapshot,
  type DiagnosticsSnapshot,
} from '../../../src/worker/repositories/diagnostics';
import { call, resetAuthTables, signedIn } from '../../helpers';

const DIAG_TOKEN = 'test-diagnostics-secret-token-value';

const noopMailer: Mailer = {
  async sendLoginCode() {},
  async sendAndroidRelease() {},
};

async function fetchSnapshot(
  path: string,
  opts: { token?: string; envOverrides?: Partial<AppEnv> } = {},
): Promise<Response> {
  const app = createApp(noopMailer, silentPushSender);
  const headers: Record<string, string> = {};
  if (opts.token !== undefined) headers.Authorization = `Bearer ${opts.token}`;
  const ctx = createExecutionContext();
  const res = await app.fetch(
    new Request(`http://localhost${path}`, { method: 'GET', headers }),
    { ...env, DIAGNOSTICS_TOKEN: DIAG_TOKEN, ...opts.envOverrides },
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return res;
}

beforeEach(async () => {
  await resetAuthTables();
});

describe('GET /api/diagnostics/snapshot', () => {
  it('fails closed with 401 when DIAGNOSTICS_TOKEN is unset or bearer token is missing/wrong', async () => {
    expect((await fetchSnapshot('/api/diagnostics/snapshot')).status).toBe(401);
    expect((await fetchSnapshot('/api/diagnostics/snapshot', { token: 'wrong' })).status).toBe(401);
    expect(
      (
        await fetchSnapshot('/api/diagnostics/snapshot', {
          token: DIAG_TOKEN,
          envOverrides: { DIAGNOSTICS_TOKEN: '' },
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await fetchSnapshot('/api/diagnostics/snapshot', {
          token: DIAG_TOKEN,
          envOverrides: { DIAGNOSTICS_TOKEN: undefined },
        })
      ).status,
    ).toBe(401);
  });

  it('rejects malformed, future, or >365-day-old since dates with 400', async () => {
    const today = localDate(new Date());
    const tomorrow = addDays(today, 1);
    const tooOld = addDays(today, -366);

    for (const bad of ['not-a-date', '2026-13-40', tomorrow, tooOld]) {
      const res = await fetchSnapshot(`/api/diagnostics/snapshot?since=${bad}`, {
        token: DIAG_TOKEN,
      });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'invalid_input' });
    }
  });

  it('returns operational chore/badge/submission data without leaking any household PII', async () => {
    const parent = await signedIn('parent', 'SecretParentName');
    const kid = await signedIn('kid', 'SecretKidName');

    // Create a tiered chore and a tier-filtered badge.
    const choreRes = await call('POST', '/api/admin/chores', {
      as: parent,
      body: {
        title: 'Wash dishes',
        valueCents: 25,
        maxPerPeriod: 3,
        kind: 'recurring',
        cadence: { type: 'daily' },
        kidIds: [kid.id],
        tiers: [
          { label: 'Small', valueCents: 25 },
          { label: 'Medium', valueCents: 50 },
          { label: 'Large', valueCents: 100 },
        ],
      },
    });
    expect(choreRes.status).toBe(201);
    const { id: choreId } = (await choreRes.json()) as { id: number };

    const badgeRes = await call('POST', '/api/admin/chore-badges', {
      as: parent,
      body: {
        templateId: choreId,
        metric: 'total_completions',
        seasonLabel: '2027 Winter',
        qualifyingTiers: ['Medium', 'Large'],
        tiers: [{ title: 'Bubble Rookie', threshold: 7, bonusCents: 200 }],
      },
    });
    expect(badgeRes.status).toBe(201);

    // Kid submits with a private comment and clientId; parent approves with a private review note.
    const choresList = (await (await call('GET', '/api/me/chores', { as: kid })).json()) as {
      chores: { id: number }[];
    };
    const occId = choresList.chores[0]!.id;
    const submitRes = await call('POST', `/api/me/chores/${occId}/submit`, {
      as: kid,
      body: {
        clientId: 'private-client-id-12345',
        tierLabel: 'Medium',
        comment: 'SUPER_PRIVATE_KID_NOTE',
      },
    });
    expect(submitRes.status).toBe(201);
    const { id: subId } = (await submitRes.json()) as { id: number };

    const approveRes = await call('POST', `/api/admin/submissions/${subId}/approve`, {
      as: parent,
      body: { comment: 'SUPER_PRIVATE_REVIEW_NOTE' },
    });
    expect(approveRes.status).toBe(200);

    const today = localDate(new Date());
    const res = await fetchSnapshot(`/api/diagnostics/snapshot?since=${today}`, {
      token: DIAG_TOKEN,
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('Cache-Control')).toBe('private, no-store');
    expect(res.headers.get('X-Content-Type-Options')).toBe('nosniff');

    const userEmails = (
      await env.DB.prepare('SELECT email FROM users').all<{ email: string }>()
    ).results.map((r) => r.email);
    expect(userEmails.length).toBeGreaterThanOrEqual(2);

    const rawText = await res.text();
    // Strict PII invariant: none of these strings may ever appear in the diagnostics response.
    for (const secret of [
      ...userEmails,
      '@',
      parent.sessionId,
      kid.sessionId,
      'SecretParentName',
      'SecretKidName',
      'SUPER_PRIVATE_KID_NOTE',
      'SUPER_PRIVATE_REVIEW_NOTE',
      'private-client-id-12345',
    ]) {
      expect(rawText).not.toContain(secret);
    }

    const data = JSON.parse(rawText) as DiagnosticsSnapshot;
    expect(data.since).toBe(today);
    expect(data.schemaPhase).toBe('5');
    expect(data.migrations.length).toBeGreaterThan(20);
    expect(data.users).toEqual([
      { id: parent.id, role: 'parent', active: true },
      { id: kid.id, role: 'kid', active: true },
    ]);
    expect(data.choreTemplates).toHaveLength(1);
    expect(data.choreTemplates[0]).toMatchObject({
      id: choreId,
      title: 'Wash dishes',
      tiers: [
        { label: 'Small', valueCents: 25 },
        { label: 'Medium', valueCents: 50 },
        { label: 'Large', valueCents: 100 },
      ],
    });
    expect(data.choreBadges).toHaveLength(1);
    expect(data.choreBadges[0]).toMatchObject({
      templateId: choreId,
      title: 'Bubble Rookie',
      qualifyingTiers: ['Medium', 'Large'],
    });
    expect(data.submissions).toHaveLength(1);
    expect(data.submissions[0]).toMatchObject({
      submissionId: subId,
      templateId: choreId,
      kidId: kid.id,
      status: 'approved',
      tierLabel: 'Medium',
      requestedValueCents: 50,
      centsAwarded: 50,
    });
  });
});

describe('GET /api/diagnostics/snapshot achievements and defaults', () => {
  it('lists badge claims, countdown challenges with their chores, and challenge claims', async () => {
    const parent = await signedIn('parent', 'SecretParentName');
    const kid = await signedIn('kid', 'SecretKidName');
    const today = localDate(new Date());

    const choreRes = await call('POST', '/api/admin/chores', {
      as: parent,
      body: {
        title: 'Practice piano',
        valueCents: 50,
        maxPerPeriod: 1,
        kind: 'recurring',
        cadence: { type: 'daily' },
        kidIds: [kid.id],
      },
    });
    const { id: choreId } = (await choreRes.json()) as { id: number };

    const badgeRes = await call('POST', '/api/admin/chore-badges', {
      as: parent,
      body: {
        templateId: choreId,
        metric: 'total_completions',
        tiers: [{ title: 'First tune', threshold: 1, bonusCents: 200 }],
      },
    });
    expect(badgeRes.status).toBe(201);
    const { badges } = (await badgeRes.json()) as { badges: { id: number }[] };

    const challengeRes = await call('POST', '/api/admin/challenges', {
      as: parent,
      body: {
        title: 'Practice week',
        startsOn: today,
        endsOn: addDays(today, 7),
        targetCount: 1,
        bonusCents: 300,
        choreIds: [choreId],
      },
    });
    expect(challengeRes.status).toBe(201);
    const { challenge } = (await challengeRes.json()) as { challenge: { id: number } };

    // A second challenge with no chores shows an empty chore list, not a missing one.
    const emptyRes = await call('POST', '/api/admin/challenges', {
      as: parent,
      body: {
        title: 'Open challenge',
        startsOn: today,
        endsOn: addDays(today, 3),
        targetCount: 2,
        bonusCents: 100,
        choreIds: [],
      },
    });
    expect(emptyRes.status).toBe(201);
    const { challenge: emptyChallenge } = (await emptyRes.json()) as { challenge: { id: number } };

    const list = (await (await call('GET', '/api/me/chores', { as: kid })).json()) as {
      chores: { id: number }[];
    };
    const submitRes = await call('POST', `/api/me/chores/${list.chores[0]!.id}/submit`, {
      as: kid,
      body: { clientId: 'diag-claims-1' },
    });
    const { id: subId } = (await submitRes.json()) as { id: number };
    expect(
      (await call('POST', `/api/admin/submissions/${subId}/approve`, { as: parent, body: {} }))
        .status,
    ).toBe(200);

    expect(
      (await call('POST', `/api/me/achievements/claim-badge/${badges[0]!.id}`, { as: kid })).status,
    ).toBe(200);
    expect(
      (await call('POST', `/api/me/achievements/claim-challenge/${challenge.id}`, { as: kid }))
        .status,
    ).toBe(200);

    const res = await fetchSnapshot('/api/diagnostics/snapshot', { token: DIAG_TOKEN });
    expect(res.status).toBe(200);
    const data = (await res.json()) as DiagnosticsSnapshot;

    expect(data.choreBadgeClaims).toHaveLength(1);
    expect(data.choreBadgeClaims[0]).toMatchObject({
      kidId: kid.id,
      badgeId: badges[0]!.id,
      bonusCents: 200,
    });
    expect(data.countdownChallenges).toHaveLength(2);
    expect(data.countdownChallenges.find((c) => c.id === challenge.id)).toMatchObject({
      title: 'Practice week',
      targetCount: 1,
      bonusCents: 300,
      archived: false,
      choreIds: [choreId],
    });
    expect(data.countdownChallenges.find((c) => c.id === emptyChallenge.id)).toMatchObject({
      archived: false,
      choreIds: [],
    });
    expect(data.countdownChallengeClaims).toHaveLength(1);
    expect(data.countdownChallengeClaims[0]).toMatchObject({
      kidId: kid.id,
      challengeId: challenge.id,
      completedCount: 1,
      bonusCents: 300,
    });
  });

  it('looks back 30 days when since is missing or blank', async () => {
    const today = localDate(new Date());
    for (const path of ['/api/diagnostics/snapshot', '/api/diagnostics/snapshot?since=']) {
      const res = await fetchSnapshot(path, { token: DIAG_TOKEN });
      expect(res.status).toBe(200);
      const data = (await res.json()) as DiagnosticsSnapshot;
      expect(data.since).toBe(addDays(today, -30));
    }
  });

  it('accepts the oldest and the newest allowed since dates', async () => {
    const today = localDate(new Date());
    for (const since of [addDays(today, -365), today]) {
      const res = await fetchSnapshot(`/api/diagnostics/snapshot?since=${since}`, {
        token: DIAG_TOKEN,
      });
      expect(res.status).toBe(200);
      expect(((await res.json()) as DiagnosticsSnapshot).since).toBe(since);
    }
  });

  it('refuses an Authorization header that is not a bearer token', async () => {
    const app = createApp(noopMailer, silentPushSender);
    for (const header of ['Basic abc', `Bearer`, `Bearer   `, DIAG_TOKEN]) {
      const ctx = createExecutionContext();
      const res = await app.fetch(
        new Request('http://localhost/api/diagnostics/snapshot', {
          headers: { Authorization: header },
        }),
        { ...env, DIAGNOSTICS_TOKEN: DIAG_TOKEN },
        ctx,
      );
      await waitOnExecutionContext(ctx);
      expect(res.status).toBe(401);
    }
  });
});

describe('getDiagnosticsSnapshot', () => {
  it('returns empty lists and no schema phase when the batch answers without rows', async () => {
    const statement = { bind: () => statement };
    const db = {
      prepare: () => statement,
      batch: async () => Array.from({ length: 11 }, () => ({})),
    } as unknown as D1Database;

    const snapshot = await getDiagnosticsSnapshot(db, {
      since: '2026-01-01',
      sinceEpoch: 1,
      now: 2,
    });

    expect(snapshot).toEqual({
      generatedAt: 2,
      since: '2026-01-01',
      schemaPhase: null,
      migrations: [],
      users: [],
      choreTemplates: [],
      choreAssignments: [],
      choreBadges: [],
      choreBadgeClaims: [],
      countdownChallenges: [],
      countdownChallengeClaims: [],
      submissions: [],
    });
  });
});
