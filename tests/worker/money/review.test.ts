// Tests for the parent's review: /api/admin/submissions and the money it moves. Permanent.
//
// Why: approval is the first code that changes a balance. The rules to protect are that it pays
// exactly once (I4), that the cached balance always equals the ledger (I1), that the amount is
// frozen at approval time, that a rejection frees the cap slot, and that only a parent can do it.
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { call, resetAuthTables, signedIn, type Caller } from '../../helpers';

let parent: Caller;
let ava: Caller;
let ben: Caller;
// The template made by setup(), so a test can edit its value later.
let templateId = 0;

// Creates a daily chore worth `valueCents` for the given kids, as the parent does in the app.
async function setup(maxPerPeriod: number, kids: Caller[], valueCents = 50): Promise<void> {
  const t = await call('POST', '/api/admin/templates', {
    as: parent,
    body: { title: 'Take out trash', description: '', valueCents, maxPerPeriod },
  });
  templateId = ((await t.json()) as { id: number }).id;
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
  status: string;
  remaining: number;
  lastSubmission: { status: string; reviewComment: string | null } | null;
}

// The kid's chores for today, as the app shows them.
async function chores(who: Caller): Promise<ListedChore[]> {
  const res = await call('GET', '/api/me/chores', { as: who });
  return ((await res.json()) as { chores: ListedChore[] }).chores;
}

// The kid's first chore today. Fails the test clearly if the list is empty.
async function firstChore(who: Caller): Promise<ListedChore> {
  const [first] = await chores(who);
  if (!first) throw new Error('expected the kid to have a chore today');
  return first;
}

// The kid taps "I did it" and the new submission's id comes back.
async function submitFor(who: Caller, occurrenceId: number, clientId: string): Promise<number> {
  const res = await call('POST', `/api/me/chores/${occurrenceId}/submit`, {
    as: who,
    body: { clientId },
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: number }).id;
}

// The kid does their first chore today and the new submission's id comes back.
async function kidSubmits(who: Caller, clientId: string): Promise<number> {
  return submitFor(who, (await firstChore(who)).id, clientId);
}

function approve(id: number, body: Record<string, unknown> = {}, as: Caller = parent) {
  return call('POST', `/api/admin/submissions/${id}/approve`, { as, body });
}

function reject(id: number, body: Record<string, unknown> = {}, as: Caller = parent) {
  return call('POST', `/api/admin/submissions/${id}/reject`, { as, body });
}

// A kid's cached balance and the sum of their ledger rows. Invariant I1 says they are equal.
async function money(who: Caller): Promise<{ balance: number; ledger: number; rows: number }> {
  const user = await env.DB.prepare('SELECT balance_cents AS b FROM users WHERE id = ?')
    .bind(who.id)
    .first<{ b: number }>();
  const ledger = await env.DB.prepare(
    'SELECT COALESCE(SUM(delta_cents), 0) AS s, COUNT(*) AS n FROM point_ledger WHERE kid_id = ?',
  )
    .bind(who.id)
    .first<{ s: number; n: number }>();
  return { balance: user?.b ?? -1, ledger: ledger?.s ?? -1, rows: ledger?.n ?? -1 };
}

describe('review queue and decisions', () => {
  beforeEach(async () => {
    await resetAuthTables();
    parent = await signedIn('parent', 'Pat');
    ava = await signedIn('kid', 'Ava');
    ben = await signedIn('kid', 'Ben');
  });

  it('refuses kids and anonymous callers', async () => {
    expect((await call('GET', '/api/admin/submissions')).status).toBe(401);
    expect((await call('GET', '/api/admin/submissions', { as: ava })).status).toBe(403);
    expect((await approve(1, {}, ava)).status).toBe(403);
    expect((await reject(1, {}, ava)).status).toBe(403);
  });

  it('lists pending submissions oldest first with kid, chore, value and comment', async () => {
    await setup(1, [ava, ben]);
    const benId = await kidSubmits(ben, 'client-ben-01');
    const avaOcc = await firstChore(ava);
    const avaRes = await call('POST', `/api/me/chores/${avaOcc.id}/submit`, {
      as: ava,
      body: { clientId: 'client-ava-01', comment: 'Done!' },
    });
    const avaId = ((await avaRes.json()) as { id: number }).id;
    // Make Ben's the older one, whatever the clock said when the two requests ran.
    await env.DB.prepare('UPDATE chore_submissions SET submitted_at = 1000 WHERE id = ?')
      .bind(benId)
      .run();
    await env.DB.prepare('UPDATE chore_submissions SET submitted_at = 2000 WHERE id = ?')
      .bind(avaId)
      .run();

    const res = await call('GET', '/api/admin/submissions', { as: parent });
    expect(res.status).toBe(200);
    const { submissions } = (await res.json()) as {
      submissions: Array<{
        id: number;
        kidName: string;
        choreTitle: string;
        valueCents: number;
        kidComment: string | null;
      }>;
    };
    expect(submissions.map((s) => s.id)).toEqual([benId, avaId]);
    expect(submissions[1]).toMatchObject({
      kidName: 'Ava',
      choreTitle: 'Take out trash',
      valueCents: 50,
      kidComment: 'Done!',
    });
  });

  it('approves: pays the kid once, records the parent and the amount, keeps I1', async () => {
    await setup(1, [ava]);
    const id = await kidSubmits(ava, 'client-ava-01');
    const res = await approve(id, { comment: ' Great ' });
    expect(res.status).toBe(200);
    expect(((await res.json()) as { centsAwarded: number }).centsAwarded).toBe(50);

    const sub = await env.DB.prepare(
      'SELECT status, reviewed_by, review_comment, cents_awarded FROM chore_submissions WHERE id = ?',
    )
      .bind(id)
      .first();
    expect(sub).toEqual({
      status: 'approved',
      reviewed_by: parent.id,
      review_comment: 'Great',
      cents_awarded: 50,
    });
    expect(await money(ava)).toEqual({ balance: 50, ledger: 50, rows: 1 });
    const row = await env.DB.prepare(
      'SELECT type, ref_type, ref_id, actor_id FROM point_ledger WHERE kid_id = ?',
    )
      .bind(ava.id)
      .first();
    expect(row).toEqual({
      type: 'chore',
      ref_type: 'chore_submission',
      ref_id: id,
      actor_id: parent.id,
    });
    // It leaves the queue.
    const queue = await call('GET', '/api/admin/submissions', { as: parent });
    expect(((await queue.json()) as { submissions: unknown[] }).submissions).toEqual([]);
  });

  it('never pays twice: a second approve is a 409 and moves nothing', async () => {
    await setup(1, [ava]);
    const id = await kidSubmits(ava, 'client-ava-01');
    expect((await approve(id)).status).toBe(200);
    const again = await approve(id);
    expect(again.status).toBe(409);
    expect(((await again.json()) as { error: string }).error).toBe('not_pending');
    expect(await money(ava)).toEqual({ balance: 50, ledger: 50, rows: 1 });
  });

  it('pays once when two approves arrive at the same moment', async () => {
    await setup(1, [ava]);
    const id = await kidSubmits(ava, 'client-ava-01');
    const results = await Promise.all([approve(id), approve(id)]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await money(ava)).toEqual({ balance: 50, ledger: 50, rows: 1 });
  });

  it('does not let a rejected submission be approved, or an approved one be rejected', async () => {
    await setup(2, [ava]);
    const first = await kidSubmits(ava, 'client-ava-01');
    expect((await reject(first)).status).toBe(200);
    expect((await approve(first)).status).toBe(409);

    const second = await kidSubmits(ava, 'client-ava-02');
    expect((await approve(second)).status).toBe(200);
    expect((await reject(second)).status).toBe(409);
    expect(await money(ava)).toEqual({ balance: 50, ledger: 50, rows: 1 });
  });

  it('rejects with a note, pays nothing, frees the slot and lets the kid try again', async () => {
    await setup(1, [ava]);
    const id = await kidSubmits(ava, 'client-ava-01');
    const res = await reject(id, { comment: 'Bin is still full' });
    expect(res.status).toBe(200);

    const sub = await env.DB.prepare(
      'SELECT status, reviewed_by, review_comment, cents_awarded FROM chore_submissions WHERE id = ?',
    )
      .bind(id)
      .first();
    expect(sub).toEqual({
      status: 'rejected',
      reviewed_by: parent.id,
      review_comment: 'Bin is still full',
      cents_awarded: null,
    });
    expect(await money(ava)).toEqual({ balance: 0, ledger: 0, rows: 0 });

    const chore = await firstChore(ava);
    expect(chore.lastSubmission).toEqual({
      status: 'rejected',
      reviewComment: 'Bin is still full',
      kidComment: null,
    });
    expect(chore.remaining).toBe(1);
    // The retry takes the next seq and can then be approved.
    const retry = await submitFor(ava, chore.id, 'client-ava-02');
    const seq = await env.DB.prepare('SELECT seq FROM chore_submissions WHERE id = ?')
      .bind(retry)
      .first<{ seq: number }>();
    expect(seq?.seq).toBe(2);
    expect((await approve(retry)).status).toBe(200);
    expect(await money(ava)).toEqual({ balance: 50, ledger: 50, rows: 1 });
  });

  it('freezes the amount: a later change to the chore value does not alter it', async () => {
    await setup(1, [ava]);
    const id = await kidSubmits(ava, 'client-ava-01');
    expect((await approve(id)).status).toBe(200);
    await env.DB.prepare('UPDATE chore_templates SET value_cents = 900 WHERE id = ?')
      .bind(templateId)
      .run();
    const sub = await env.DB.prepare('SELECT cents_awarded FROM chore_submissions WHERE id = ?')
      .bind(id)
      .first<{ cents_awarded: number }>();
    expect(sub?.cents_awarded).toBe(50);
    expect(await money(ava)).toEqual({ balance: 50, ledger: 50, rows: 1 });
  });

  it('approves a $0 chore without writing a ledger row', async () => {
    await setup(1, [ava], 0);
    const id = await kidSubmits(ava, 'client-ava-01');
    const res = await approve(id);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { centsAwarded: number }).centsAwarded).toBe(0);
    expect(await money(ava)).toEqual({ balance: 0, ledger: 0, rows: 0 });
    const sub = await env.DB.prepare('SELECT status FROM chore_submissions WHERE id = ?')
      .bind(id)
      .first<{ status: string }>();
    expect(sub?.status).toBe('approved');
  });

  it('adds up several approvals and several kids separately', async () => {
    await setup(3, [ava, ben]);
    const avaOcc = await firstChore(ava);
    const a1 = await submitFor(ava, avaOcc.id, 'client-ava-01');
    const a2 = await submitFor(ava, avaOcc.id, 'client-ava-02');
    const b1 = await kidSubmits(ben, 'client-ben-01');
    await Promise.all([approve(a1), approve(a2), approve(b1)]);
    expect(await money(ava)).toEqual({ balance: 100, ledger: 100, rows: 2 });
    expect(await money(ben)).toEqual({ balance: 50, ledger: 50, rows: 1 });
  });

  it('keeps showing an approved chore as Approved, and marks it done at the cap', async () => {
    await setup(1, [ava]);
    const id = await kidSubmits(ava, 'client-ava-01');
    await approve(id);
    const chore = await firstChore(ava);
    expect(chore.status).toBe('done');
    expect(chore.lastSubmission?.status).toBe('approved');
    expect(chore.remaining).toBe(0);
  });

  it('keeps the chore open below the cap so the kid can do it again', async () => {
    await setup(3, [ava]);
    const id = await kidSubmits(ava, 'client-ava-01');
    await approve(id);
    const chore = await firstChore(ava);
    expect(chore.status).toBe('open');
    expect(chore.remaining).toBe(2);
  });

  it('still approves after the day ended, and shows it as done, not missed', async () => {
    await setup(3, [ava]);
    const occ = await firstChore(ava);
    const id = await submitFor(ava, occ.id, 'client-ava-01');
    // The day passed while the submission waited for a parent.
    await env.DB.prepare("UPDATE chore_occurrences SET due_on = '2020-01-01' WHERE id = ?")
      .bind(occ.id)
      .run();
    await chores(ava);
    const still = await env.DB.prepare('SELECT status FROM chore_occurrences WHERE id = ?')
      .bind(occ.id)
      .first<{ status: string }>();
    expect(still?.status).toBe('open');

    expect((await approve(id)).status).toBe(200);
    expect(await money(ava)).toEqual({ balance: 50, ledger: 50, rows: 1 });
    // The next refresh settles it as done (it was paid), never as expired.
    await chores(ava);
    const settled = await env.DB.prepare('SELECT status FROM chore_occurrences WHERE id = ?')
      .bind(occ.id)
      .first<{ status: string }>();
    expect(settled?.status).toBe('done');
  });

  it('answers 404 for an unknown submission and 400 for bad input', async () => {
    expect((await approve(999999)).status).toBe(404);
    expect((await reject(999999)).status).toBe(404);
    expect((await call('POST', '/api/admin/submissions/abc/approve', { as: parent })).status).toBe(
      400,
    );
    await setup(1, [ava]);
    const id = await kidSubmits(ava, 'client-ava-01');
    expect((await approve(id, { comment: 7 })).status).toBe(400);
    expect((await reject(id, { comment: 'x'.repeat(501) })).status).toBe(400);
    // Nothing was decided by the bad requests.
    expect((await approve(id)).status).toBe(200);
  });

  it('reports per-occurrence pending/approved counts and times for duplicate detection', async () => {
    await setup(5, [ava, ben]);
    const avaOcc = await firstChore(ava);
    const benOcc = await firstChore(ben);

    // Ben submits the same chore on the same day — must never affect Ava's occurrence counts.
    await submitFor(ben, benOcc.id, 'dup-ben-1');

    // Ava submits once: not a duplicate yet.
    const s1 = await submitFor(ava, avaOcc.id, 'dup-ava-1');
    await env.DB.prepare('UPDATE chore_submissions SET submitted_at = 1700000000 WHERE id = ?')
      .bind(s1)
      .run();
    const list1 = (await (await call('GET', '/api/admin/submissions', { as: parent })).json()) as {
      submissions: Array<{
        id: number;
        occurrenceId: number;
        approvedCount: number;
        pendingCount: number;
        approvedTimes: number[];
      }>;
    };
    const ava1 = list1.submissions.find((s) => s.id === s1);
    expect(ava1).toMatchObject({
      occurrenceId: avaOcc.id,
      approvedCount: 0,
      pendingCount: 1,
      approvedTimes: [],
    });

    // Ava submits twice more, plus one that gets withdrawn and one that gets rejected.
    const s2 = await submitFor(ava, avaOcc.id, 'dup-ava-2');
    const sWithdrawn = await submitFor(ava, avaOcc.id, 'dup-ava-w');
    const sRejected = await submitFor(ava, avaOcc.id, 'dup-ava-r');
    await env.DB.prepare('UPDATE chore_submissions SET submitted_at = 1700000060 WHERE id = ?')
      .bind(s2)
      .run();
    expect(
      (await call('POST', `/api/me/submissions/${sWithdrawn}/withdraw`, { as: ava })).status,
    ).toBe(200);
    expect((await reject(sRejected)).status).toBe(200);

    // Only the two active pending submissions count.
    const list2 = (await (await call('GET', '/api/admin/submissions', { as: parent })).json()) as {
      submissions: Array<{
        id: number;
        approvedCount: number;
        pendingCount: number;
        approvedTimes: number[];
      }>;
    };
    expect(list2.submissions.find((s) => s.id === s1)).toMatchObject({
      approvedCount: 0,
      pendingCount: 2,
      approvedTimes: [],
    });
    expect(list2.submissions.find((s) => s.id === s2)).toMatchObject({
      approvedCount: 0,
      pendingCount: 2,
      approvedTimes: [],
    });

    // Approving s1 leaves s2 pending with approvedCount = 1 and s1's submit time recorded.
    expect((await approve(s1)).status).toBe(200);
    const home = (await (await call('GET', '/api/admin/home', { as: parent })).json()) as {
      kids: Array<{
        id: number;
        pending: Array<{
          id: number;
          approvedCount: number;
          pendingCount: number;
          approvedTimes: number[];
        }>;
      }>;
    };
    const avaHome = home.kids.find((k) => k.id === ava.id);
    expect(avaHome?.pending).toHaveLength(1);
    expect(avaHome?.pending[0]).toMatchObject({
      id: s2,
      approvedCount: 1,
      pendingCount: 1,
      approvedTimes: [1700000000],
    });
  });

  it('approves a chore with a parent-adjusted amount and records the adjustment note (#27)', async () => {
    await setup(2, [ava], 100);
    const id = await kidSubmits(ava, 'client-ava-adj-1');

    // Invalid adjusted amount returns 400.
    expect((await approve(id, { amountCents: -1 })).status).toBe(400);
    expect((await approve(id, { amountCents: 100_001 })).status).toBe(400);

    // Adjust from $1.00 to $0.50 with an optional parent note.
    const res = await approve(id, { amountCents: 50, comment: 'Half load' });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, centsAwarded: 50, autoSavedCents: 0 });
    expect(await money(ava)).toEqual({ balance: 50, ledger: 50, rows: 1 });

    const sub = await env.DB.prepare(
      'SELECT status, cents_awarded, review_comment FROM chore_submissions WHERE id = ?',
    )
      .bind(id)
      .first<{ status: string; cents_awarded: number; review_comment: string | null }>();
    expect(sub).toEqual({
      status: 'approved',
      cents_awarded: 50,
      review_comment: 'Adjusted from $1.00 to $0.50 · Half load',
    });

    // Double-approving returns 409 without double-paying.
    expect((await approve(id, { amountCents: 50 })).status).toBe(409);
    expect(await money(ava)).toEqual({ balance: 50, ledger: 50, rows: 1 });
  });

  it('batch-approves chores, bonuses, and rewards across kids with credits before debits (#27)', async () => {
    await setup(3, [ava, ben], 100);
    const avaOcc = await firstChore(ava);
    const a1 = await submitFor(ava, avaOcc.id, 'batch-ava-01');
    const a2 = await submitFor(ava, avaOcc.id, 'batch-ava-02');
    const b1 = await kidSubmits(ben, 'batch-ben-01');

    // Ava also requests a $0.75 bonus.
    const bonusRes = await call('POST', '/api/me/bonus-requests', {
      as: ava,
      body: { clientId: 'batch-bonus-01', amountCents: 75, comment: 'Extra help' },
    });
    const { id: bonusId } = (await bonusRes.json()) as { id: number };

    // Kids cannot call batch-approve (403).
    const kidTry = await call('POST', '/api/admin/review/batch-approve', {
      as: ava,
      body: { items: [{ kind: 'chore', id: a1 }] },
    });
    expect(kidTry.status).toBe(403);

    // Invalid bodies return 400.
    for (const bad of [{}, { items: [] }, { items: [{ kind: 'nope', id: 1 }] }]) {
      const r = await call('POST', '/api/admin/review/batch-approve', { as: parent, body: bad });
      expect(r.status).toBe(400);
    }

    // Batch approve all 4 items (including a duplicate entry in the payload, which is deduplicated).
    const res = await call('POST', '/api/admin/review/batch-approve', {
      as: parent,
      body: {
        items: [
          { kind: 'chore', id: a1 },
          { kind: 'chore', id: a1 },
          { kind: 'chore', id: a2 },
          { kind: 'bonus', id: bonusId },
          { kind: 'chore', id: b1 },
        ],
      },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      approvedCount: number;
      skippedCount: number;
      earnedCents: number;
      spentCents: number;
      autoSavedCents: number;
    };
    expect(body).toMatchObject({
      ok: true,
      approvedCount: 4,
      skippedCount: 0,
      earnedCents: 375,
      spentCents: 0,
      autoSavedCents: 0,
    });
    expect(await money(ava)).toEqual({ balance: 275, ledger: 275, rows: 3 });
    expect(await money(ben)).toEqual({ balance: 100, ledger: 100, rows: 1 });

    // Replaying the same batch skips every already-decided item without double-paying.
    const replay = await call('POST', '/api/admin/review/batch-approve', {
      as: parent,
      body: {
        items: [
          { kind: 'chore', id: a1 },
          { kind: 'bonus', id: bonusId },
        ],
      },
    });
    expect(replay.status).toBe(200);
    expect(await replay.json()).toMatchObject({
      ok: true,
      approvedCount: 0,
      skippedCount: 2,
      earnedCents: 0,
    });
    expect(await money(ava)).toEqual({ balance: 275, ledger: 275, rows: 3 });

    // Create a reward and a transfer to test batch approval of 'reward' and 'transfer' kinds.
    const r = await call('POST', '/api/admin/rewards', {
      as: parent,
      body: {
        title: 'Ice Cream',
        description: '',
        priceCents: 50,
        dailyLimit: 5,
        kidIds: [ava.id],
      },
    });
    const { id: rewardId } = (await r.json()) as { id: number };

    const redRes = await call('POST', `/api/me/rewards/${rewardId}/request`, {
      as: ava,
      body: { clientId: 'batch-red-01' },
    });
    expect(redRes.status).toBe(201);
    const { id: redemptionId } = (await redRes.json()) as { id: number };

    const trRes = await call('POST', '/api/me/transfers', {
      as: ben,
      body: { clientId: 'batch-tr-01', toKidId: ava.id, amountCents: 50 },
    });
    expect(trRes.status).toBe(201);
    const { id: transferId } = (await trRes.json()) as { id: number };

    // Batch approve the reward and transfer together.
    const batchDebits = await call('POST', '/api/admin/review/batch-approve', {
      as: parent,
      body: {
        items: [
          { kind: 'reward', id: redemptionId },
          { kind: 'transfer', id: transferId },
        ],
      },
    });
    expect(batchDebits.status).toBe(200);
    expect(await batchDebits.json()).toMatchObject({
      ok: true,
      approvedCount: 2,
      skippedCount: 0,
      spentCents: 50,
      results: [
        { kind: 'reward', id: redemptionId, ok: true, amountCents: 50 },
        { kind: 'transfer', id: transferId, ok: true, amountCents: 50 },
      ],
    });

    // Ava: 275 - 50 (reward) + 50 (transfer in) = 275. Ben: 100 - 50 (transfer out) = 50.
    expect(await money(ava)).toEqual({ balance: 275, ledger: 275, rows: 5 });
    expect(await money(ben)).toEqual({ balance: 50, ledger: 50, rows: 2 });
  });
});
