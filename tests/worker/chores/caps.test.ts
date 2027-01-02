// Tests for the chore cap rules (getCapStatus). Permanent.
//
// Why: the cap decides how often a kid can be paid for one chore, so it must be exactly right
// before Phase 4 writes submissions. Rules under test (spec 5.4): pending and approved use a slot,
// rejected frees it, each kid has an independent counter, and ad-hoc chores cap total completions.
// Runs against the real D1 test database.
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { createChoreAssignments } from '../../../src/worker/repositories/choreAssignments';
import { refreshKidOccurrences } from '../../../src/worker/repositories/choreOccurrences';
import { getCapStatus } from '../../../src/worker/repositories/choreSubmissions';
import { createChoreTemplate } from '../../../src/worker/repositories/choreTemplates';
import { createUser } from '../../../src/worker/repositories/users';
import { resetAuthTables } from '../../helpers';

// Wednesday 2026-11-25, noon in New York.
const NOW = new Date('2026-11-25T17:00:00Z');

// A kid, straight into the database.
function makeKid(name: string): Promise<number> {
  return createUser(env.DB, {
    role: 'kid',
    displayName: name,
    email: `${name.toLowerCase()}@example.test`,
    now: 1,
  });
}

/**
 * Creates a template with the given cap, assigns it to the kid and generates today's
 * occurrence. Returns the occurrence id.
 */
async function occurrenceFor(
  kidId: number,
  maxPerPeriod: number,
  kind: 'recurring' | 'adhoc' = 'recurring',
): Promise<number> {
  const templateId = await createChoreTemplate(env.DB, {
    title: 'Take out trash',
    description: '',
    valueCents: 50,
    maxPerPeriod,
    icon: null,
    now: 1,
  });
  await createChoreAssignments(env.DB, [
    {
      templateId,
      kidId,
      kind,
      cadence: kind === 'adhoc' ? null : { type: 'daily' },
      startsOn: '2026-11-01',
      endsOn: null,
      dueOn: null,
      now: 1,
    },
  ]);
  await refreshKidOccurrences(env.DB, kidId, NOW);
  const row = await env.DB.prepare(
    'SELECT id FROM chore_occurrences WHERE kid_id = ? ORDER BY id DESC LIMIT 1',
  )
    .bind(kidId)
    .first<{ id: number }>();
  return row!.id;
}

// Adds a submission with the given status. seq and client id are made unique per call.
let counter = 0;
async function submit(
  occurrenceId: number,
  kidId: number,
  status: 'pending' | 'approved' | 'rejected',
): Promise<void> {
  counter += 1;
  const seq = await env.DB.prepare(
    'SELECT COALESCE(MAX(seq), 0) + 1 AS next FROM chore_submissions WHERE occurrence_id = ?',
  )
    .bind(occurrenceId)
    .first<{ next: number }>();
  await env.DB.prepare(
    `INSERT INTO chore_submissions (occurrence_id, kid_id, seq, client_id, submitted_at, status)
     VALUES (?, ?, ?, ?, 1, ?)`,
  )
    .bind(occurrenceId, kidId, seq!.next, `cap-test-${counter}`, status)
    .run();
}

describe('getCapStatus', () => {
  let kidId: number;

  beforeEach(async () => {
    await resetAuthTables();
    kidId = await makeKid('Ava');
  });

  it('reports every slot free when nothing has been submitted', async () => {
    const occurrenceId = await occurrenceFor(kidId, 3);
    expect(await getCapStatus(env.DB, kidId, occurrenceId)).toEqual({
      max: 3,
      used: 0,
      remaining: 3,
    });
  });

  it('counts a pending submission as a used slot', async () => {
    const occurrenceId = await occurrenceFor(kidId, 3);
    await submit(occurrenceId, kidId, 'pending');
    expect(await getCapStatus(env.DB, kidId, occurrenceId)).toEqual({
      max: 3,
      used: 1,
      remaining: 2,
    });
  });

  it('counts an approved submission as a used slot', async () => {
    const occurrenceId = await occurrenceFor(kidId, 3);
    await submit(occurrenceId, kidId, 'approved');
    expect((await getCapStatus(env.DB, kidId, occurrenceId))?.used).toBe(1);
  });

  it('does not count a rejected submission, so its slot is free again', async () => {
    const occurrenceId = await occurrenceFor(kidId, 1);
    await submit(occurrenceId, kidId, 'rejected');
    expect(await getCapStatus(env.DB, kidId, occurrenceId)).toEqual({
      max: 1,
      used: 0,
      remaining: 1,
    });
  });

  it('frees the slot when a pending submission is later rejected', async () => {
    const occurrenceId = await occurrenceFor(kidId, 1);
    await submit(occurrenceId, kidId, 'pending');
    expect((await getCapStatus(env.DB, kidId, occurrenceId))?.remaining).toBe(0);
    await env.DB.prepare("UPDATE chore_submissions SET status = 'rejected'").run();
    expect((await getCapStatus(env.DB, kidId, occurrenceId))?.remaining).toBe(1);
  });

  it('keeps the rejected attempt in the history after the slot is reused', async () => {
    const occurrenceId = await occurrenceFor(kidId, 1);
    await submit(occurrenceId, kidId, 'rejected');
    await submit(occurrenceId, kidId, 'pending');
    const rows = await env.DB.prepare(
      'SELECT seq, status FROM chore_submissions WHERE occurrence_id = ? ORDER BY seq',
    )
      .bind(occurrenceId)
      .all();
    expect(rows.results).toEqual([
      { seq: 1, status: 'rejected' },
      { seq: 2, status: 'pending' },
    ]);
    expect((await getCapStatus(env.DB, kidId, occurrenceId))?.remaining).toBe(0);
  });

  it('mixes pending, approved and rejected correctly against a cap of 5', async () => {
    const occurrenceId = await occurrenceFor(kidId, 5);
    for (const status of ['approved', 'approved', 'pending', 'rejected', 'rejected'] as const) {
      await submit(occurrenceId, kidId, status);
    }
    expect(await getCapStatus(env.DB, kidId, occurrenceId)).toEqual({
      max: 5,
      used: 3,
      remaining: 2,
    });
  });

  it('reports no slots left once the cap is reached', async () => {
    const occurrenceId = await occurrenceFor(kidId, 2);
    await submit(occurrenceId, kidId, 'approved');
    await submit(occurrenceId, kidId, 'pending');
    expect(await getCapStatus(env.DB, kidId, occurrenceId)).toEqual({
      max: 2,
      used: 2,
      remaining: 0,
    });
  });

  it('never reports a negative remainder, even if rows exceed the cap', async () => {
    const occurrenceId = await occurrenceFor(kidId, 1);
    await submit(occurrenceId, kidId, 'approved');
    await submit(occurrenceId, kidId, 'approved');
    expect(await getCapStatus(env.DB, kidId, occurrenceId)).toEqual({
      max: 1,
      used: 2,
      remaining: 0,
    });
  });

  it('caps the total completions of an ad-hoc chore', async () => {
    const occurrenceId = await occurrenceFor(kidId, 1, 'adhoc');
    await submit(occurrenceId, kidId, 'approved');
    expect((await getCapStatus(env.DB, kidId, occurrenceId))?.remaining).toBe(0);
  });

  it('resets on a new period, because each period is its own occurrence', async () => {
    const today = await occurrenceFor(kidId, 1);
    await submit(today, kidId, 'approved');
    await refreshKidOccurrences(env.DB, kidId, new Date('2026-11-26T17:00:00Z'));
    const tomorrow = (await env.DB.prepare(
      'SELECT id FROM chore_occurrences WHERE kid_id = ? ORDER BY id DESC LIMIT 1',
    )
      .bind(kidId)
      .first<{ id: number }>())!.id;
    expect(tomorrow).not.toBe(today);
    expect((await getCapStatus(env.DB, kidId, tomorrow))?.remaining).toBe(1);
    expect((await getCapStatus(env.DB, kidId, today))?.remaining).toBe(0);
  });

  describe('kid isolation', () => {
    it("keeps each kid's counter independent for the same template", async () => {
      const otherKidId = await makeKid('Ben');
      const templateId = await createChoreTemplate(env.DB, {
        title: 'Dishes',
        description: '',
        valueCents: 100,
        maxPerPeriod: 1,
        icon: null,
        now: 1,
      });
      await createChoreAssignments(
        env.DB,
        [kidId, otherKidId].map((id) => ({
          templateId,
          kidId: id,
          kind: 'recurring' as const,
          cadence: { type: 'daily' as const },
          startsOn: '2026-11-01',
          endsOn: null,
          dueOn: null,
          now: 1,
        })),
      );
      await refreshKidOccurrences(env.DB, kidId, NOW);
      await refreshKidOccurrences(env.DB, otherKidId, NOW);
      const ids = async (id: number) =>
        (await env.DB.prepare('SELECT id FROM chore_occurrences WHERE kid_id = ?')
          .bind(id)
          .first<{ id: number }>())!.id;
      const avaOccurrence = await ids(kidId);
      const benOccurrence = await ids(otherKidId);

      await submit(avaOccurrence, kidId, 'approved');

      expect((await getCapStatus(env.DB, kidId, avaOccurrence))?.remaining).toBe(0);
      expect((await getCapStatus(env.DB, otherKidId, benOccurrence))?.remaining).toBe(1);
    });

    it("returns null for a sibling's occurrence, as if it did not exist", async () => {
      const otherKidId = await makeKid('Ben');
      const benOccurrence = await occurrenceFor(otherKidId, 1);
      expect(await getCapStatus(env.DB, kidId, benOccurrence)).toBeNull();
    });
  });

  it('returns null for an occurrence that does not exist', async () => {
    expect(await getCapStatus(env.DB, kidId, 999_999)).toBeNull();
  });
});
