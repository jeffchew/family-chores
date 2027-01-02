// Tests for the Home screen routes (ADR 0016, 0017, 0018, 0019): GET /api/me/home,
// GET /api/admin/kids/:id/home and GET /api/admin/home. Permanent.
//
// Why: Home is the one place that shows money and waiting work for every kid at once. The rules to
// pin are that a kid only ever sees their own items, that an approval or refusal shows for 30 days,
// that a refusal also goes when the kid tries again (the new attempt speaks for the chore), that a
// kid's own Undo is not a refusal, that the list is not capped at a handful, and that only a parent
// can read the household view.
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { call, resetAuthTables, signedIn, type Caller } from '../../helpers';

let parent: Caller;
let ava: Caller;
let ben: Caller;

interface HomeItem {
  id: number;
  status: 'pending' | 'approved' | 'rejected';
  choreTitle: string;
  valueCents: number;
  reviewComment: string | null;
}

// Makes a daily chore for the given kids, through the real API. Returns the template id.
async function assignDaily(title: string, kids: Caller[], valueCents = 50): Promise<number> {
  const made = await call('POST', '/api/admin/templates', {
    as: parent,
    body: { title, description: '', valueCents, maxPerPeriod: 2 },
  });
  const { id: templateId } = (await made.json()) as { id: number };
  const res = await call('POST', '/api/admin/assignments', {
    as: parent,
    body: {
      templateId,
      kidIds: kids.map((k) => k.id),
      kind: 'recurring',
      cadence: { type: 'daily' },
    },
  });
  expect(res.status).toBe(201);
  return templateId;
}

// The kid taps "I did it" on the chore with this title. Returns the submission id.
async function send(who: Caller, title: string, clientId: string): Promise<number> {
  const list = (await (await call('GET', '/api/me/chores', { as: who })).json()) as {
    chores: { id: number; title: string }[];
  };
  const chore = list.chores.find((c) => c.title === title);
  if (!chore) throw new Error(`no chore called ${title}`);
  const res = await call('POST', `/api/me/chores/${chore.id}/submit`, {
    as: who,
    body: { clientId },
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: number }).id;
}

// The kid's own Home items.
async function items(who: Caller): Promise<HomeItem[]> {
  const res = await call('GET', '/api/me/home', { as: who });
  expect(res.status).toBe(200);
  return ((await res.json()) as { items: HomeItem[] }).items;
}

describe('/api/me/home', () => {
  beforeEach(async () => {
    await resetAuthTables();
    parent = await signedIn('parent', 'Pat');
    ava = await signedIn('kid', 'Ava');
    ben = await signedIn('kid', 'Ben');
  });

  it('starts empty and gives a parent an empty list', async () => {
    await assignDaily('Feed the cat', [ava]);
    expect(await items(ava)).toEqual([]);
    expect(await items(parent)).toEqual([]);
  });

  it('lists a chore awaiting approval, and shows it as approved once a parent approves', async () => {
    await assignDaily('Feed the cat', [ava]);
    const id = await send(ava, 'Feed the cat', 'client-aaaa-1');
    expect((await items(ava)).map((i) => [i.status, i.choreTitle])).toEqual([
      ['pending', 'Feed the cat'],
    ]);
    await call('POST', `/api/admin/submissions/${id}/approve`, { as: parent, body: {} });
    expect((await items(ava)).map((i) => [i.status, i.choreTitle])).toEqual([
      ['approved', 'Feed the cat'],
    ]);
  });

  it('orders waiting first, then refusals, then approvals', async () => {
    await assignDaily('Feed the cat', [ava]);
    await assignDaily('Walk the dog', [ava]);
    await assignDaily('Water plants', [ava]);
    const ok = await send(ava, 'Feed the cat', 'client-order-1');
    const no = await send(ava, 'Walk the dog', 'client-order-2');
    await send(ava, 'Water plants', 'client-order-3');
    await call('POST', `/api/admin/submissions/${ok}/approve`, { as: parent, body: {} });
    await call('POST', `/api/admin/submissions/${no}/reject`, { as: parent, body: {} });
    expect((await items(ava)).map((i) => i.status)).toEqual(['pending', 'rejected', 'approved']);
  });

  it('forgets an approval older than 30 days', async () => {
    await assignDaily('Feed the cat', [ava]);
    const id = await send(ava, 'Feed the cat', 'client-aaaa-7');
    await call('POST', `/api/admin/submissions/${id}/approve`, { as: parent, body: {} });
    await env.DB.prepare('UPDATE chore_submissions SET reviewed_at = ? WHERE id = ?')
      .bind(Math.floor(Date.now() / 1000) - 31 * 24 * 60 * 60, id)
      .run();
    expect(await items(ava)).toEqual([]);
  });

  it('shows a refusal with the parent note, and a sibling never sees it', async () => {
    await assignDaily('Feed the cat', [ava, ben]);
    const id = await send(ava, 'Feed the cat', 'client-aaaa-2');
    await call('POST', `/api/admin/submissions/${id}/reject`, {
      as: parent,
      body: { comment: 'Bowl is still empty' },
    });
    const mine = await items(ava);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ status: 'rejected', reviewComment: 'Bowl is still empty' });
    expect(await items(ben)).toEqual([]);
  });

  it('lets a new attempt replace an earlier refusal', async () => {
    await assignDaily('Feed the cat', [ava]);
    const first = await send(ava, 'Feed the cat', 'client-aaaa-3');
    await call('POST', `/api/admin/submissions/${first}/reject`, { as: parent, body: {} });
    expect((await items(ava)).map((i) => i.status)).toEqual(['rejected']);
    await send(ava, 'Feed the cat', 'client-aaaa-4');
    expect((await items(ava)).map((i) => i.status)).toEqual(['pending']);
  });

  it('does not treat the kid taking a send back as a refusal', async () => {
    await assignDaily('Feed the cat', [ava]);
    const id = await send(ava, 'Feed the cat', 'client-aaaa-5');
    const res = await call('POST', `/api/me/submissions/${id}/withdraw`, { as: ava });
    expect(res.status).toBe(200);
    expect(await items(ava)).toEqual([]);
  });

  it('keeps an approval from 20 days ago', async () => {
    await assignDaily('Feed the cat', [ava]);
    const id = await send(ava, 'Feed the cat', 'client-aaaa-8');
    await call('POST', `/api/admin/submissions/${id}/approve`, { as: parent, body: {} });
    await env.DB.prepare('UPDATE chore_submissions SET reviewed_at = ? WHERE id = ?')
      .bind(Math.floor(Date.now() / 1000) - 20 * 24 * 60 * 60, id)
      .run();
    expect((await items(ava)).map((i) => i.status)).toEqual(['approved']);
  });

  it('forgets a refusal older than 30 days', async () => {
    await assignDaily('Feed the cat', [ava]);
    const id = await send(ava, 'Feed the cat', 'client-aaaa-6');
    await call('POST', `/api/admin/submissions/${id}/reject`, { as: parent, body: {} });
    await env.DB.prepare('UPDATE chore_submissions SET reviewed_at = ? WHERE id = ?')
      .bind(Math.floor(Date.now() / 1000) - 31 * 24 * 60 * 60, id)
      .run();
    expect(await items(ava)).toEqual([]);
  });

  it('shows frozen cents_awarded for approved chores after editing the template price', async () => {
    const templateId = await assignDaily('Feed the cat', [ava], 50);
    const approvedId = await send(ava, 'Feed the cat', 'client-freeze-1');
    await call('POST', `/api/admin/submissions/${approvedId}/approve`, { as: parent, body: {} });
    // Second submission stays pending while the template price is edited.
    const pendingId = await send(ava, 'Feed the cat', 'client-freeze-2');

    const edit = await call('PATCH', `/api/admin/templates/${templateId}`, {
      as: parent,
      body: { valueCents: 250 },
    });
    expect(edit.status).toBe(200);

    const list = await items(ava);
    expect(list.find((i) => i.id === approvedId)?.valueCents).toBe(50);
    expect(list.find((i) => i.id === pendingId)?.valueCents).toBe(250);
  });

  it('keeps $0 frozen on an approved zero-value chore when the template price increases', async () => {
    const templateId = await assignDaily('Make bed', [ava], 0);
    const approvedId = await send(ava, 'Make bed', 'client-freeze-zero');
    await call('POST', `/api/admin/submissions/${approvedId}/approve`, { as: parent, body: {} });

    const edit = await call('PATCH', `/api/admin/templates/${templateId}`, {
      as: parent,
      body: { valueCents: 100 },
    });
    expect(edit.status).toBe(200);

    const list = await items(ava);
    expect(list.find((i) => i.id === approvedId)?.valueCents).toBe(0);
  });
});

describe('/api/admin/kids/:id/home', () => {
  beforeEach(async () => {
    await resetAuthTables();
    parent = await signedIn('parent', 'Pat');
    ava = await signedIn('kid', 'Ava');
    ben = await signedIn('kid', 'Ben');
  });

  it('shows a parent exactly what the kid sees', async () => {
    await assignDaily('Feed the cat', [ava]);
    await send(ava, 'Feed the cat', 'client-bbbb-1');
    const preview = await call('GET', `/api/admin/kids/${ava.id}/home`, { as: parent });
    expect(preview.status).toBe(200);
    // The preview carries the chores and the purchases, exactly as the kid's own answer does.
    const own = await call('GET', '/api/me/home', { as: ava });
    expect(await preview.json()).toEqual(await own.json());
  });

  it('refuses kids and anonymous callers, and 404s a parent id or an unknown id', async () => {
    expect((await call('GET', `/api/admin/kids/${ava.id}/home`)).status).toBe(401);
    expect((await call('GET', `/api/admin/kids/${ava.id}/home`, { as: ava })).status).toBe(403);
    expect((await call('GET', `/api/admin/kids/${ben.id}/home`, { as: ava })).status).toBe(403);
    expect((await call('GET', `/api/admin/kids/${parent.id}/home`, { as: parent })).status).toBe(
      404,
    );
    expect((await call('GET', '/api/admin/kids/999999/home', { as: parent })).status).toBe(404);
  });
});

describe('/api/admin/home', () => {
  beforeEach(async () => {
    await resetAuthTables();
    parent = await signedIn('parent', 'Pat');
    ava = await signedIn('kid', 'Ava');
    ben = await signedIn('kid', 'Ben');
  });

  it('is parents only', async () => {
    expect((await call('GET', '/api/admin/home')).status).toBe(401);
    expect((await call('GET', '/api/admin/home', { as: ava })).status).toBe(403);
  });

  it('lists every active kid with money and their waiting chores', async () => {
    await assignDaily('Feed the cat', [ava, ben], 150);
    // Ben has earned $1.50 and Ava has one chore waiting.
    const benSub = await send(ben, 'Feed the cat', 'client-cccc-1');
    await call('POST', `/api/admin/submissions/${benSub}/approve`, { as: parent, body: {} });
    await send(ava, 'Feed the cat', 'client-cccc-2');

    const res = await call('GET', '/api/admin/home', { as: parent });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      kids: {
        id: number;
        displayName: string;
        balanceCents: number;
        pending: { choreTitle: string }[];
      }[];
    };
    expect(body.kids.map((k) => [k.displayName, k.balanceCents, k.pending.length])).toEqual([
      ['Ava', 0, 1],
      ['Ben', 150, 0],
    ]);
    expect(body.kids[0]?.pending[0]?.choreTitle).toBe('Feed the cat');
  });

  it('leaves out a deactivated kid and shows a kid with nothing as zero', async () => {
    await env.DB.prepare('UPDATE users SET active = 0 WHERE id = ?').bind(ben.id).run();
    const body = (await (await call('GET', '/api/admin/home', { as: parent })).json()) as {
      kids: { displayName: string; balanceCents: number }[];
    };
    expect(body.kids).toEqual([expect.objectContaining({ displayName: 'Ava', balanceCents: 0 })]);
  });
});
