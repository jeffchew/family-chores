// Tests for ADR 0014: completing a missed chore late, "x N" counts, and Undo. Permanent.
//
// Why: this batch reverses two earlier rules (past days were view only; a sent chore could not be
// taken back), so the new edges need their own guard. The rules to protect: a missed chore from the
// last week can be sent and, once approved, becomes done; one older than that cannot; a kid can
// withdraw only their own submission while it is still pending, which frees the slot and keeps the
// row as history without ever showing as "Not approved"; a decided submission can never be undone
// (so a paid chore cannot be taken back); and the optional note reaches the Review queue.
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { addDays, localDate } from '../../../src/worker/domain/recurrence';
import { call, resetAuthTables, signedIn, type Caller } from '../../helpers';

let parent: Caller;
let ava: Caller;
let ben: Caller;

interface Listed {
  id: number;
  status: string;
  remaining: number;
  pending: number;
  approved: number;
  undoSubmissionId: number | null;
  lastSubmission: { status: string; reviewComment: string | null } | null;
}

// Gives the kids a daily chore with the given cap, as the parent does in the app.
async function setup(maxPerPeriod: number, kids: Caller[]): Promise<void> {
  const t = await call('POST', '/api/admin/templates', {
    as: parent,
    body: { title: 'Feed the dog', description: '', valueCents: 100, maxPerPeriod },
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
  // The app starts an assignment today, so earlier days have no chore. Backdate it so the
  // late-completion tests have a missed day to look at.
  await env.DB.prepare('UPDATE chore_assignments SET starts_on = ?')
    .bind(addDays(localDate(new Date()), -10))
    .run();
}

// The kid's chores for today, or for an earlier day when `date` is given.
async function list(who: Caller, date?: string): Promise<Listed[]> {
  const q = date ? `?date=${date}` : '';
  const res = await call('GET', `/api/me/chores${q}`, { as: who });
  return ((await res.json()) as { chores: Listed[] }).chores;
}

// The kid's one chore. Fails clearly if there is none.
async function only(who: Caller, date?: string): Promise<Listed> {
  const [first] = await list(who, date);
  if (!first) throw new Error('expected a chore');
  return first;
}

function send(who: Caller, id: number, clientId: string, body: Record<string, unknown> = {}) {
  return call('POST', `/api/me/chores/${id}/submit`, { as: who, body: { clientId, ...body } });
}

function undo(who: Caller, submissionId: number) {
  return call('POST', `/api/me/submissions/${submissionId}/withdraw`, { as: who });
}

// The id of the newest pending submission of this kid's chore, read as the screen reads it.
async function undoId(who: Caller): Promise<number> {
  const id = (await only(who)).undoSubmissionId;
  if (id === null) throw new Error('expected something to undo');
  return id;
}

const yesterday = (): string => addDays(localDate(new Date()), -1);

describe('late completion (ADR 0014)', () => {
  beforeEach(async () => {
    await resetAuthTables();
    parent = await signedIn('parent', 'Pat');
    ava = await signedIn('kid', 'Ava');
    ben = await signedIn('kid', 'Ben');
  });

  it("lets a kid send yesterday's missed chore, and approval turns it into done", async () => {
    await setup(1, [ava]);
    const missed = await only(ava, yesterday());
    expect(missed.status).toBe('expired');
    expect(missed.remaining).toBe(1);

    const res = await send(ava, missed.id, 'client-late-001');
    expect(res.status).toBe(201);
    const { id: subId } = (await res.json()) as { id: number };

    const approve = await call('POST', `/api/admin/submissions/${subId}/approve`, { as: parent });
    expect(approve.status).toBe(200);
    const after = await only(ava, yesterday());
    expect(after.status).toBe('done');
    expect(after.approved).toBe(1);
    // It was paid like any other chore.
    const bal = await env.DB.prepare('SELECT balance_cents FROM users WHERE id = ?')
      .bind(ava.id)
      .first<{ balance_cents: number }>();
    expect(bal?.balance_cents).toBe(100);
  });

  it('keeps a missed chore missed while its late send is only pending', async () => {
    await setup(1, [ava]);
    const missed = await only(ava, yesterday());
    await send(ava, missed.id, 'client-late-002');
    const after = await only(ava, yesterday());
    expect(after.status).toBe('expired');
    expect(after.pending).toBe(1);
  });

  it('tells Review which day the chore is for, not just when it was sent', async () => {
    await setup(1, [ava]);
    const missed = await only(ava, yesterday());
    await send(ava, missed.id, 'client-late-day1');
    const res = await call('GET', '/api/admin/submissions', { as: parent });
    const [item] = (
      (await res.json()) as {
        submissions: { periodKey: string; dueOn: string | null; submittedAt: number }[];
      }
    ).submissions;
    expect(item?.periodKey).toBe(yesterday());
    expect(item?.dueOn).toBe(yesterday());
    // The send time is still stored and returned, for a future screen.
    expect(item?.submittedAt).toBeGreaterThan(0);
  });

  it('refuses a chore from more than 7 days back', async () => {
    await setup(1, [ava]);
    const missed = await only(ava, yesterday());
    await env.DB.prepare('UPDATE chore_occurrences SET due_on = ? WHERE id = ?')
      .bind(addDays(localDate(new Date()), -8), missed.id)
      .run();
    const res = await send(ava, missed.id, 'client-late-003');
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'not_open' });
  });

  it('accepts a chore from exactly 7 days back', async () => {
    await setup(1, [ava]);
    const missed = await only(ava, yesterday());
    await env.DB.prepare('UPDATE chore_occurrences SET due_on = ? WHERE id = ?')
      .bind(addDays(localDate(new Date()), -7), missed.id)
      .run();
    expect((await send(ava, missed.id, 'client-late-007')).status).toBe(201);
  });

  it('still obeys the cap on a late chore', async () => {
    await setup(1, [ava]);
    const missed = await only(ava, yesterday());
    expect((await send(ava, missed.id, 'client-late-004')).status).toBe(201);
    expect((await send(ava, missed.id, 'client-late-005')).status).toBe(409);
  });

  it("does not let a kid send a sibling's missed chore", async () => {
    await setup(1, [ava, ben]);
    const avas = await only(ava, yesterday());
    expect((await send(ben, avas.id, 'client-late-006')).status).toBe(404);
  });
});

describe('counts for a chore that can be done more than once (ADR 0014)', () => {
  beforeEach(async () => {
    await resetAuthTables();
    parent = await signedIn('parent', 'Pat');
    ava = await signedIn('kid', 'Ava');
  });

  it('counts waiting and approved sends, and leaves the button until the cap', async () => {
    await setup(3, [ava]);
    const chore = await only(ava);
    const first = (await (await send(ava, chore.id, 'client-cnt-0001')).json()) as { id: number };
    await send(ava, chore.id, 'client-cnt-0002');
    const mid = await only(ava);
    expect(mid).toMatchObject({ pending: 2, approved: 0, remaining: 1 });

    await call('POST', `/api/admin/submissions/${first.id}/approve`, { as: parent });
    const later = await only(ava);
    expect(later).toMatchObject({ pending: 1, approved: 1, remaining: 1, status: 'open' });

    await send(ava, chore.id, 'client-cnt-0003');
    const full = await only(ava);
    expect(full).toMatchObject({ pending: 2, approved: 1, remaining: 0 });
  });
});

describe('Undo (ADR 0014)', () => {
  beforeEach(async () => {
    await resetAuthTables();
    parent = await signedIn('parent', 'Pat');
    ava = await signedIn('kid', 'Ava');
    ben = await signedIn('kid', 'Ben');
  });

  it('takes back a pending send, frees the slot and keeps the row as history', async () => {
    await setup(1, [ava]);
    const chore = await only(ava);
    await send(ava, chore.id, 'client-und-0001');
    const id = await undoId(ava);

    const res = await undo(ava, id);
    expect(res.status).toBe(200);

    const after = await only(ava);
    expect(after).toMatchObject({ pending: 0, remaining: 1, undoSubmissionId: null });
    // A take-back is not a refusal, so no "Not approved" is shown.
    expect(after.lastSubmission).toBeNull();
    const row = await env.DB.prepare(
      'SELECT status, withdrawn_at FROM chore_submissions WHERE id = ?',
    )
      .bind(id)
      .first<{ status: string; withdrawn_at: number | null }>();
    expect(row?.status).toBe('rejected');
    expect(row?.withdrawn_at).not.toBeNull();
    // It can be sent again, and gets the next number.
    expect((await send(ava, chore.id, 'client-und-0002')).status).toBe(201);
    const seqs = await env.DB.prepare('SELECT seq FROM chore_submissions ORDER BY seq').all<{
      seq: number;
    }>();
    expect(seqs.results.map((r) => r.seq)).toEqual([1, 2]);
  });

  it('removes a withdrawn send from the Review queue', async () => {
    await setup(1, [ava]);
    const chore = await only(ava);
    await send(ava, chore.id, 'client-und-0003');
    await undo(ava, await undoId(ava));
    const res = await call('GET', '/api/admin/submissions', { as: parent });
    expect(((await res.json()) as { submissions: unknown[] }).submissions).toEqual([]);
  });

  it('refuses to undo a send a parent already decided, so a paid chore stays paid', async () => {
    await setup(1, [ava]);
    const chore = await only(ava);
    await send(ava, chore.id, 'client-und-0004');
    const id = await undoId(ava);
    await call('POST', `/api/admin/submissions/${id}/approve`, { as: parent });

    const res = await undo(ava, id);
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'not_pending' });
    const bal = await env.DB.prepare('SELECT balance_cents FROM users WHERE id = ?')
      .bind(ava.id)
      .first<{ balance_cents: number }>();
    expect(bal?.balance_cents).toBe(100);
  });

  it('answers a second Undo with not_pending and a sibling or unknown id with 404', async () => {
    await setup(1, [ava, ben]);
    const chore = await only(ava);
    await send(ava, chore.id, 'client-und-0005');
    const id = await undoId(ava);
    expect((await undo(ben, id)).status).toBe(404);
    expect((await undo(ava, id)).status).toBe(200);
    expect((await undo(ava, id)).status).toBe(409);
    expect((await undo(ava, 999999)).status).toBe(404);
    expect((await undo(parent, id)).status).toBe(404);
  });

  it('refuses an anonymous caller', async () => {
    const res = await call('POST', '/api/me/submissions/1/withdraw');
    expect(res.status).toBe(401);
  });

  it('works from View as kid, and only for that kid', async () => {
    await setup(1, [ava, ben]);
    const chore = await only(ava);
    await send(ava, chore.id, 'client-und-0006');
    const id = await undoId(ava);

    const wrongKid = await call('POST', `/api/admin/kids/${ben.id}/submissions/${id}/withdraw`, {
      as: parent,
    });
    expect(wrongKid.status).toBe(404);
    const kidCaller = await call('POST', `/api/admin/kids/${ava.id}/submissions/${id}/withdraw`, {
      as: ava,
    });
    expect(kidCaller.status).toBe(403);
    const ok = await call('POST', `/api/admin/kids/${ava.id}/submissions/${id}/withdraw`, {
      as: parent,
    });
    expect(ok.status).toBe(200);
    expect((await only(ava)).pending).toBe(0);
  });
});

describe('the optional note (ADR 0014)', () => {
  beforeEach(async () => {
    await resetAuthTables();
    parent = await signedIn('parent', 'Pat');
    ava = await signedIn('kid', 'Ava');
  });

  it("reaches the parent's Review queue", async () => {
    await setup(1, [ava]);
    const chore = await only(ava);
    await send(ava, chore.id, 'client-note-001', { comment: 'Did it before school' });
    const res = await call('GET', '/api/admin/submissions', { as: parent });
    const [item] = ((await res.json()) as { submissions: { kidComment: string | null }[] })
      .submissions;
    expect(item?.kidComment).toBe('Did it before school');
  });

  it('is also accepted when a parent sends for the kid, and is length checked', async () => {
    await setup(1, [ava]);
    const chore = await only(ava);
    const url = `/api/admin/kids/${ava.id}/chores/${chore.id}/submit`;
    const tooLong = await call('POST', url, {
      as: parent,
      body: { clientId: 'client-note-002', comment: 'x'.repeat(501) },
    });
    expect(tooLong.status).toBe(400);
    const ok = await call('POST', url, {
      as: parent,
      body: { clientId: 'client-note-003', comment: ' Kid asked me to ' },
    });
    expect(ok.status).toBe(201);
    const row = await env.DB.prepare('SELECT kid_comment FROM chore_submissions').first<{
      kid_comment: string;
    }>();
    expect(row?.kid_comment).toBe('Kid asked me to');
  });
});
