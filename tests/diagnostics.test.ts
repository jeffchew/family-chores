// Tests for the read-only, PII-free operational diagnostics endpoint (`GET /api/diagnostics/snapshot`).
// Permanent. Run by `npm test`.
import { env } from 'cloudflare:workers';
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/worker';
import type { AppEnv } from '../src/worker/bindings';
import type { Mailer } from '../src/worker/mailer';
import { silentPushSender } from '../src/worker/push';
import { addDays, localDate } from '../src/worker/recurrence';
import type { DiagnosticsSnapshot } from '../src/worker/repositories/diagnostics';
import { call, resetAuthTables, signedIn } from './helpers';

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
