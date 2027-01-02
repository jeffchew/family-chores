// Tests for buying a reward through the API: the kid's own /api/me routes, the parent's "View as
// kid" routes and the parent's approve and refuse routes. Permanent.
//
// Why: ADR 0019 lets a kid ask for a reward, a parent buy for a kid from the preview (ADR 0013
// pattern), and a parent decide. The rules to protect at the HTTP edge: the kid id always comes
// from the session (ADR 0003), a sibling's reward or request looks made-up, a retry applies once,
// every refusal maps to the right status and code, the acting parent is recorded, and approval
// can never charge twice or push a kid below zero.
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { createReward } from '../../../src/worker/repositories/rewards';
import { addDays, localDate } from '../../../src/worker/domain/recurrence';
import { call, resetAuthTables, signedIn, type Caller } from '../../helpers';

let parent: Caller;
let ava: Caller;
let ben: Caller;
// Ledger rows need a unique ref id. Counts up across a test.
let ref = 0;

// Gives a kid money the way a parent adjustment does: a ledger row plus the cached balance.
async function fund(kidId: number, cents: number): Promise<void> {
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO point_ledger (kid_id, delta_cents, type, ref_type, ref_id, reason, actor_id, created_at)
       VALUES (?, ?, 'adjustment', 'test', ?, 'test funding', ?, 1)`,
    ).bind(kidId, cents, ++ref, parent.id),
    env.DB.prepare(
      `UPDATE users SET balance_cents = (SELECT SUM(delta_cents) FROM point_ledger WHERE kid_id = ?)
       WHERE id = ?`,
    ).bind(kidId, kidId),
  ]);
}

// Makes a reward offered to the given kids and returns its id.
function reward(priceCents: number, kidIds: number[], dailyLimit = 1): Promise<number> {
  return createReward(env.DB, {
    title: 'Game time',
    description: '',
    priceCents,
    dailyLimit,
    icon: null,
    kidIds,
    now: 1,
  });
}

// The kid asks to buy, with a clientId the device would have made up.
function buy(as: Caller, rewardId: number, clientId: string, comment?: string) {
  return call('POST', `/api/me/rewards/${rewardId}/request`, {
    as,
    body: comment === undefined ? { clientId } : { clientId, comment },
  });
}

// The kid's cached balance and reserved total.
async function money(kidId: number): Promise<{ balance: number; reserved: number }> {
  const row = await env.DB.prepare('SELECT balance_cents, reserved_cents FROM users WHERE id = ?')
    .bind(kidId)
    .first<{ balance_cents: number; reserved_cents: number }>();
  return { balance: row?.balance_cents ?? 0, reserved: row?.reserved_cents ?? 0 };
}

// Reads the error code out of a failed answer.
async function errorOf(res: Response): Promise<string> {
  return ((await res.json()) as { error: string }).error;
}

describe('buying a reward through the API', () => {
  beforeEach(async () => {
    await resetAuthTables();
    parent = await signedIn('parent', 'Pat');
    ava = await signedIn('kid', 'Ava');
    ben = await signedIn('kid', 'Ben');
  });

  describe("kid's own request", () => {
    it('reserves the price and answers 201', async () => {
      await fund(ava.id, 500);
      const id = await reward(300, [ava.id]);
      const res = await buy(ava, id, 'client-kid-0001', '  please  ');
      expect(res.status).toBe(201);
      expect(await money(ava.id)).toEqual({ balance: 500, reserved: 300 });
      const row = await env.DB.prepare(
        'SELECT kid_id, status, requested_by, kid_comment FROM reward_redemptions',
      ).first();
      expect(row).toEqual({
        kid_id: ava.id,
        status: 'pending',
        requested_by: null,
        kid_comment: 'please',
      });
    });

    it('applies a retried clientId once and answers 200', async () => {
      await fund(ava.id, 500);
      const id = await reward(300, [ava.id], 2);
      expect((await buy(ava, id, 'client-retry-01')).status).toBe(201);
      expect((await buy(ava, id, 'client-retry-01')).status).toBe(200);
      expect(await money(ava.id)).toEqual({ balance: 500, reserved: 300 });
    });

    it('answers 409 with the reason for each refusal', async () => {
      await fund(ava.id, 500);
      const id = await reward(300, [ava.id]);
      expect((await buy(ava, id, 'client-limit-01')).status).toBe(201);
      // The daily limit is 1, and the second ask would also overspend. The limit is reported.
      const again = await buy(ava, id, 'client-limit-02');
      expect(again.status).toBe(409);
      expect(await errorOf(again)).toBe('limit_reached');

      const dear = await reward(900, [ava.id]);
      const poor = await buy(ava, dear, 'client-poor-001');
      expect(poor.status).toBe(409);
      expect(await errorOf(poor)).toBe('insufficient');

      await call('PUT', `/api/admin/kids/${ava.id}/shop`, { as: parent, body: { enabled: false } });
      const closed = await buy(ava, id, 'client-shut-001');
      expect(closed.status).toBe(409);
      expect(await errorOf(closed)).toBe('shop_closed');
    });

    it('answers 409 client_id_conflict when a clientId is reused for another kid or reward', async () => {
      await fund(ava.id, 1000);
      await fund(ben.id, 1000);
      const rewardA = await reward(200, [ava.id, ben.id], 5);
      const rewardB = await reward(200, [ava.id], 5);
      expect((await buy(ava, rewardA, 'client-coll-001')).status).toBe(201);

      const otherKid = await buy(ben, rewardA, 'client-coll-001');
      expect(otherKid.status).toBe(409);
      expect(await errorOf(otherKid)).toBe('client_id_conflict');

      const otherReward = await buy(ava, rewardB, 'client-coll-001');
      expect(otherReward.status).toBe(409);
      expect(await errorOf(otherReward)).toBe('client_id_conflict');
    });

    it("never reaches a sibling's reward, a made-up id or a parent session", async () => {
      await fund(ava.id, 500);
      const benOnly = await reward(100, [ben.id]);
      expect((await buy(ava, benOnly, 'client-mix-0001')).status).toBe(404);
      expect((await buy(ava, 999999, 'client-mix-0002')).status).toBe(404);
      expect((await buy(parent, benOnly, 'client-mix-0003')).status).toBe(404);
      expect(await money(ava.id)).toEqual({ balance: 500, reserved: 0 });
    });

    it('rejects a missing or oversized clientId, a bad note and a bad id', async () => {
      await fund(ava.id, 500);
      const id = await reward(100, [ava.id]);
      const none = await call('POST', `/api/me/rewards/${id}/request`, { as: ava, body: {} });
      expect(none.status).toBe(400);
      expect((await buy(ava, id, 'x'.repeat(65))).status).toBe(400);
      expect((await buy(ava, id, 'client-long-001', 'x'.repeat(501))).status).toBe(400);
      const numberNote = await call('POST', `/api/me/rewards/${id}/request`, {
        as: ava,
        body: { clientId: 'client-type-001', comment: 5 },
      });
      expect(numberNote.status).toBe(400);
      const badId = await call('POST', '/api/me/rewards/abc/request', {
        as: ava,
        body: { clientId: 'client-badid-01' },
      });
      expect(badId.status).toBe(404);
    });
  });

  describe('cancelling', () => {
    it('releases the reservation and keeps the row as history', async () => {
      await fund(ava.id, 500);
      const id = await reward(300, [ava.id]);
      const { id: redemptionId } = (await (await buy(ava, id, 'client-cancel-01')).json()) as {
        id: number;
      };
      const res = await call('POST', `/api/me/redemptions/${redemptionId}/cancel`, {
        as: ava,
        body: {},
      });
      expect(res.status).toBe(200);
      expect(await money(ava.id)).toEqual({ balance: 500, reserved: 0 });
      const row = await env.DB.prepare('SELECT status FROM reward_redemptions WHERE id = ?')
        .bind(redemptionId)
        .first<{ status: string }>();
      expect(row?.status).toBe('cancelled');
    });

    it("looks like a made-up id for a sibling's request, and 409 once decided", async () => {
      await fund(ava.id, 500);
      const id = await reward(300, [ava.id]);
      const { id: redemptionId } = (await (await buy(ava, id, 'client-cancel-02')).json()) as {
        id: number;
      };
      const sibling = await call('POST', `/api/me/redemptions/${redemptionId}/cancel`, {
        as: ben,
        body: {},
      });
      expect(sibling.status).toBe(404);
      const parentTry = await call('POST', `/api/me/redemptions/${redemptionId}/cancel`, {
        as: parent,
        body: {},
      });
      expect(parentTry.status).toBe(404);

      await call('POST', `/api/admin/redemptions/${redemptionId}/approve`, {
        as: parent,
        body: {},
      });
      const late = await call('POST', `/api/me/redemptions/${redemptionId}/cancel`, {
        as: ava,
        body: {},
      });
      expect(late.status).toBe(409);
      expect(await errorOf(late)).toBe('not_pending');
    });
  });

  describe('parent buys for a kid from "View as kid"', () => {
    it('makes a pending request stamped with the parent', async () => {
      await fund(ava.id, 500);
      const id = await reward(300, [ava.id]);
      const res = await call('POST', `/api/admin/kids/${ava.id}/rewards/${id}/request`, {
        as: parent,
        body: { clientId: 'client-parent-01' },
      });
      expect(res.status).toBe(201);
      const row = await env.DB.prepare(
        'SELECT kid_id, status, requested_by FROM reward_redemptions',
      ).first();
      expect(row).toEqual({ kid_id: ava.id, status: 'pending', requested_by: parent.id });
      expect(await money(ava.id)).toEqual({ balance: 500, reserved: 300 });
    });

    it('refuses kids and anonymous callers', async () => {
      await fund(ava.id, 500);
      const id = await reward(300, [ava.id]);
      const path = `/api/admin/kids/${ava.id}/rewards/${id}/request`;
      const asKid = await call('POST', path, { as: ava, body: { clientId: 'client-deny-001' } });
      expect(asKid.status).toBe(403);
      const anon = await call('POST', path, { body: { clientId: 'client-deny-002' } });
      expect(anon.status).toBe(401);
    });

    it('never reaches a mismatched pair, a parent id or a bad body', async () => {
      await fund(ava.id, 500);
      const benOnly = await reward(100, [ben.id]);
      const mismatch = await call('POST', `/api/admin/kids/${ava.id}/rewards/${benOnly}/request`, {
        as: parent,
        body: { clientId: 'client-mism-001' },
      });
      expect(mismatch.status).toBe(404);
      const parentId = await call(
        'POST',
        `/api/admin/kids/${parent.id}/rewards/${benOnly}/request`,
        {
          as: parent,
          body: { clientId: 'client-pid-0001' },
        },
      );
      expect(parentId.status).toBe(404);
      const bad = await call('POST', `/api/admin/kids/${ben.id}/rewards/${benOnly}/request`, {
        as: parent,
        body: {},
      });
      expect(bad.status).toBe(400);
      const badKid = await call('POST', `/api/admin/kids/abc/rewards/${benOnly}/request`, {
        as: parent,
        body: { clientId: 'client-abc-0001' },
      });
      expect(badKid.status).toBe(400);
    });

    it('can cancel the kid request and answers 404 for another kid', async () => {
      await fund(ava.id, 500);
      const id = await reward(300, [ava.id]);
      const { id: redemptionId } = (await (
        await call('POST', `/api/admin/kids/${ava.id}/rewards/${id}/request`, {
          as: parent,
          body: { clientId: 'client-pcancel-1' },
        })
      ).json()) as { id: number };
      const wrong = await call(
        'POST',
        `/api/admin/kids/${ben.id}/redemptions/${redemptionId}/cancel`,
        { as: parent, body: {} },
      );
      expect(wrong.status).toBe(404);
      const ok = await call(
        'POST',
        `/api/admin/kids/${ava.id}/redemptions/${redemptionId}/cancel`,
        { as: parent, body: {} },
      );
      expect(ok.status).toBe(200);
      expect(await money(ava.id)).toEqual({ balance: 500, reserved: 0 });
    });
  });

  describe('parent decides', () => {
    // A pending 300 cent request from Ava, who has 500.
    async function pending(): Promise<number> {
      await fund(ava.id, 500);
      const id = await reward(300, [ava.id]);
      const res = await buy(ava, id, 'client-decide-01');
      return ((await res.json()) as { id: number }).id;
    }

    it('approve charges once and a second approve answers 409', async () => {
      const id = await pending();
      const res = await call('POST', `/api/admin/redemptions/${id}/approve`, {
        as: parent,
        body: { comment: 'Enjoy' },
      });
      expect(res.status).toBe(200);
      expect(((await res.json()) as { costCents: number }).costCents).toBe(300);
      expect(await money(ava.id)).toEqual({ balance: 200, reserved: 0 });

      const again = await call('POST', `/api/admin/redemptions/${id}/approve`, {
        as: parent,
        body: {},
      });
      expect(again.status).toBe(409);
      expect(await errorOf(again)).toBe('not_pending');
      expect(await money(ava.id)).toEqual({ balance: 200, reserved: 0 });
    });

    it('approve is blocked with 409 insufficient when the money is gone, and refuse still works', async () => {
      const id = await pending();
      // A parent takes money away after the request, so the balance no longer covers it.
      await fund(ava.id, -400);
      const blocked = await call('POST', `/api/admin/redemptions/${id}/approve`, {
        as: parent,
        body: {},
      });
      expect(blocked.status).toBe(409);
      expect(await errorOf(blocked)).toBe('insufficient');
      const row = await env.DB.prepare('SELECT status FROM reward_redemptions WHERE id = ?')
        .bind(id)
        .first<{ status: string }>();
      expect(row?.status).toBe('pending');

      const refused = await call('POST', `/api/admin/redemptions/${id}/reject`, {
        as: parent,
        body: { comment: 'Not enough money' },
      });
      expect(refused.status).toBe(200);
      expect(await money(ava.id)).toEqual({ balance: 100, reserved: 0 });
    });

    it('refuse releases the money and records the note and the parent', async () => {
      const id = await pending();
      const res = await call('POST', `/api/admin/redemptions/${id}/reject`, {
        as: parent,
        body: { comment: '  Later  ' },
      });
      expect(res.status).toBe(200);
      expect(await money(ava.id)).toEqual({ balance: 500, reserved: 0 });
      const row = await env.DB.prepare(
        'SELECT status, reviewed_by, review_comment FROM reward_redemptions WHERE id = ?',
      )
        .bind(id)
        .first();
      expect(row).toEqual({ status: 'rejected', reviewed_by: parent.id, review_comment: 'Later' });
    });

    it('accepts no body, and rejects a bad note or id', async () => {
      const id = await pending();
      const tooLong = await call('POST', `/api/admin/redemptions/${id}/reject`, {
        as: parent,
        body: { comment: 'x'.repeat(501) },
      });
      expect(tooLong.status).toBe(400);
      const badId = await call('POST', '/api/admin/redemptions/abc/approve', {
        as: parent,
        body: {},
      });
      expect(badId.status).toBe(400);
      const missing = await call('POST', '/api/admin/redemptions/999999/approve', {
        as: parent,
        body: {},
      });
      expect(missing.status).toBe(404);
      const none = await call('POST', `/api/admin/redemptions/${id}/approve`, { as: parent });
      expect(none.status).toBe(200);
    });

    it('refuses kids and anonymous callers', async () => {
      const id = await pending();
      const asKid = await call('POST', `/api/admin/redemptions/${id}/approve`, {
        as: ava,
        body: {},
      });
      expect(asKid.status).toBe(403);
      const anon = await call('POST', `/api/admin/redemptions/${id}/reject`, { body: {} });
      expect(anon.status).toBe(401);
      expect(await money(ava.id)).toEqual({ balance: 500, reserved: 300 });
    });
  });
});

describe('the shop answer for buying', () => {
  beforeEach(async () => {
    await resetAuthTables();
    parent = await signedIn('parent', 'Pat');
    ava = await signedIn('kid', 'Ava');
    ben = await signedIn('kid', 'Ben');
  });

  it('tells the kid what they can spend and what is waiting, and the preview matches', async () => {
    await fund(ava.id, 500);
    const id = await reward(300, [ava.id]);
    const { id: redemptionId } = (await (await buy(ava, id, 'client-shop-0001')).json()) as {
      id: number;
    };
    const mine = (await (await call('GET', '/api/me/rewards', { as: ava })).json()) as {
      availableCents: number;
      pending: { id: number; rewardId: number; kidComment: string | null }[];
    };
    expect(mine.availableCents).toBe(200);
    expect(mine.pending).toEqual([{ id: redemptionId, rewardId: id, kidComment: null }]);

    const preview = await call('GET', `/api/admin/kids/${ava.id}/rewards`, { as: parent });
    expect(await preview.json()).toEqual(expect.objectContaining({ availableCents: 200 }));
  });

  it("does not show a sibling's waiting purchases", async () => {
    await fund(ava.id, 500);
    const id = await reward(300, [ava.id, ben.id]);
    await buy(ava, id, 'client-shop-0002');
    const theirs = (await (await call('GET', '/api/me/rewards', { as: ben })).json()) as {
      pending: unknown[];
      availableCents: number;
    };
    expect(theirs.pending).toEqual([]);
    expect(theirs.availableCents).toBe(0);
  });

  it('stops counting a purchase once it is cancelled, refused or approved', async () => {
    await fund(ava.id, 900);
    const id = await reward(300, [ava.id], 3);
    const ids: number[] = [];
    for (const c of ['client-shop-0003', 'client-shop-0004', 'client-shop-0005']) {
      ids.push(((await (await buy(ava, id, c)).json()) as { id: number }).id);
    }
    const [a, b, c] = ids as [number, number, number];
    await call('POST', `/api/me/redemptions/${a}/cancel`, { as: ava, body: {} });
    await call('POST', `/api/admin/redemptions/${b}/reject`, { as: parent, body: {} });
    await call('POST', `/api/admin/redemptions/${c}/approve`, { as: parent, body: {} });
    const mine = (await (await call('GET', '/api/me/rewards', { as: ava })).json()) as {
      availableCents: number;
      pending: unknown[];
    };
    expect(mine.pending).toEqual([]);
    expect(mine.availableCents).toBe(600);
  });
});

describe('purchases on Home', () => {
  beforeEach(async () => {
    await resetAuthTables();
    parent = await signedIn('parent', 'Pat');
    ava = await signedIn('kid', 'Ava');
    ben = await signedIn('kid', 'Ben');
  });

  // The kid's own Home answer.
  async function home(who: Caller) {
    const res = await call('GET', '/api/me/home', { as: who });
    expect(res.status).toBe(200);
    return (await res.json()) as {
      items: unknown[];
      purchases: { id: number; status: string; rewardTitle: string; costCents: number }[];
    };
  }

  it('lists a waiting purchase, then shows it approved, then drops a cancelled one', async () => {
    await fund(ava.id, 900);
    const id = await reward(300, [ava.id], 3);
    const first = ((await (await buy(ava, id, 'client-home-0001')).json()) as { id: number }).id;
    expect((await home(ava)).purchases).toEqual([
      expect.objectContaining({ id: first, status: 'pending', rewardTitle: 'Game time' }),
    ]);

    await call('POST', `/api/admin/redemptions/${first}/approve`, { as: parent, body: {} });
    expect((await home(ava)).purchases.map((p) => p.status)).toEqual(['approved']);

    // A request the kid takes back is not a decision, so it leaves the history.
    const second = ((await (await buy(ava, id, 'client-home-0002')).json()) as { id: number }).id;
    await call('POST', `/api/me/redemptions/${second}/cancel`, { as: ava, body: {} });
    expect((await home(ava)).purchases.map((p) => p.id)).toEqual([first]);
  });

  it('keeps the refusal note, never shows a sibling, and gives a parent empty lists', async () => {
    await fund(ava.id, 500);
    const id = await reward(300, [ava.id, ben.id]);
    const made = ((await (await buy(ava, id, 'client-home-0003')).json()) as { id: number }).id;
    await call('POST', `/api/admin/redemptions/${made}/reject`, {
      as: parent,
      body: { comment: 'Not before dinner' },
    });
    const mine = await home(ava);
    expect(mine.purchases).toEqual([
      expect.objectContaining({ status: 'rejected', reviewComment: 'Not before dinner' }),
    ]);
    expect((await home(ben)).purchases).toEqual([]);
    expect(await home(parent)).toEqual({
      items: [],
      purchases: [],
      adjustments: [],
      transfers: [],
      bonusRequests: [],
      giftedVaults: [],
    });
  });

  it("gives the parent's preview the same purchases as the kid", async () => {
    await fund(ava.id, 500);
    const id = await reward(300, [ava.id]);
    await buy(ava, id, 'client-home-0004');
    const preview = await call('GET', `/api/admin/kids/${ava.id}/home`, { as: parent });
    expect(((await preview.json()) as { purchases: unknown[] }).purchases).toHaveLength(1);
  });

  it("lists each kid's waiting requests on the parent's Home", async () => {
    await fund(ava.id, 500);
    await fund(ben.id, 500);
    const id = await reward(300, [ava.id, ben.id]);
    await buy(ava, id, 'client-home-0005');
    const res = await call('GET', '/api/admin/home', { as: parent });
    const body = (await res.json()) as {
      kids: {
        displayName: string;
        pendingRedemptions: { rewardTitle: string; costCents: number }[];
      }[];
    };
    expect(body.kids.map((k) => [k.displayName, k.pendingRedemptions.length])).toEqual([
      ['Ava', 1],
      ['Ben', 0],
    ]);
    expect(body.kids[0]?.pendingRedemptions[0]).toEqual(
      expect.objectContaining({ rewardTitle: 'Game time', costCents: 300 }),
    );
  });
});

// A day in New York relative to today, as YYYY-MM-DD, for backdated purchases.
function daysAgo(n: number): string {
  return addDays(localDate(new Date()), -n);
}

// The kid buys for a given day. Anything else about the body stays the same.
function buyOn(as: Caller, rewardId: number, clientId: string, date: unknown) {
  return call('POST', `/api/me/rewards/${rewardId}/request`, { as, body: { clientId, date } });
}

// The kid's shop answer for one day, or for today when no day is given.
async function shopFor(as: Caller, date?: string): Promise<Record<string, unknown>> {
  const res = await call('GET', `/api/me/rewards${date ? `?date=${date}` : ''}`, { as });
  expect(res.status).toBe(200);
  return (await res.json()) as Record<string, unknown>;
}

describe('buying for an earlier day (ADR 0022)', () => {
  beforeEach(async () => {
    await resetAuthTables();
    parent = await signedIn('parent', 'Pat');
    ava = await signedIn('kid', 'Ava');
    ben = await signedIn('kid', 'Ben');
    await fund(ava.id, 2000);
  });

  it('stores the picked day, and today and a day back each have their own daily limit', async () => {
    const id = await reward(300, [ava.id], 1);
    const past = daysAgo(3);
    expect((await buyOn(ava, id, 'client-late-0001', past)).status).toBe(201);
    // The same reward is still allowed today: the limit counts per day.
    expect((await buy(ava, id, 'client-late-0002')).status).toBe(201);
    // And a second one on the backdated day is over that day's limit.
    const over = await buyOn(ava, id, 'client-late-0003', past);
    expect(over.status).toBe(409);
    expect(await errorOf(over)).toBe('limit_reached');
    const rows = await env.DB.prepare(
      'SELECT requested_on FROM reward_redemptions ORDER BY requested_on',
    ).all<{ requested_on: string }>();
    expect(rows.results.map((r) => r.requested_on)).toEqual([past, daysAgo(0)]);
  });

  it('accepts the oldest day in the window and refuses one day older', async () => {
    const id = await reward(100, [ava.id], 3);
    expect((await buyOn(ava, id, 'client-late-0004', daysAgo(7))).status).toBe(201);
    const tooOld = await buyOn(ava, id, 'client-late-0005', daysAgo(8));
    expect(tooOld.status).toBe(400);
    expect(await errorOf(tooOld)).toBe('invalid_input');
  });

  it('refuses a future day and a date that is not a date, reserving nothing', async () => {
    const id = await reward(100, [ava.id], 3);
    for (const [n, bad] of [
      ['a', daysAgo(-1)],
      ['b', '2026-02-31'],
      ['c', 'yesterday'],
      ['d', 20261125],
    ] as const) {
      const res = await buyOn(ava, id, `client-late-bad-${n}`, bad);
      expect(res.status).toBe(400);
      expect(await errorOf(res)).toBe('invalid_input');
    }
    expect(await money(ava.id)).toEqual({ balance: 2000, reserved: 0 });
  });

  it('still reserves the price now, so it cannot overspend', async () => {
    const id = await reward(1500, [ava.id], 3);
    expect((await buyOn(ava, id, 'client-late-0006', daysAgo(2))).status).toBe(201);
    expect(await money(ava.id)).toEqual({ balance: 2000, reserved: 1500 });
    const poor = await buyOn(ava, id, 'client-late-0007', daysAgo(1));
    expect(poor.status).toBe(409);
    expect(await errorOf(poor)).toBe('insufficient');
  });

  it('lets the kid undo a waiting backdated purchase by cancelling it', async () => {
    const id = await reward(300, [ava.id]);
    const made = await buyOn(ava, id, 'client-late-0008', daysAgo(2));
    const { id: redemptionId } = (await made.json()) as { id: number };
    const res = await call('POST', `/api/me/redemptions/${redemptionId}/cancel`, {
      as: ava,
      body: {},
    });
    expect(res.status).toBe(200);
    expect(await money(ava.id)).toEqual({ balance: 2000, reserved: 0 });
    // The day's limit is free again.
    expect((await buyOn(ava, id, 'client-late-0009', daysAgo(2))).status).toBe(201);
  });

  it('has a parent previewing the kid buy for an earlier day too', async () => {
    const id = await reward(300, [ava.id]);
    const day = daysAgo(4);
    const res = await call('POST', `/api/admin/kids/${ava.id}/rewards/${id}/request`, {
      as: parent,
      body: { clientId: 'client-late-0010', date: day },
    });
    expect(res.status).toBe(201);
    const row = await env.DB.prepare(
      'SELECT requested_on, requested_by FROM reward_redemptions',
    ).first();
    expect(row).toEqual({ requested_on: day, requested_by: parent.id });
    const bad = await call('POST', `/api/admin/kids/${ava.id}/rewards/${id}/request`, {
      as: parent,
      body: { clientId: 'client-late-0011', date: daysAgo(9) },
    });
    expect(bad.status).toBe(400);
  });

  describe('the shop answer for a chosen day', () => {
    it('lists waiting and bought purchases per day, and the held money for all days', async () => {
      const id = await reward(300, [ava.id], 2);
      const past = daysAgo(3);
      const a = (await (await buyOn(ava, id, 'client-day-0001', past)).json()) as { id: number };
      await call('POST', `/api/admin/redemptions/${a.id}/approve`, { as: parent, body: {} });
      await buyOn(ava, id, 'client-day-0002', past);
      await buy(ava, id, 'client-day-0003');

      const thatDay = await shopFor(ava, past);
      expect(thatDay.pending).toEqual([{ id: expect.any(Number), rewardId: id, kidComment: null }]);
      expect(thatDay.bought).toEqual([
        { rewardId: id, count: 1, notes: [{ kidComment: null, reviewComment: null }] },
      ]);
      // Held money counts every waiting purchase, whatever its day.
      expect(thatDay.reservedCents).toBe(600);
      expect(thatDay.pendingDates).toContain(past);

      const today = await shopFor(ava);
      expect(today.pending).toHaveLength(1);
      expect(today.bought).toEqual([]);
      expect(today.reservedCents).toBe(600);
      expect(today.pendingDates).toContain(past);
    });

    it('carries the kid and parent notes on waiting and bought purchases', async () => {
      const id = await reward(300, [ava.id], 2);
      const first = (await (await buy(ava, id, 'client-note-0001', 'Please')).json()) as {
        id: number;
      };
      await call('POST', `/api/admin/redemptions/${first.id}/approve`, {
        as: parent,
        body: { comment: 'Enjoy' },
      });
      await buy(ava, id, 'client-note-0002', 'Again');

      const shop = await shopFor(ava);
      expect(shop.pending).toEqual([{ id: expect.any(Number), rewardId: id, kidComment: 'Again' }]);
      expect(shop.bought).toEqual([
        {
          rewardId: id,
          count: 1,
          notes: [{ kidComment: 'Please', reviewComment: 'Enjoy' }],
        },
      ]);
    });

    it('answers 400 for a bad or out-of-range date, on the kid and the preview route', async () => {
      for (const bad of ['nope', daysAgo(31), daysAgo(-1)]) {
        const mine = await call('GET', `/api/me/rewards?date=${bad}`, { as: ava });
        expect(mine.status).toBe(400);
        expect(await errorOf(mine)).toBe('invalid_input');
        const preview = await call('GET', `/api/admin/kids/${ava.id}/rewards?date=${bad}`, {
          as: parent,
        });
        expect(preview.status).toBe(400);
      }
      const edge = await call('GET', `/api/me/rewards?date=${daysAgo(30)}`, { as: ava });
      expect(edge.status).toBe(200);
    });

    it('gives the preview the same day view as the kid', async () => {
      const id = await reward(300, [ava.id]);
      const past = daysAgo(2);
      await buyOn(ava, id, 'client-day-0004', past);
      const mine = await shopFor(ava, past);
      const preview = await call('GET', `/api/admin/kids/${ava.id}/rewards?date=${past}`, {
        as: parent,
      });
      expect(await preview.json()).toEqual(mine);
    });

    it('gives a parent session the empty payload with the new fields', async () => {
      const res = await call('GET', '/api/me/rewards', { as: parent });
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual(
        expect.objectContaining({ reservedCents: 0, bought: [], pending: [] }),
      );
    });
  });
});
