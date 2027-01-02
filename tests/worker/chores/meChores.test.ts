// Tests for the kid's own chores: GET /api/me/chores and GET /api/me/chores/:id. Permanent.
//
// Why: this is the first route that returns a kid's private data, so it carries the real
// sibling-isolation test promised in the Phase 2 roadmap note: a kid cannot read the sibling's
// data, and asking for it looks the same as asking for something that does not exist (404).
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  addDays,
  localDate,
  LOOKBACK_DAYS,
  periodKeysForDay,
} from '../../../src/worker/domain/recurrence';
import { refreshKidOccurrences } from '../../../src/worker/repositories/choreOccurrences';
import {
  listPendingChoreDates,
  submitChore,
} from '../../../src/worker/repositories/choreSubmissions';
import { call, resetAuthTables, signedIn, type Caller } from '../../helpers';

let parent: Caller;
let ava: Caller;
let ben: Caller;
let templateId: number;

// Creates a template through the real API, as the parent.
async function makeTemplate(title: string, maxPerPeriod = 1, valueCents = 50): Promise<number> {
  const res = await call('POST', '/api/admin/templates', {
    as: parent,
    body: { title, description: 'Every bit', valueCents, maxPerPeriod },
  });
  return ((await res.json()) as { id: number }).id;
}

// Assigns a template to kids through the real API, as the parent.
async function assign(body: Record<string, unknown>): Promise<void> {
  const res = await call('POST', '/api/admin/assignments', { as: parent, body });
  expect(res.status).toBe(201);
}

interface ChoreList {
  chores: { id: number; title: string; kind: string; remaining: number; used: number }[];
}

describe('/api/me/chores', () => {
  beforeEach(async () => {
    await resetAuthTables();
    parent = await signedIn('parent', 'Pat');
    ava = await signedIn('kid', 'Ava');
    ben = await signedIn('kid', 'Ben');
    templateId = await makeTemplate('Take out trash', 3);
  });

  it('refuses an anonymous caller', async () => {
    expect((await call('GET', '/api/me/chores')).status).toBe(401);
    expect((await call('GET', '/api/me/chores/1')).status).toBe(401);
  });

  it('is empty for a kid with no assignments', async () => {
    const res = await call('GET', '/api/me/chores', { as: ava });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ chores: [], pendingDates: [], pendingBonusRequests: [] });
  });

  it("creates today's occurrence on first read, with template details and the cap", async () => {
    await assign({ templateId, kidIds: [ava.id], kind: 'recurring', cadence: { type: 'daily' } });
    const res = await call('GET', '/api/me/chores', { as: ava });
    const body = (await res.json()) as { chores: Record<string, unknown>[] };
    expect(body.chores).toHaveLength(1);
    expect(body.chores[0]).toMatchObject({
      title: 'Take out trash',
      description: 'Every bit',
      valueCents: 50,
      kind: 'recurring',
      maxPerPeriod: 3,
      used: 0,
      remaining: 3,
    });
  });

  it('does not duplicate when read repeatedly', async () => {
    await assign({ templateId, kidIds: [ava.id], kind: 'recurring', cadence: { type: 'daily' } });
    await call('GET', '/api/me/chores', { as: ava });
    await call('GET', '/api/me/chores', { as: ava });
    const body = (await (await call('GET', '/api/me/chores', { as: ava })).json()) as ChoreList;
    expect(body.chores).toHaveLength(1);
  });

  it('shows an ad-hoc chore', async () => {
    await assign({ templateId, kidIds: [ava.id], kind: 'adhoc' });
    const body = (await (await call('GET', '/api/me/chores', { as: ava })).json()) as ChoreList;
    expect(body.chores.map((c) => c.kind)).toEqual(['adhoc']);
  });

  it('hides an archived assignment', async () => {
    await assign({ templateId, kidIds: [ava.id], kind: 'recurring', cadence: { type: 'daily' } });
    const list = (await (await call('GET', '/api/admin/assignments', { as: parent })).json()) as {
      assignments: { id: number }[];
    };
    await call('PATCH', `/api/admin/assignments/${list.assignments[0]?.id}`, {
      as: parent,
      body: { archived: true },
    });
    const body = (await (await call('GET', '/api/me/chores', { as: ava })).json()) as ChoreList;
    expect(body.chores).toEqual([]);
  });

  it('reflects slots used by pending and approved submissions, not rejected ones', async () => {
    await assign({ templateId, kidIds: [ava.id], kind: 'recurring', cadence: { type: 'daily' } });
    const first = (await (await call('GET', '/api/me/chores', { as: ava })).json()) as ChoreList;
    const occurrenceId = first.chores[0]!.id;
    for (const [seq, status] of [
      [1, 'pending'],
      [2, 'approved'],
      [3, 'rejected'],
    ] as const) {
      await env.DB.prepare(
        `INSERT INTO chore_submissions (occurrence_id, kid_id, seq, client_id, submitted_at, status)
         VALUES (?, ?, ?, ?, 1, ?)`,
      )
        .bind(occurrenceId, ava.id, seq, `me-chores-${seq}`, status)
        .run();
    }
    const body = (await (await call('GET', '/api/me/chores', { as: ava })).json()) as ChoreList;
    expect(body.chores[0]).toMatchObject({ used: 2, remaining: 1 });
  });

  it('gives a parent an empty list and generates nothing for them', async () => {
    await assign({ templateId, kidIds: [ava.id], kind: 'recurring', cadence: { type: 'daily' } });
    const res = await call('GET', '/api/me/chores', { as: parent });
    expect(await res.json()).toEqual({ chores: [], pendingDates: [], pendingBonusRequests: [] });
    const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM chore_occurrences').first<{
      n: number;
    }>();
    expect(row?.n).toBe(0);
  });

  describe('looking back with ?date= (ADR 0012)', () => {
    // The clock is real here, so dates are worked out from today rather than fixed.
    const dayOffset = (days: number): string => addDays(localDate(new Date()), days);

    beforeEach(async () => {
      // Started long ago, so every day in the window is covered.
      await assign({
        templateId,
        kidIds: [ava.id],
        kind: 'recurring',
        cadence: { type: 'daily' },
        startsOn: '2020-01-01',
      });
    });

    it('shows a missed chore on a past day, read-only', async () => {
      const res = await call('GET', `/api/me/chores?date=${dayOffset(-3)}`, { as: ava });
      expect(res.status).toBe(200);
      const body = (await res.json()) as { chores: { status: string; periodKey: string }[] };
      expect(body.chores).toHaveLength(1);
      expect(body.chores[0]?.status).toBe('expired');
    });

    it('accepts the oldest day in the window', async () => {
      expect((await call('GET', `/api/me/chores?date=${dayOffset(-30)}`, { as: ava })).status).toBe(
        200,
      );
    });

    it('refuses a day older than the window', async () => {
      const res = await call('GET', `/api/me/chores?date=${dayOffset(-32)}`, { as: ava });
      expect(res.status).toBe(400);
    });

    it('refuses a future day', async () => {
      const res = await call('GET', `/api/me/chores?date=${dayOffset(2)}`, { as: ava });
      expect(res.status).toBe(400);
    });

    it('refuses a value that is not a date', async () => {
      expect((await call('GET', '/api/me/chores?date=nope', { as: ava })).status).toBe(400);
    });

    it('still shows today when the date is today', async () => {
      const res = await call('GET', `/api/me/chores?date=${dayOffset(0)}`, { as: ava });
      const body = (await res.json()) as { chores: { status: string }[] };
      expect(body.chores).toHaveLength(1);
      expect(body.chores[0]?.status).toBe('open');
    });

    it("never shows a sibling's past chores", async () => {
      const res = await call('GET', `/api/me/chores?date=${dayOffset(-3)}`, { as: ben });
      expect(await res.json()).toEqual({ chores: [], pendingDates: [], pendingBonusRequests: [] });
    });
  });

  describe('sibling isolation', () => {
    beforeEach(async () => {
      // Same template, both kids. Two independent assignments.
      await assign({
        templateId,
        kidIds: [ava.id, ben.id],
        kind: 'recurring',
        cadence: { type: 'daily' },
      });
    });

    it("lists only the caller's own chores", async () => {
      const avaList = (await (
        await call('GET', '/api/me/chores', { as: ava })
      ).json()) as ChoreList;
      const benList = (await (
        await call('GET', '/api/me/chores', { as: ben })
      ).json()) as ChoreList;
      expect(avaList.chores).toHaveLength(1);
      expect(benList.chores).toHaveLength(1);
      expect(avaList.chores[0]?.id).not.toBe(benList.chores[0]?.id);
    });

    it("answers 404 for a sibling's occurrence, same as one that does not exist", async () => {
      const benList = (await (
        await call('GET', '/api/me/chores', { as: ben })
      ).json()) as ChoreList;
      const benChoreId = benList.chores[0]!.id;

      const siblingRes = await call('GET', `/api/me/chores/${benChoreId}`, { as: ava });
      const missingRes = await call('GET', '/api/me/chores/999999', { as: ava });
      expect(siblingRes.status).toBe(404);
      expect(missingRes.status).toBe(404);
      expect(await siblingRes.json()).toEqual(await missingRes.json());

      // And the owner can still read it.
      expect((await call('GET', `/api/me/chores/${benChoreId}`, { as: ben })).status).toBe(200);
    });

    it('keeps each kid counter independent', async () => {
      const avaList = (await (
        await call('GET', '/api/me/chores', { as: ava })
      ).json()) as ChoreList;
      await env.DB.prepare(
        `INSERT INTO chore_submissions (occurrence_id, kid_id, seq, client_id, submitted_at, status)
         VALUES (?, ?, 1, 'iso-1', 1, 'approved')`,
      )
        .bind(avaList.chores[0]!.id, ava.id)
        .run();
      const after = (await (await call('GET', '/api/me/chores', { as: ava })).json()) as ChoreList;
      const benAfter = (await (
        await call('GET', '/api/me/chores', { as: ben })
      ).json()) as ChoreList;
      expect(after.chores[0]?.used).toBe(1);
      expect(benAfter.chores[0]?.used).toBe(0);
    });
  });

  it('answers 404 for a non-numeric id', async () => {
    expect((await call('GET', '/api/me/chores/abc', { as: ava })).status).toBe(404);
  });

  it('includes pendingDates for days with pending submissions awaiting approval', async () => {
    await assign({
      templateId,
      kidIds: [ava.id],
      kind: 'recurring',
      cadence: { type: 'daily' },
      startsOn: '2020-01-01',
    });
    const pastDay = addDays(localDate(new Date()), -2);
    // Fetch past day to instantiate the occurrence
    await call('GET', `/api/me/chores?date=${pastDay}`, { as: ava });
    const occ = await env.DB.prepare(
      'SELECT id FROM chore_occurrences WHERE kid_id = ? AND due_on = ?',
    )
      .bind(ava.id, pastDay)
      .first<{ id: number }>();
    expect(occ).toBeTruthy();

    // Submit the chore
    await call('POST', `/api/me/chores/${occ!.id}/submit`, {
      as: ava,
      body: { clientId: 'client-pending-test-123' },
    });

    const res = await call('GET', '/api/me/chores', { as: ava });
    const data = (await res.json()) as { pendingDates: string[] };
    expect(data.pendingDates).toContain(pastDay);
  });

  it('marks every lookback day in the period for a pending weekly chore via /api/me/chores', async () => {
    await assign({
      templateId,
      kidIds: [ava.id],
      kind: 'recurring',
      cadence: { type: 'weekly' },
      startsOn: '2020-01-01',
    });
    const before = (await (await call('GET', '/api/me/chores', { as: ava })).json()) as {
      chores: { id: number; periodKey: string }[];
    };
    const weekly = before.chores[0]!;
    await call('POST', `/api/me/chores/${weekly.id}/submit`, {
      as: ava,
      body: { clientId: 'client-weekly-pending-1' },
    });

    const today = localDate(new Date());
    const expected: string[] = [];
    for (let i = LOOKBACK_DAYS; i >= 0; i--) {
      const d = addDays(today, -i);
      if (periodKeysForDay(d).includes(weekly.periodKey)) expected.push(d);
    }

    const res = await call('GET', '/api/me/chores', { as: ava });
    const data = (await res.json()) as { pendingDates: string[] };
    expect(data.pendingDates).toEqual(expected);
  });
});

describe('listPendingChoreDates', () => {
  // Wednesday, 2026-11-18 in America/New_York (week 2026-W47 is Mon Nov 16 – Sun Nov 22).
  const fixedNow = new Date('2026-11-18T17:00:00Z');

  beforeEach(async () => {
    await resetAuthTables();
    parent = await signedIn('parent', 'Pat');
    ava = await signedIn('kid', 'Ava');
    templateId = await makeTemplate('Vacuum stairs', 1);
  });

  it('marks each lookback day in the week for current and past weekly chores (not future due_on)', async () => {
    await assign({
      templateId,
      kidIds: [ava.id],
      kind: 'recurring',
      cadence: { type: 'weekly' },
      startsOn: '2026-01-01',
    });
    await refreshKidOccurrences(env.DB, ava.id, fixedNow);
    const currentWeek = await env.DB.prepare(
      'SELECT id, due_on FROM chore_occurrences WHERE kid_id = ? AND period_key = ?',
    )
      .bind(ava.id, '2026-W47')
      .first<{ id: number; due_on: string }>();
    expect(currentWeek?.due_on).toBe('2026-11-22');

    const submitted = await submitChore(env.DB, {
      kidId: ava.id,
      occurrenceId: currentWeek!.id,
      clientId: 'client-weekly-current',
      comment: null,
      now: fixedNow,
    });
    expect(submitted.ok).toBe(true);

    expect(await listPendingChoreDates(env.DB, ava.id, fixedNow)).toEqual([
      '2026-11-16',
      '2026-11-17',
      '2026-11-18',
    ]);

    // Also submit last week's occurrence (2026-W46: Mon Nov 9 – Sun Nov 15).
    await refreshKidOccurrences(env.DB, ava.id, fixedNow, '2026-11-12');
    const prevWeek = await env.DB.prepare(
      'SELECT id FROM chore_occurrences WHERE kid_id = ? AND period_key = ?',
    )
      .bind(ava.id, '2026-W46')
      .first<{ id: number }>();
    const prevSubmitted = await submitChore(env.DB, {
      kidId: ava.id,
      occurrenceId: prevWeek!.id,
      clientId: 'client-weekly-prev',
      comment: null,
      now: fixedNow,
    });
    expect(prevSubmitted.ok).toBe(true);

    expect(await listPendingChoreDates(env.DB, ava.id, fixedNow)).toEqual([
      '2026-11-09',
      '2026-11-10',
      '2026-11-11',
      '2026-11-12',
      '2026-11-13',
      '2026-11-14',
      '2026-11-15',
      '2026-11-16',
      '2026-11-17',
      '2026-11-18',
    ]);
  });

  it('marks each lookback day in the month for current and previous monthly chores', async () => {
    await assign({
      templateId,
      kidIds: [ava.id],
      kind: 'recurring',
      cadence: { type: 'monthly' },
      startsOn: '2026-01-01',
    });
    await refreshKidOccurrences(env.DB, ava.id, fixedNow);
    const currentMonth = await env.DB.prepare(
      'SELECT id, due_on FROM chore_occurrences WHERE kid_id = ? AND period_key = ?',
    )
      .bind(ava.id, '2026-11')
      .first<{ id: number; due_on: string }>();
    expect(currentMonth?.due_on).toBe('2026-11-30');

    const submitted = await submitChore(env.DB, {
      kidId: ava.id,
      occurrenceId: currentMonth!.id,
      clientId: 'client-monthly-current',
      comment: null,
      now: fixedNow,
    });
    expect(submitted.ok).toBe(true);

    const expectedNov: string[] = [];
    for (let day = 1; day <= 18; day++) {
      expectedNov.push(`2026-11-${String(day).padStart(2, '0')}`);
    }
    const novDates = await listPendingChoreDates(env.DB, ava.id, fixedNow);
    expect(novDates).toEqual(expectedNov);
    expect(novDates).not.toContain('2026-11-30');

    // A pending submission from October is clamped to the 30-day lookback window (2026-10-19..31).
    await refreshKidOccurrences(env.DB, ava.id, fixedNow, '2026-10-25');
    const prevMonth = await env.DB.prepare(
      'SELECT id FROM chore_occurrences WHERE kid_id = ? AND period_key = ?',
    )
      .bind(ava.id, '2026-10')
      .first<{ id: number }>();
    await env.DB.prepare(
      `INSERT INTO chore_submissions (occurrence_id, kid_id, seq, client_id, submitted_at, status)
       VALUES (?, ?, 1, 'client-monthly-oct', 1, 'pending')`,
    )
      .bind(prevMonth!.id, ava.id)
      .run();

    const expectedOctAndNov: string[] = [];
    for (let day = 19; day <= 31; day++) {
      expectedOctAndNov.push(`2026-10-${String(day).padStart(2, '0')}`);
    }
    expectedOctAndNov.push(...expectedNov);
    expect(await listPendingChoreDates(env.DB, ava.id, fixedNow)).toEqual(expectedOctAndNov);
  });

  it('marks only today for an ad-hoc pending chore even when due_on is in the future', async () => {
    await assign({
      templateId,
      kidIds: [ava.id],
      kind: 'adhoc',
      dueOn: '2099-11-25',
    });
    await refreshKidOccurrences(env.DB, ava.id, fixedNow);
    const adhoc = await env.DB.prepare(
      "SELECT id FROM chore_occurrences WHERE kid_id = ? AND period_key = 'adhoc'",
    )
      .bind(ava.id)
      .first<{ id: number }>();
    const submitted = await submitChore(env.DB, {
      kidId: ava.id,
      occurrenceId: adhoc!.id,
      clientId: 'client-adhoc-pending',
      comment: null,
      now: fixedNow,
    });
    expect(submitted.ok).toBe(true);

    expect(await listPendingChoreDates(env.DB, ava.id, fixedNow)).toEqual(['2026-11-18']);
  });
});
