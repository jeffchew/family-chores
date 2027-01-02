// Tests for lazy occurrence generation and expiry (refreshKidOccurrences). Permanent.
//
// Why: occurrences are created on read with no cron (spec 5.3), so the generator must be
// idempotent (running it twice never duplicates), must only touch the kid it was asked about, and
// must expire missed chores without losing anything a parent still has to review.
// Runs against the real D1 test database. The clock is injected, so every date is fixed.
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { createChoreAssignments } from '../../../src/worker/repositories/choreAssignments';
import {
  listKidChoresOnDay,
  refreshKidOccurrences,
} from '../../../src/worker/repositories/choreOccurrences';
import { createChoreTemplate } from '../../../src/worker/repositories/choreTemplates';
import { createUser } from '../../../src/worker/repositories/users';
import type { Cadence } from '../../../src/worker/domain/recurrence';
import { resetAuthTables } from '../../helpers';

// Wednesday 2026-11-25, noon in New York (17:00 UTC, winter time).
const WEDNESDAY = new Date('2026-11-25T17:00:00Z');
// Thursday 2026-11-26, noon in New York. One day later.
const THURSDAY = new Date('2026-11-26T17:00:00Z');
// The Monday after WEDNESDAY's week, noon in New York.
const NEXT_MONDAY = new Date('2026-11-30T17:00:00Z');

interface OccurrenceRow {
  assignment_id: number;
  kid_id: number;
  period_key: string;
  due_on: string | null;
  status: string;
}

// Everything in chore_occurrences, oldest first, so tests can assert on the whole table.
async function allOccurrences(): Promise<OccurrenceRow[]> {
  const { results } = await env.DB.prepare(
    'SELECT assignment_id, kid_id, period_key, due_on, status FROM chore_occurrences ORDER BY id',
  ).all<OccurrenceRow>();
  return results;
}

// A kid, straight into the database.
function makeKid(name: string): Promise<number> {
  return createUser(env.DB, {
    role: 'kid',
    displayName: name,
    email: `${name.toLowerCase()}@example.test`,
    now: 1,
  });
}

// One template, shared by the assignments a test creates.
function makeTemplate(): Promise<number> {
  return createChoreTemplate(env.DB, {
    title: 'Take out trash',
    description: '',
    valueCents: 50,
    maxPerPeriod: 1,
    icon: null,
    now: 1,
  });
}

// One assignment for one kid. Defaults to a daily chore that started early in November.
async function assign(
  templateId: number,
  kidId: number,
  overrides: {
    kind?: 'recurring' | 'adhoc';
    cadence?: Cadence | null;
    endsOn?: string | null;
    dueOn?: string | null;
  } = {},
): Promise<number> {
  const kind = overrides.kind ?? 'recurring';
  const [id] = await createChoreAssignments(env.DB, [
    {
      templateId,
      kidId,
      kind,
      cadence: kind === 'adhoc' ? null : (overrides.cadence ?? { type: 'daily' }),
      startsOn: '2026-11-01',
      endsOn: overrides.endsOn ?? null,
      dueOn: overrides.dueOn ?? null,
      now: 1,
    },
  ]);
  return id as number;
}

// A pending submission, which keeps an occurrence reviewable.
async function addPendingSubmission(occurrenceId: number, kidId: number): Promise<void> {
  await env.DB.prepare(
    `INSERT INTO chore_submissions (occurrence_id, kid_id, seq, client_id, submitted_at)
     VALUES (?, ?, 1, ?, 1)`,
  )
    .bind(occurrenceId, kidId, `client-${occurrenceId}`)
    .run();
}

describe('refreshKidOccurrences', () => {
  let kidId: number;
  let templateId: number;

  beforeEach(async () => {
    await resetAuthTables();
    kidId = await makeKid('Ava');
    templateId = await makeTemplate();
  });

  describe('creating occurrences', () => {
    it('creates today for a daily chore', async () => {
      const assignmentId = await assign(templateId, kidId);
      await refreshKidOccurrences(env.DB, kidId, WEDNESDAY);
      expect(await allOccurrences()).toEqual([
        {
          assignment_id: assignmentId,
          kid_id: kidId,
          period_key: '2026-11-25',
          due_on: '2026-11-25',
          status: 'open',
        },
      ]);
    });

    it('creates the weekly and monthly period for those cadences', async () => {
      await assign(templateId, kidId, { cadence: { type: 'weekly' } });
      await assign(templateId, kidId, { cadence: { type: 'monthly' } });
      await refreshKidOccurrences(env.DB, kidId, WEDNESDAY);
      // Sorted, because generation order follows the assignment list (newest first).
      const rows = (await allOccurrences()).map((r) => [r.period_key, r.due_on]).sort();
      expect(rows).toEqual([
        ['2026-11', '2026-11-30'],
        ['2026-W48', '2026-11-29'],
      ]);
    });

    it('creates nothing on a weekday the chore is not set for', async () => {
      // 1 = Monday. WEDNESDAY is a 3.
      await assign(templateId, kidId, { cadence: { type: 'weekdays', days: [1] } });
      await refreshKidOccurrences(env.DB, kidId, WEDNESDAY);
      expect(await allOccurrences()).toEqual([]);
    });

    it('creates one occurrence for an ad-hoc chore, with its due date', async () => {
      await assign(templateId, kidId, { kind: 'adhoc', dueOn: '2026-12-01' });
      await refreshKidOccurrences(env.DB, kidId, WEDNESDAY);
      const rows = await allOccurrences();
      expect(rows.map((r) => [r.period_key, r.due_on])).toEqual([['adhoc', '2026-12-01']]);
    });

    it('skips an archived assignment', async () => {
      const assignmentId = await assign(templateId, kidId);
      await env.DB.prepare('UPDATE chore_assignments SET archived = 1 WHERE id = ?')
        .bind(assignmentId)
        .run();
      await refreshKidOccurrences(env.DB, kidId, WEDNESDAY);
      expect(await allOccurrences()).toEqual([]);
    });

    it('skips an assignment that has already ended', async () => {
      await assign(templateId, kidId, { endsOn: '2026-11-20' });
      await refreshKidOccurrences(env.DB, kidId, WEDNESDAY);
      expect(await allOccurrences()).toEqual([]);
    });

    it('does nothing for a kid with no assignments', async () => {
      await refreshKidOccurrences(env.DB, kidId, WEDNESDAY);
      expect(await allOccurrences()).toEqual([]);
    });
  });

  describe('idempotency', () => {
    it('creates no duplicates when run again with the same clock', async () => {
      await assign(templateId, kidId);
      await assign(templateId, kidId, { cadence: { type: 'weekly' } });
      await assign(templateId, kidId, { kind: 'adhoc' });
      await refreshKidOccurrences(env.DB, kidId, WEDNESDAY);
      const first = await allOccurrences();
      await refreshKidOccurrences(env.DB, kidId, WEDNESDAY);
      await refreshKidOccurrences(env.DB, kidId, WEDNESDAY);
      expect(await allOccurrences()).toEqual(first);
      expect(first).toHaveLength(3);
    });

    it('survives two refreshes at the same time', async () => {
      await assign(templateId, kidId);
      await Promise.all([
        refreshKidOccurrences(env.DB, kidId, WEDNESDAY),
        refreshKidOccurrences(env.DB, kidId, WEDNESDAY),
      ]);
      expect(await allOccurrences()).toHaveLength(1);
    });

    it('adds only the new period on a later day, and keeps the old row', async () => {
      await assign(templateId, kidId);
      await refreshKidOccurrences(env.DB, kidId, WEDNESDAY);
      await refreshKidOccurrences(env.DB, kidId, THURSDAY);
      const rows = await allOccurrences();
      expect(rows.map((r) => [r.period_key, r.status])).toEqual([
        ['2026-11-25', 'expired'],
        ['2026-11-26', 'open'],
      ]);
    });

    it('does not bring back an ad-hoc chore that is already done', async () => {
      await assign(templateId, kidId, { kind: 'adhoc' });
      await refreshKidOccurrences(env.DB, kidId, WEDNESDAY);
      await env.DB.prepare("UPDATE chore_occurrences SET status = 'done'").run();
      await refreshKidOccurrences(env.DB, kidId, THURSDAY);
      const rows = await allOccurrences();
      expect(rows).toHaveLength(1);
      expect(rows[0]?.status).toBe('done');
    });
  });

  describe('expiry', () => {
    it('keeps an occurrence open until its last day has passed', async () => {
      await assign(templateId, kidId, { cadence: { type: 'weekly' } });
      // Wednesday creates the week. Sunday 2026-11-29 is still inside it.
      await refreshKidOccurrences(env.DB, kidId, WEDNESDAY);
      await refreshKidOccurrences(env.DB, kidId, new Date('2026-11-29T23:00:00-05:00'));
      expect((await allOccurrences())[0]?.status).toBe('open');
    });

    it('expires a weekly occurrence once the new week starts', async () => {
      await assign(templateId, kidId, { cadence: { type: 'weekly' } });
      await refreshKidOccurrences(env.DB, kidId, WEDNESDAY);
      await refreshKidOccurrences(env.DB, kidId, NEXT_MONDAY);
      const rows = await allOccurrences();
      expect(rows.map((r) => [r.period_key, r.status])).toEqual([
        ['2026-W48', 'expired'],
        ['2026-W49', 'open'],
      ]);
    });

    it('expires at local midnight, not UTC midnight', async () => {
      await assign(templateId, kidId);
      await refreshKidOccurrences(env.DB, kidId, WEDNESDAY);
      // 2026-11-26 03:00 UTC is still 22:00 on Wednesday in New York, so nothing has lapsed.
      await refreshKidOccurrences(env.DB, kidId, new Date('2026-11-26T03:00:00Z'));
      expect((await allOccurrences())[0]?.status).toBe('open');
      // 2026-11-26 06:00 UTC is 01:00 on Thursday in New York, so Wednesday has lapsed.
      await refreshKidOccurrences(env.DB, kidId, new Date('2026-11-26T06:00:00Z'));
      expect((await allOccurrences())[0]?.status).toBe('expired');
    });

    it('never expires an ad-hoc chore, even past its due date', async () => {
      await assign(templateId, kidId, { kind: 'adhoc', dueOn: '2026-11-01' });
      await refreshKidOccurrences(env.DB, kidId, WEDNESDAY);
      expect((await allOccurrences())[0]?.status).toBe('open');
    });

    it('leaves an occurrence with a pending submission open so it can be reviewed', async () => {
      await assign(templateId, kidId);
      await refreshKidOccurrences(env.DB, kidId, WEDNESDAY);
      const occurrence = (await env.DB.prepare('SELECT id FROM chore_occurrences').first<{
        id: number;
      }>())!;
      await addPendingSubmission(occurrence.id, kidId);
      await refreshKidOccurrences(env.DB, kidId, THURSDAY);
      const rows = await allOccurrences();
      expect(rows.map((r) => [r.period_key, r.status])).toEqual([
        ['2026-11-25', 'open'],
        ['2026-11-26', 'open'],
      ]);
    });

    it('expires it once the pending submission has been decided', async () => {
      await assign(templateId, kidId);
      await refreshKidOccurrences(env.DB, kidId, WEDNESDAY);
      const occurrence = (await env.DB.prepare('SELECT id FROM chore_occurrences').first<{
        id: number;
      }>())!;
      await addPendingSubmission(occurrence.id, kidId);
      await env.DB.prepare("UPDATE chore_submissions SET status = 'rejected'").run();
      await refreshKidOccurrences(env.DB, kidId, THURSDAY);
      expect((await allOccurrences())[0]?.status).toBe('expired');
    });

    it('does not touch occurrences that are already done', async () => {
      await assign(templateId, kidId);
      await refreshKidOccurrences(env.DB, kidId, WEDNESDAY);
      await env.DB.prepare("UPDATE chore_occurrences SET status = 'done'").run();
      await refreshKidOccurrences(env.DB, kidId, THURSDAY);
      expect((await allOccurrences())[0]?.status).toBe('done');
    });

    it('still expires an old open row after its assignment was archived', async () => {
      const assignmentId = await assign(templateId, kidId);
      await refreshKidOccurrences(env.DB, kidId, WEDNESDAY);
      await env.DB.prepare('UPDATE chore_assignments SET archived = 1 WHERE id = ?')
        .bind(assignmentId)
        .run();
      await refreshKidOccurrences(env.DB, kidId, THURSDAY);
      expect(await allOccurrences()).toMatchObject([{ status: 'expired' }]);
    });
  });

  describe('looking back (ADR 0012)', () => {
    it('creates a past daily chore as expired, since nobody can do it any more', async () => {
      await assign(templateId, kidId);
      await refreshKidOccurrences(env.DB, kidId, WEDNESDAY, '2026-11-20');
      expect(await allOccurrences()).toMatchObject([
        { period_key: '2026-11-20', due_on: '2026-11-20', status: 'expired' },
      ]);
    });

    it('creates the current week as open when looking at an earlier day of it', async () => {
      await assign(templateId, kidId, { cadence: { type: 'weekly' } });
      await refreshKidOccurrences(env.DB, kidId, WEDNESDAY, '2026-11-23');
      expect(await allOccurrences()).toMatchObject([{ period_key: '2026-W48', status: 'open' }]);
    });

    it('creates a past week as expired', async () => {
      await assign(templateId, kidId, { cadence: { type: 'weekly' } });
      await refreshKidOccurrences(env.DB, kidId, WEDNESDAY, '2026-11-18');
      expect(await allOccurrences()).toMatchObject([{ period_key: '2026-W47', status: 'expired' }]);
    });

    it('does not create a day before the chore started', async () => {
      await assign(templateId, kidId);
      await refreshKidOccurrences(env.DB, kidId, WEDNESDAY, '2026-10-31');
      expect(await allOccurrences()).toEqual([]);
    });

    it('does not create ad-hoc chores on a past day', async () => {
      await assign(templateId, kidId, { kind: 'adhoc' });
      await refreshKidOccurrences(env.DB, kidId, WEDNESDAY, '2026-11-20');
      expect(await allOccurrences()).toEqual([]);
    });

    it('is idempotent, and does not disturb today or other days', async () => {
      await assign(templateId, kidId);
      await refreshKidOccurrences(env.DB, kidId, WEDNESDAY);
      await refreshKidOccurrences(env.DB, kidId, WEDNESDAY, '2026-11-20');
      await refreshKidOccurrences(env.DB, kidId, WEDNESDAY, '2026-11-20');
      const rows = await allOccurrences();
      expect(rows.map((r) => [r.period_key, r.status])).toEqual([
        ['2026-11-25', 'open'],
        ['2026-11-20', 'expired'],
      ]);
    });

    it('lists what was on a past day, including missed and done chores', async () => {
      await assign(templateId, kidId);
      await assign(templateId, kidId, { cadence: { type: 'weekly' } });
      await refreshKidOccurrences(env.DB, kidId, WEDNESDAY, '2026-11-20');
      await env.DB.prepare(
        "UPDATE chore_occurrences SET status = 'done' WHERE period_key LIKE '%W%'",
      ).run();
      const list = await listKidChoresOnDay(env.DB, kidId, '2026-11-20');
      expect(list.map((c) => [c.periodKey, c.status]).sort()).toEqual([
        ['2026-11-20', 'expired'],
        ['2026-W47', 'done'],
      ]);
    });

    it('does not list another day, another kid or an archived assignment', async () => {
      const otherKidId = await makeKid('Ben');
      const assignmentId = await assign(templateId, kidId);
      await assign(templateId, otherKidId);
      await refreshKidOccurrences(env.DB, kidId, WEDNESDAY, '2026-11-20');
      await refreshKidOccurrences(env.DB, kidId, WEDNESDAY, '2026-11-19');
      await refreshKidOccurrences(env.DB, otherKidId, WEDNESDAY, '2026-11-20');
      expect(await listKidChoresOnDay(env.DB, kidId, '2026-11-20')).toHaveLength(1);
      await env.DB.prepare('UPDATE chore_assignments SET archived = 1 WHERE id = ?')
        .bind(assignmentId)
        .run();
      expect(await listKidChoresOnDay(env.DB, kidId, '2026-11-20')).toEqual([]);
    });
  });

  describe('kid isolation', () => {
    it('only creates and expires rows for the kid it was asked about', async () => {
      const otherKidId = await makeKid('Ben');
      await assign(templateId, kidId);
      await assign(templateId, otherKidId);
      // Both kids get today's row, then only Ava is refreshed a day later.
      await refreshKidOccurrences(env.DB, kidId, WEDNESDAY);
      await refreshKidOccurrences(env.DB, otherKidId, WEDNESDAY);
      await refreshKidOccurrences(env.DB, kidId, THURSDAY);
      const rows = await allOccurrences();
      expect(rows.map((r) => [r.kid_id, r.period_key, r.status])).toEqual([
        [kidId, '2026-11-25', 'expired'],
        [otherKidId, '2026-11-25', 'open'],
        [kidId, '2026-11-26', 'open'],
      ]);
    });
  });
});
