// Tests for a kid's "I did it": POST /api/me/chores/:id/submit and the point_ledger table. Permanent.
//
// Why: this is the first route that writes money-adjacent data. The rules to protect are the cap
// being checked atomically with the insert (I5), a retried clientId applying once, a kid only
// ever submitting their own open chores (ADR 0003), and the ledger refusing nonsense rows (I6).
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { addDays, localDate } from '../../../src/worker/domain/recurrence';
import { call, resetAuthTables, signedIn, type Caller } from '../../helpers';

let parent: Caller;
let ava: Caller;
let ben: Caller;

// Creates a template and assigns it daily to the given kids, as the parent does in the app.
async function setup(maxPerPeriod: number, kids: Caller[]): Promise<void> {
  const t = await call('POST', '/api/admin/templates', {
    as: parent,
    body: { title: 'Take out trash', description: '', valueCents: 50, maxPerPeriod },
  });
  const templateId = ((await t.json()) as { id: number }).id;
  const a = await call('POST', '/api/admin/assignments', {
    as: parent,
    body: {
      templateId,
      kidIds: kids.map((k) => k.id),
      kind: 'recurring',
      cadence: { type: 'daily' },
    },
  });
  expect(a.status).toBe(201);
}

interface ListedChore {
  id: number;
  remaining: number;
  lastSubmission: { status: string; reviewComment: string | null } | null;
}

// The kid's chores for today, as the app shows them.
async function chores(who: Caller): Promise<ListedChore[]> {
  const res = await call('GET', '/api/me/chores', { as: who });
  return ((await res.json()) as { chores: ListedChore[] }).chores;
}

// The kid's only chore today. Fails the test clearly if the list is empty.
async function firstChore(who: Caller): Promise<ListedChore> {
  const [first] = await chores(who);
  if (!first) throw new Error('expected the kid to have a chore today');
  return first;
}

// Taps "I did it" with the given clientId.
function submit(who: Caller, id: number, clientId: string, body: Record<string, unknown> = {}) {
  return call('POST', `/api/me/chores/${id}/submit`, { as: who, body: { clientId, ...body } });
}

describe('POST /api/me/chores/:id/submit', () => {
  beforeEach(async () => {
    await resetAuthTables();
    parent = await signedIn('parent', 'Pat');
    ava = await signedIn('kid', 'Ava');
    ben = await signedIn('kid', 'Ben');
  });

  it('refuses an anonymous caller', async () => {
    const res = await call('POST', '/api/me/chores/1/submit', { body: { clientId: 'abcdefgh' } });
    expect(res.status).toBe(401);
  });

  it('records a pending submission and shows it as awaiting approval', async () => {
    await setup(1, [ava]);
    const chore = await firstChore(ava);
    expect(chore.lastSubmission).toBeNull();

    const res = await submit(ava, chore.id, 'client-1-aaaa', { comment: '  Done early  ' });
    expect(res.status).toBe(201);

    const row = await env.DB.prepare(
      'SELECT status, seq, kid_id, kid_comment FROM chore_submissions',
    ).first<{ status: string; seq: number; kid_id: number; kid_comment: string }>();
    expect(row).toEqual({ status: 'pending', seq: 1, kid_id: ava.id, kid_comment: 'Done early' });

    const after = await firstChore(ava);
    expect(after.lastSubmission).toEqual({
      status: 'pending',
      reviewComment: null,
      kidComment: 'Done early',
    });
    expect(after.remaining).toBe(0);
  });

  it('treats a retried clientId as the same tap (double tap, offline replay)', async () => {
    await setup(3, [ava]);
    const chore = await firstChore(ava);
    const first = await submit(ava, chore.id, 'client-same-1');
    const second = await submit(ava, chore.id, 'client-same-1');
    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(((await second.json()) as { replay: boolean }).replay).toBe(true);
    const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM chore_submissions').first<{
      n: number;
    }>();
    expect(count?.n).toBe(1);
  });

  it('applies two simultaneous taps with the same clientId once', async () => {
    await setup(3, [ava]);
    const chore = await firstChore(ava);
    const results = await Promise.all([
      submit(ava, chore.id, 'client-race-1'),
      submit(ava, chore.id, 'client-race-1'),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 201]);
    const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM chore_submissions').first<{
      n: number;
    }>();
    expect(count?.n).toBe(1);
  });

  it('never exceeds the cap, even with taps at the same moment (I5)', async () => {
    await setup(2, [ava]);
    const chore = await firstChore(ava);
    const results = await Promise.all(
      Array.from({ length: 5 }, (_, i) => submit(ava, chore.id, `client-cap-${i}-xx`)),
    );
    const statuses = results.map((r) => r.status);
    expect(statuses.filter((s) => s === 201)).toHaveLength(2);
    expect(statuses.filter((s) => s === 409)).toHaveLength(3);
    const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM chore_submissions').first<{
      n: number;
    }>();
    expect(count?.n).toBe(2);
  });

  it('answers cap_reached when every slot is used', async () => {
    await setup(1, [ava]);
    const chore = await firstChore(ava);
    expect((await submit(ava, chore.id, 'client-a-aaaa')).status).toBe(201);
    const res = await submit(ava, chore.id, 'client-b-bbbb');
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'cap_reached' });
  });

  it('frees the slot when a submission was rejected, and numbers the retry 2', async () => {
    await setup(1, [ava]);
    const chore = await firstChore(ava);
    await submit(ava, chore.id, 'client-a-aaaa');
    // Slice 2 adds the review route. Until then the test rejects the row directly.
    await env.DB.prepare(
      "UPDATE chore_submissions SET status = 'rejected', review_comment = 'Not finished'",
    ).run();
    const rejected = await firstChore(ava);
    expect(rejected.lastSubmission).toEqual({
      status: 'rejected',
      reviewComment: 'Not finished',
      kidComment: null,
    });
    expect(rejected.remaining).toBe(1);

    expect((await submit(ava, chore.id, 'client-b-bbbb')).status).toBe(201);
    const seqs = await env.DB.prepare('SELECT seq FROM chore_submissions ORDER BY seq').all<{
      seq: number;
    }>();
    expect(seqs.results.map((r) => r.seq)).toEqual([1, 2]);
  });

  it("looks like a made-up id when it is a sibling's chore (ADR 0003)", async () => {
    await setup(1, [ava, ben]);
    const avas = await firstChore(ava);
    const res = await submit(ben, avas.id, 'client-ben-xxx');
    expect(res.status).toBe(404);
    const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM chore_submissions').first<{
      n: number;
    }>();
    expect(count?.n).toBe(0);
  });

  it('does not count one kid\u2019s taps against the other kid', async () => {
    await setup(1, [ava, ben]);
    const avas = await firstChore(ava);
    const bens = await firstChore(ben);
    expect((await submit(ava, avas.id, 'client-ava-xxx')).status).toBe(201);
    expect((await submit(ben, bens.id, 'client-ben-xxx')).status).toBe(201);
  });

  it('returns 409 client_id_conflict when a clientId is reused for a different kid or chore', async () => {
    await setup(1, [ava, ben]);
    await setup(1, [ava]);
    const avas = await chores(ava);
    const bens = await firstChore(ben);
    const firstAva = avas[0];
    const secondAva = avas[1];
    if (!firstAva || !secondAva) throw new Error('expected two chores for Ava');

    await submit(ava, firstAva.id, 'client-shared-1');

    // Different kid reusing Ava's clientId must report client_id_conflict, not cap_reached.
    const otherKid = await submit(ben, bens.id, 'client-shared-1');
    expect(otherKid.status).toBe(409);
    expect(await otherKid.json()).toEqual({ error: 'client_id_conflict' });

    // Same kid reusing the clientId on a different chore must also report client_id_conflict.
    const otherChore = await submit(ava, secondAva.id, 'client-shared-1');
    expect(otherChore.status).toBe(409);
    expect(await otherChore.json()).toEqual({ error: 'client_id_conflict' });
  });

  it('refuses a chore whose period ended more than 7 days ago (ADR 0014)', async () => {
    await setup(1, [ava]);
    const chore = await firstChore(ava);
    await env.DB.prepare("UPDATE chore_occurrences SET status = 'expired', due_on = ?")
      .bind(addDays(localDate(new Date()), -8))
      .run();
    const res = await submit(ava, chore.id, 'client-exp-xxxx');
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'not_open' });
  });

  it('refuses a chore whose assignment was archived', async () => {
    await setup(1, [ava]);
    const chore = await firstChore(ava);
    await env.DB.prepare('UPDATE chore_assignments SET archived = 1').run();
    const res = await submit(ava, chore.id, 'client-arc-xxxx');
    expect(res.status).toBe(409);
  });

  it('answers 404 for a parent and for an unknown id', async () => {
    await setup(1, [ava]);
    const chore = await firstChore(ava);
    expect((await submit(parent, chore.id, 'client-par-xxxx')).status).toBe(404);
    expect((await submit(ava, 999999, 'client-unk-xxxx')).status).toBe(404);
  });

  it('rejects a missing or bad body', async () => {
    await setup(1, [ava]);
    const chore = await firstChore(ava);
    expect((await submit(ava, chore.id, '')).status).toBe(400);
    expect((await submit(ava, chore.id, 'short')).status).toBe(400);
    expect((await submit(ava, chore.id, 'client-bad-xxxx', { comment: 5 })).status).toBe(400);
    expect(
      (await submit(ava, chore.id, 'client-long-xxx', { comment: 'x'.repeat(501) })).status,
    ).toBe(400);
  });
});

describe('point_ledger table', () => {
  beforeEach(async () => {
    await resetAuthTables();
    parent = await signedIn('parent', 'Pat');
    ava = await signedIn('kid', 'Ava');
  });

  // Inserts one ledger row with sensible defaults, overridden per test.
  function insertRow(over: Partial<Record<string, string | number | null>> = {}) {
    const v = {
      kid_id: ava.id,
      delta_cents: 50,
      type: 'chore',
      ref_type: 'chore_submission',
      ref_id: 1,
      reason: null,
      actor_id: parent.id,
      created_at: 1,
      ...over,
    };
    return env.DB.prepare(
      `INSERT INTO point_ledger (kid_id, delta_cents, type, ref_type, ref_id, reason, actor_id, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
      .bind(
        v.kid_id,
        v.delta_cents,
        v.type,
        v.ref_type,
        v.ref_id,
        v.reason,
        v.actor_id,
        v.created_at,
      )
      .run();
  }

  it('accepts a normal chore row', async () => {
    await insertRow();
    const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM point_ledger').first<{
      n: number;
    }>();
    expect(row?.n).toBe(1);
  });

  it('refuses a second row for the same cause, so approval cannot pay twice (I4)', async () => {
    await insertRow();
    await expect(insertRow()).rejects.toThrow();
  });

  it('refuses a zero amount and an unknown type', async () => {
    await expect(insertRow({ delta_cents: 0 })).rejects.toThrow();
    await expect(insertRow({ type: 'bonus' })).rejects.toThrow();
  });

  it('requires a reason for an adjustment (ADR 0005)', async () => {
    await expect(insertRow({ type: 'adjustment', reason: null })).rejects.toThrow();
    await expect(insertRow({ type: 'adjustment', reason: '' })).rejects.toThrow();
    await insertRow({ type: 'adjustment', reason: 'Birthday', ref_type: 'adjustment' });
  });

  it('has the kid history index', async () => {
    const idx = await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'point_ledger_kid_created'",
    ).first();
    expect(idx).not.toBeNull();
  });
});
