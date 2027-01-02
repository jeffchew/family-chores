// Tests for the parent's "view as kid" preview: GET /api/admin/kids/:id/chores. Permanent.
//
// Why: ADR 0007 lets a parent look at a kid's chore list without signing in as the kid. These
// tests pin the three promises that make that safe: only a parent can ask, it only ever shows
// the kid that was asked for, and it is read-only (it changes nothing the kid's own read does
// not already change).
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { addDays, localDate } from '../../../src/worker/domain/recurrence';
import { call, resetAuthTables, signedIn, type Caller } from '../../helpers';

let parent: Caller;
let ava: Caller;
let ben: Caller;

interface ChoreList {
  chores: { id: number; title: string }[];
}

// Creates a template and assigns it to the given kids daily, through the real API.
async function assignDaily(title: string, kidIds: number[]): Promise<void> {
  const made = await call('POST', '/api/admin/templates', {
    as: parent,
    body: { title, description: '', valueCents: 50, maxPerPeriod: 1 },
  });
  const { id: templateId } = (await made.json()) as { id: number };
  const res = await call('POST', '/api/admin/assignments', {
    as: parent,
    body: { templateId, kidIds, kind: 'recurring', cadence: { type: 'daily' } },
  });
  expect(res.status).toBe(201);
}

describe('/api/admin/kids/:id/chores', () => {
  beforeEach(async () => {
    await resetAuthTables();
    parent = await signedIn('parent', 'Pat');
    ava = await signedIn('kid', 'Ava');
    ben = await signedIn('kid', 'Ben');
  });

  it('refuses an anonymous caller and a kid', async () => {
    expect((await call('GET', `/api/admin/kids/${ava.id}/chores`)).status).toBe(401);
    // A kid may not use the preview, not even for themselves or a sibling.
    expect((await call('GET', `/api/admin/kids/${ava.id}/chores`, { as: ava })).status).toBe(403);
    expect((await call('GET', `/api/admin/kids/${ben.id}/chores`, { as: ava })).status).toBe(403);
  });

  it("shows a parent the same list the kid sees, and only that kid's", async () => {
    await assignDaily('Feed the cat', [ava.id]);
    await assignDaily('Take out trash', [ben.id]);

    const preview = await call('GET', `/api/admin/kids/${ava.id}/chores`, { as: parent });
    expect(preview.status).toBe(200);
    const previewBody = (await preview.json()) as ChoreList;
    expect(previewBody.chores.map((c) => c.title)).toEqual(['Feed the cat']);

    const own = (await (await call('GET', '/api/me/chores', { as: ava })).json()) as ChoreList;
    expect(previewBody).toEqual(own);
  });

  it('does not duplicate occurrences when previewed repeatedly', async () => {
    await assignDaily('Feed the cat', [ava.id]);
    await call('GET', `/api/admin/kids/${ava.id}/chores`, { as: parent });
    await call('GET', `/api/admin/kids/${ava.id}/chores`, { as: parent });
    await call('GET', '/api/me/chores', { as: ava });
    const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM chore_occurrences').first<{
      n: number;
    }>();
    expect(row?.n).toBe(1);
  });

  it('gives 404 for a parent id, an unknown id and a deactivated kid', async () => {
    expect((await call('GET', `/api/admin/kids/${parent.id}/chores`, { as: parent })).status).toBe(
      404,
    );
    expect((await call('GET', '/api/admin/kids/999999/chores', { as: parent })).status).toBe(404);
    await env.DB.prepare('UPDATE users SET active = 0 WHERE id = ?').bind(ben.id).run();
    expect((await call('GET', `/api/admin/kids/${ben.id}/chores`, { as: parent })).status).toBe(
      404,
    );
  });

  it('gives 400 for an id that is not a positive whole number', async () => {
    expect((await call('GET', '/api/admin/kids/abc/chores', { as: parent })).status).toBe(400);
    expect((await call('GET', '/api/admin/kids/0/chores', { as: parent })).status).toBe(400);
  });

  it('looks back with ?date= and refuses a future or too-old day (ADR 0012)', async () => {
    const made = await call('POST', '/api/admin/templates', {
      as: parent,
      body: { title: 'Feed the cat', description: '', valueCents: 50, maxPerPeriod: 1 },
    });
    const { id: templateId } = (await made.json()) as { id: number };
    await call('POST', '/api/admin/assignments', {
      as: parent,
      body: {
        templateId,
        kidIds: [ava.id],
        kind: 'recurring',
        cadence: { type: 'daily' },
        startsOn: '2020-01-01',
      },
    });
    const day = (offset: number): string => addDays(localDate(new Date()), offset);
    const past = await call('GET', `/api/admin/kids/${ava.id}/chores?date=${day(-5)}`, {
      as: parent,
    });
    expect(past.status).toBe(200);
    expect(((await past.json()) as ChoreList).chores).toHaveLength(1);
    const tooOld = await call('GET', `/api/admin/kids/${ava.id}/chores?date=${day(-40)}`, {
      as: parent,
    });
    expect(tooOld.status).toBe(400);
    const future = await call('GET', `/api/admin/kids/${ava.id}/chores?date=${day(3)}`, {
      as: parent,
    });
    expect(future.status).toBe(400);
  });

  it('leaves the parent signed in as themselves', async () => {
    // The preview must never swap identities: /api/me still says this is the parent.
    await call('GET', `/api/admin/kids/${ava.id}/chores`, { as: parent });
    const whoami = (await (await call('GET', '/api/me', { as: parent })).json()) as {
      id: number;
      role: string;
    };
    expect(whoami).toMatchObject({ id: parent.id, role: 'parent' });
  });
});

// The kid's money next to the screen switcher. It is read from users.balance_cents, which the
// ledger writers keep equal to the ledger sum (I1).
describe('the balance (/api/me/balance and /api/admin/kids/:id/balance)', () => {
  beforeEach(async () => {
    await resetAuthTables();
    parent = await signedIn('parent', 'Pat');
    ava = await signedIn('kid', 'Ava');
    ben = await signedIn('kid', 'Ben');
  });

  // Writes a ledger row directly and recomputes the cache as the app does (I1). Only the tests do
  // this; the app writes it on approval.
  async function credit(kidId: number, cents: number, refId: number): Promise<void> {
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO point_ledger (kid_id, delta_cents, type, ref_type, ref_id, actor_id, created_at)
         VALUES (?, ?, 'chore', 'chore_submission', ?, ?, 1)`,
      ).bind(kidId, cents, refId, parent.id),
      env.DB.prepare(
        `UPDATE users SET balance_cents = (SELECT COALESCE(SUM(delta_cents), 0) FROM point_ledger
                                           WHERE kid_id = ?) WHERE id = ?`,
      ).bind(kidId, kidId),
    ]);
  }

  it("gives each kid only their own total, and a parent preview of a kid's total", async () => {
    await credit(ava.id, 150, 1);
    await credit(ava.id, 75, 2);
    await credit(ben.id, 500, 3);
    const own = await call('GET', '/api/me/balance', { as: ava });
    expect(await own.json()).toEqual({
      balanceCents: 225,
      investingCents: 0,
      readyInvestmentsCount: 0,
      savingsCents: 0,
      savingsInterestReadyCents: 0,
      savingsInterestReadyWeeks: 0,
    });
    const preview = await call('GET', `/api/admin/kids/${ben.id}/balance`, { as: parent });
    expect(await preview.json()).toEqual({
      balanceCents: 500,
      investingCents: 0,
      readyInvestmentsCount: 0,
      savingsCents: 0,
      savingsInterestReadyCents: 0,
      savingsInterestReadyWeeks: 0,
    });
  });

  it('is zero with no ledger rows, and for a parent', async () => {
    expect(await (await call('GET', '/api/me/balance', { as: ava })).json()).toEqual({
      balanceCents: 0,
      investingCents: 0,
      readyInvestmentsCount: 0,
      savingsCents: 0,
      savingsInterestReadyCents: 0,
      savingsInterestReadyWeeks: 0,
    });
    expect(await (await call('GET', '/api/me/balance', { as: parent })).json()).toEqual({
      balanceCents: 0,
      investingCents: 0,
      readyInvestmentsCount: 0,
      savingsCents: 0,
      savingsInterestReadyCents: 0,
      savingsInterestReadyWeeks: 0,
    });
  });

  it('refuses a kid, a parent id and a made-up id on the preview route', async () => {
    expect((await call('GET', `/api/admin/kids/${ben.id}/balance`, { as: ava })).status).toBe(403);
    expect((await call('GET', `/api/admin/kids/${parent.id}/balance`, { as: parent })).status).toBe(
      404,
    );
    expect((await call('GET', '/api/admin/kids/999999/balance', { as: parent })).status).toBe(404);
  });
});
