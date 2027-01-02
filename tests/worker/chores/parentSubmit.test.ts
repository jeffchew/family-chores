// Tests for a parent sending a chore for a kid: POST /api/admin/kids/:id/chores/:choreId/submit.
// Permanent.
//
// Why: ADR 0013 lets a parent tap "I did it" from "View as kid". The rules to protect are that it
// makes the same pending submission a kid's own tap makes (so a parent still approves it, and the
// cap still holds), that it records which parent acted (ADR 0003: the actor is the session), that
// a retry applies once, that a kid or anonymous caller cannot use it, and that a chore of another
// kid, or a non-kid id, is never reachable through it.
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { addDays, localDate } from '../../../src/worker/domain/recurrence';
import { call, resetAuthTables, signedIn, type Caller } from '../../helpers';

let parent: Caller;
let ava: Caller;
let ben: Caller;

// Creates a daily chore for the given kids, as the parent does in the app.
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

// The kid's only chore today, read the way the preview reads it. Fails clearly if there is none.
async function previewChore(kid: Caller): Promise<number> {
  const res = await call('GET', `/api/admin/kids/${kid.id}/chores`, { as: parent });
  const [first] = ((await res.json()) as { chores: { id: number }[] }).chores;
  if (!first) throw new Error('expected the kid to have a chore today');
  return first.id;
}

// The parent taps "I did it for <kid>".
function sendFor(kidId: number, choreId: number, clientId: string, as: Caller = parent) {
  return call('POST', `/api/admin/kids/${kidId}/chores/${choreId}/submit`, {
    as,
    body: { clientId },
  });
}

describe('parent sends a chore for a kid', () => {
  beforeEach(async () => {
    await resetAuthTables();
    parent = await signedIn('parent', 'Pat');
    ava = await signedIn('kid', 'Ava');
    ben = await signedIn('kid', 'Ben');
  });

  it('refuses kids and anonymous callers', async () => {
    await setup(1, [ava]);
    const id = await previewChore(ava);
    expect((await sendFor(ava.id, id, 'client-anon-01', ava)).status).toBe(403);
    const anon = await call('POST', `/api/admin/kids/${ava.id}/chores/${id}/submit`, {
      body: { clientId: 'client-anon-02' },
    });
    expect(anon.status).toBe(401);
  });

  it('creates a pending submission for the kid, stamped with the parent', async () => {
    await setup(1, [ava]);
    const id = await previewChore(ava);
    const res = await sendFor(ava.id, id, 'client-parent-01');
    expect(res.status).toBe(201);
    const { id: subId } = (await res.json()) as { id: number };

    const row = await env.DB.prepare(
      'SELECT kid_id, status, submitted_by, seq FROM chore_submissions WHERE id = ?',
    )
      .bind(subId)
      .first<{ kid_id: number; status: string; submitted_by: number; seq: number }>();
    expect(row).toEqual({ kid_id: ava.id, status: 'pending', submitted_by: parent.id, seq: 1 });

    // It shows as awaiting approval on the kid's own list, and nothing is paid yet.
    const mine = await call('GET', '/api/me/chores', { as: ava });
    const [chore] = (
      (await mine.json()) as {
        chores: { lastSubmission: { status: string } | null }[];
      }
    ).chores;
    expect(chore?.lastSubmission?.status).toBe('pending');
    const ledger = await env.DB.prepare('SELECT COUNT(*) AS n FROM point_ledger').first<{
      n: number;
    }>();
    expect(ledger?.n).toBe(0);
  });

  it('waits in Review with the parent named, and approving pays the kid', async () => {
    await setup(1, [ava]);
    const id = await previewChore(ava);
    const { id: subId } = (await (await sendFor(ava.id, id, 'client-parent-02')).json()) as {
      id: number;
    };
    const list = await call('GET', '/api/admin/submissions', { as: parent });
    const { submissions } = (await list.json()) as {
      submissions: { id: number; kidName: string; submittedByName: string | null }[];
    };
    expect(submissions).toEqual([
      expect.objectContaining({ id: subId, kidName: 'Ava', submittedByName: 'Pat' }),
    ]);

    const ok = await call('POST', `/api/admin/submissions/${subId}/approve`, {
      as: parent,
      body: {},
    });
    expect(ok.status).toBe(200);
    const user = await env.DB.prepare('SELECT balance_cents AS b FROM users WHERE id = ?')
      .bind(ava.id)
      .first<{ b: number }>();
    expect(user?.b).toBe(50);
  });

  it('leaves submitted_by empty when the kid sends it themselves', async () => {
    await setup(1, [ava]);
    const [mine] = (
      (await (await call('GET', '/api/me/chores', { as: ava })).json()) as {
        chores: { id: number }[];
      }
    ).chores;
    if (!mine) throw new Error('expected a chore');
    const res = await call('POST', `/api/me/chores/${mine.id}/submit`, {
      as: ava,
      body: { clientId: 'client-kid-0001' },
    });
    const { id: subId } = (await res.json()) as { id: number };
    const row = await env.DB.prepare(
      'SELECT submitted_by AS by FROM chore_submissions WHERE id = ?',
    )
      .bind(subId)
      .first<{ by: number | null }>();
    expect(row?.by).toBeNull();
  });

  it('applies a retried clientId once', async () => {
    await setup(2, [ava]);
    const id = await previewChore(ava);
    expect((await sendFor(ava.id, id, 'client-retry-01')).status).toBe(201);
    expect((await sendFor(ava.id, id, 'client-retry-01')).status).toBe(200);
    const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM chore_submissions').first<{
      n: number;
    }>();
    expect(n?.n).toBe(1);
  });

  it('holds the cap: a full chore answers 409 cap_reached', async () => {
    await setup(1, [ava]);
    const id = await previewChore(ava);
    expect((await sendFor(ava.id, id, 'client-cap-0001')).status).toBe(201);
    const res = await sendFor(ava.id, id, 'client-cap-0002');
    expect(res.status).toBe(409);
    expect(((await res.json()) as { error: string }).error).toBe('cap_reached');
  });

  it("never reaches another kid's chore, a parent id or a made-up id", async () => {
    await setup(1, [ava, ben]);
    const avaChore = await previewChore(ava);
    // Ben's id with Ava's chore looks the same as a made-up chore.
    expect((await sendFor(ben.id, avaChore, 'client-mix-0001')).status).toBe(404);
    expect((await sendFor(parent.id, avaChore, 'client-mix-0002')).status).toBe(404);
    expect((await sendFor(ava.id, 999999, 'client-mix-0003')).status).toBe(404);
    const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM chore_submissions').first<{
      n: number;
    }>();
    expect(n?.n).toBe(0);
  });

  it("lets a parent send a kid's missed chore from an earlier day (ADR 0014)", async () => {
    await setup(1, [ava]);
    // Backdate the assignment so yesterday has a chore, then read it as the preview does.
    await env.DB.prepare('UPDATE chore_assignments SET starts_on = ?')
      .bind(addDays(localDate(new Date()), -5))
      .run();
    const yesterday = addDays(localDate(new Date()), -1);
    const res = await call('GET', `/api/admin/kids/${ava.id}/chores?date=${yesterday}`, {
      as: parent,
    });
    const [missed] = ((await res.json()) as { chores: { id: number; status: string }[] }).chores;
    if (!missed) throw new Error('expected a missed chore');
    expect(missed.status).toBe('expired');

    const sent = await sendFor(ava.id, missed.id, 'client-late-par1');
    expect(sent.status).toBe(201);
    const row = await env.DB.prepare(
      'SELECT status, submitted_by FROM chore_submissions WHERE occurrence_id = ?',
    )
      .bind(missed.id)
      .first<{ status: string; submitted_by: number }>();
    expect(row).toEqual({ status: 'pending', submitted_by: parent.id });
  });

  it('rejects a missing or oversized clientId and bad ids', async () => {
    await setup(1, [ava]);
    const id = await previewChore(ava);
    const bad = await call('POST', `/api/admin/kids/${ava.id}/chores/${id}/submit`, {
      as: parent,
      body: {},
    });
    expect(bad.status).toBe(400);
    expect((await sendFor(ava.id, id, 'x'.repeat(65))).status).toBe(400);
    const badId = await call('POST', `/api/admin/kids/abc/chores/${id}/submit`, {
      as: parent,
      body: { clientId: 'client-badid-01' },
    });
    expect(badId.status).toBe(400);
  });
});
