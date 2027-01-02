// Tests for buying rewards at the repository level (src/worker/repositories/redemptions.ts). Permanent.
//
// Why: a purchase moves money, so the rules must hold even before any screen or route exists.
// These tests pin: the request reserves the price (I2), a request needs available money (I3),
// two quick taps cannot double-spend, the daily limit counts only pending and approved requests,
// a closed shop or an unoffered reward refuses, approval writes one ledger debit and frees the
// reservation (I1, I4), approval is blocked once the money is gone, refuse and cancel only release
// the reservation, the price is frozen at request time, and one kid cannot touch a sibling's request.
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { createUser } from '../../../src/worker/repositories/users';
import {
  approveRedemption,
  cancelRedemption,
  listKidRedemptions,
  listPendingRedemptions,
  rejectRedemption,
  requestRedemption,
} from '../../../src/worker/repositories/redemptions';
import { createReward, setKidShopOpen } from '../../../src/worker/repositories/rewards';
import { resetAuthTables } from '../../helpers';

// A fixed "now" so the New York day is known. 2026-11-28 15:00 UTC is 10:00 in New York.
const NOW = new Date('2026-11-28T15:00:00Z');
// The next New York day, for the daily-limit reset test.
const TOMORROW = new Date('2026-11-29T15:00:00Z');

let parentId = 0;
let avaId = 0;
let benId = 0;
// Ledger rows need a unique ref id per kid and type. Counts up across a test.
let ref = 0;

// Counter that makes every clientId different, like a device making one per tap.
let tap = 0;
const newClientId = () => `client-${++tap}`;

// Gives a kid money the way a parent adjustment does: a ledger row plus the cached balance.
async function fund(kidId: number, cents: number): Promise<void> {
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO point_ledger (kid_id, delta_cents, type, ref_type, ref_id, reason, actor_id, created_at)
       VALUES (?, ?, 'adjustment', 'test', ?, 'test funding', ?, 1)`,
    ).bind(kidId, cents, ++ref, parentId),
    env.DB.prepare(
      `UPDATE users SET balance_cents = (SELECT SUM(delta_cents) FROM point_ledger WHERE kid_id = ?)
       WHERE id = ?`,
    ).bind(kidId, kidId),
  ]);
}

// Makes a reward offered to the given kids and returns its id.
async function reward(
  priceCents: number,
  kidIds: number[],
  dailyLimit = 1,
  title = 'Game time',
): Promise<number> {
  return createReward(env.DB, {
    title,
    description: '',
    priceCents,
    dailyLimit,
    icon: null,
    kidIds,
    now: 1,
  });
}

// Reads a kid's cached balance and reserved total.
async function money(kidId: number): Promise<{ balance: number; reserved: number }> {
  const row = await env.DB.prepare('SELECT balance_cents, reserved_cents FROM users WHERE id = ?')
    .bind(kidId)
    .first<{ balance_cents: number; reserved_cents: number }>();
  return { balance: row?.balance_cents ?? 0, reserved: row?.reserved_cents ?? 0 };
}

// The kid's ledger total, the source of truth for I1.
async function ledgerTotal(kidId: number): Promise<number> {
  const row = await env.DB.prepare(
    'SELECT COALESCE(SUM(delta_cents), 0) AS c FROM point_ledger WHERE kid_id = ?',
  )
    .bind(kidId)
    .first<{ c: number }>();
  return row?.c ?? 0;
}

// Asks to buy as the kid, with a fresh tap id unless one is given.
function ask(kidId: number, rewardId: number, clientId = newClientId(), now = NOW) {
  return requestRedemption(env.DB, { kidId, rewardId, clientId, comment: null, now });
}

// Asks and expects success, returning the request id.
async function askOk(kidId: number, rewardId: number, now = NOW): Promise<number> {
  const r = await ask(kidId, rewardId, newClientId(), now);
  if (!r.ok) throw new Error(`expected success, got ${r.reason}`);
  return r.redemptionId;
}

beforeEach(async () => {
  await resetAuthTables();
  ref = 0;
  parentId = await createUser(env.DB, {
    role: 'parent',
    displayName: 'Pat',
    email: 'pat@example.test',
    now: 1,
  });
  avaId = await createUser(env.DB, {
    role: 'kid',
    displayName: 'Ava',
    email: 'ava@example.test',
    now: 1,
  });
  benId = await createUser(env.DB, {
    role: 'kid',
    displayName: 'Ben',
    email: 'ben@example.test',
    now: 1,
  });
});

describe('requesting a reward', () => {
  it('reserves the price and leaves the balance alone', async () => {
    await fund(avaId, 500);
    const rewardId = await reward(200, [avaId]);
    const r = await ask(avaId, rewardId);
    expect(r).toMatchObject({ ok: true, replay: false });
    expect(await money(avaId)).toEqual({ balance: 500, reserved: 200 });
  });

  it('refuses when available money (balance minus reserved) is below the price', async () => {
    await fund(avaId, 300);
    const rewardId = await reward(200, [avaId], 5);
    await askOk(avaId, rewardId);
    // 300 - 200 reserved = 100 available, below the 200 price.
    expect(await ask(avaId, rewardId)).toEqual({ ok: false, reason: 'insufficient' });
    expect(await money(avaId)).toEqual({ balance: 300, reserved: 200 });
  });

  it('allows spending exactly all the available money', async () => {
    await fund(avaId, 200);
    const rewardId = await reward(200, [avaId]);
    expect((await ask(avaId, rewardId)).ok).toBe(true);
  });

  it('cannot double-spend: two simultaneous taps reserve only once', async () => {
    await fund(avaId, 200);
    const rewardId = await reward(200, [avaId], 5);
    const [a, b] = await Promise.all([ask(avaId, rewardId), ask(avaId, rewardId)]);
    expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
    expect(await money(avaId)).toEqual({ balance: 200, reserved: 200 });
  });

  it('applies a retry with the same clientId once and calls it a replay', async () => {
    await fund(avaId, 1000);
    const rewardId = await reward(200, [avaId], 5);
    const first = await ask(avaId, rewardId, 'same-tap');
    const second = await ask(avaId, rewardId, 'same-tap');
    expect(first).toMatchObject({ ok: true, replay: false });
    expect(second).toMatchObject({ ok: true, replay: true });
    if (first.ok && second.ok) expect(second.redemptionId).toBe(first.redemptionId);
    expect(await money(avaId)).toEqual({ balance: 1000, reserved: 200 });
  });

  it('returns client_id_conflict when another kid or reward reuses a clientId', async () => {
    await fund(avaId, 1000);
    await fund(benId, 1000);
    const rewardA = await reward(200, [avaId, benId], 5, 'Reward A');
    const rewardB = await reward(200, [avaId], 5, 'Reward B');
    await ask(avaId, rewardA, 'shared');
    expect(await ask(benId, rewardA, 'shared')).toEqual({
      ok: false,
      reason: 'client_id_conflict',
    });
    expect(await ask(avaId, rewardB, 'shared')).toEqual({
      ok: false,
      reason: 'client_id_conflict',
    });
  });

  it('refuses a reward that is archived, missing or not offered to the kid', async () => {
    await fund(avaId, 1000);
    const forBen = await reward(100, [benId]);
    expect(await ask(avaId, forBen)).toEqual({ ok: false, reason: 'not_found' });
    expect(await ask(avaId, 999999)).toEqual({ ok: false, reason: 'not_found' });
    const archived = await reward(100, [avaId], 1, 'Old');
    await env.DB.prepare('UPDATE rewards SET archived = 1 WHERE id = ?').bind(archived).run();
    expect(await ask(avaId, archived)).toEqual({ ok: false, reason: 'not_found' });
  });

  it('refuses while the kid shop is closed, and works again when reopened', async () => {
    await fund(avaId, 1000);
    const rewardId = await reward(100, [avaId, benId], 5);
    await setKidShopOpen(env.DB, avaId, false);
    expect(await ask(avaId, rewardId)).toEqual({ ok: false, reason: 'shop_closed' });
    // The sibling's shop is separate (ADR 0011).
    await fund(benId, 1000);
    expect((await ask(benId, rewardId)).ok).toBe(true);
    await setKidShopOpen(env.DB, avaId, true);
    expect((await ask(avaId, rewardId)).ok).toBe(true);
  });

  it('refuses a parent id or a deactivated kid', async () => {
    const rewardId = await reward(100, [avaId]);
    expect((await ask(parentId, rewardId)).ok).toBe(false);
    await fund(avaId, 1000);
    await env.DB.prepare('UPDATE users SET active = 0 WHERE id = ?').bind(avaId).run();
    expect((await ask(avaId, rewardId)).ok).toBe(false);
  });

  it('records who acted when a parent buys for the kid', async () => {
    await fund(avaId, 500);
    const rewardId = await reward(100, [avaId]);
    await requestRedemption(env.DB, {
      kidId: avaId,
      rewardId,
      clientId: newClientId(),
      comment: 'for movie night',
      now: NOW,
      requestedBy: parentId,
    });
    const [item] = await listPendingRedemptions(env.DB, avaId);
    expect(item).toMatchObject({
      requestedByName: 'Pat',
      kidComment: 'for movie night',
      kidName: 'Ava',
    });
  });
});

describe('the daily limit', () => {
  it('stops a second purchase on the same New York day and resets the next day', async () => {
    await fund(avaId, 1000);
    const rewardId = await reward(100, [avaId], 1);
    await askOk(avaId, rewardId);
    expect(await ask(avaId, rewardId)).toEqual({ ok: false, reason: 'limit_reached' });
    expect((await ask(avaId, rewardId, newClientId(), TOMORROW)).ok).toBe(true);
  });

  it('allows as many purchases as the limit says', async () => {
    await fund(avaId, 1000);
    const rewardId = await reward(100, [avaId], 2);
    await askOk(avaId, rewardId);
    await askOk(avaId, rewardId);
    expect(await ask(avaId, rewardId)).toEqual({ ok: false, reason: 'limit_reached' });
  });

  it('frees the slot when a request is refused or cancelled', async () => {
    await fund(avaId, 1000);
    const rewardId = await reward(100, [avaId], 1);
    const first = await askOk(avaId, rewardId);
    await rejectRedemption(env.DB, {
      redemptionId: first,
      reviewerId: parentId,
      comment: null,
      now: NOW,
    });
    const second = await askOk(avaId, rewardId);
    await cancelRedemption(env.DB, { redemptionId: second, kidId: avaId, now: NOW });
    expect((await ask(avaId, rewardId)).ok).toBe(true);
  });

  it('counts an approved purchase against the limit', async () => {
    await fund(avaId, 1000);
    const rewardId = await reward(100, [avaId], 1);
    const id = await askOk(avaId, rewardId);
    await approveRedemption(env.DB, {
      redemptionId: id,
      reviewerId: parentId,
      comment: null,
      now: NOW,
    });
    expect(await ask(avaId, rewardId)).toEqual({ ok: false, reason: 'limit_reached' });
  });

  it('counts per kid: a sibling buying does not use up my limit', async () => {
    await fund(avaId, 1000);
    await fund(benId, 1000);
    const rewardId = await reward(100, [avaId, benId], 1);
    await askOk(benId, rewardId);
    expect((await ask(avaId, rewardId)).ok).toBe(true);
  });
});

describe('approving', () => {
  it('writes one negative ledger row, frees the reservation and keeps I1', async () => {
    await fund(avaId, 500);
    const rewardId = await reward(200, [avaId]);
    const id = await askOk(avaId, rewardId);
    const result = await approveRedemption(env.DB, {
      redemptionId: id,
      reviewerId: parentId,
      comment: 'Enjoy',
      now: NOW,
    });
    expect(result).toEqual({ ok: true, kidId: avaId, costCents: 200 });
    expect(await money(avaId)).toEqual({ balance: 300, reserved: 0 });
    expect(await ledgerTotal(avaId)).toBe(300);
    const row = await env.DB.prepare(
      `SELECT delta_cents, type, ref_type, ref_id, actor_id FROM point_ledger
       WHERE type = 'redemption'`,
    ).first();
    expect(row).toMatchObject({
      delta_cents: -200,
      type: 'redemption',
      ref_type: 'reward_redemption',
      ref_id: id,
      actor_id: parentId,
    });
  });

  it('pays once when approved twice, even at the same time', async () => {
    await fund(avaId, 500);
    const rewardId = await reward(200, [avaId]);
    const id = await askOk(avaId, rewardId);
    const input = { redemptionId: id, reviewerId: parentId, comment: null, now: NOW };
    const [a, b] = await Promise.all([
      approveRedemption(env.DB, input),
      approveRedemption(env.DB, input),
    ]);
    expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);
    expect(await money(avaId)).toEqual({ balance: 300, reserved: 0 });
    const count = await env.DB.prepare(
      "SELECT COUNT(*) AS c FROM point_ledger WHERE type = 'redemption'",
    ).first<{ c: number }>();
    expect(count?.c).toBe(1);
  });

  it('takes the price from request time, not the reward price now', async () => {
    await fund(avaId, 500);
    const rewardId = await reward(200, [avaId]);
    const id = await askOk(avaId, rewardId);
    await env.DB.prepare('UPDATE rewards SET price_cents = 450 WHERE id = ?').bind(rewardId).run();
    const result = await approveRedemption(env.DB, {
      redemptionId: id,
      reviewerId: parentId,
      comment: null,
      now: NOW,
    });
    expect(result).toEqual({ ok: true, kidId: avaId, costCents: 200 });
    expect((await money(avaId)).balance).toBe(300);
  });

  it('is blocked when the balance no longer covers the price, and stays pending', async () => {
    await fund(avaId, 300);
    const rewardId = await reward(200, [avaId]);
    const id = await askOk(avaId, rewardId);
    // A parent takes money away after the request was made.
    await fund(avaId, -250);
    const result = await approveRedemption(env.DB, {
      redemptionId: id,
      reviewerId: parentId,
      comment: null,
      now: NOW,
    });
    expect(result).toEqual({ ok: false, reason: 'insufficient' });
    // Still waiting, still reserved, nothing debited.
    expect(await money(avaId)).toEqual({ balance: 50, reserved: 200 });
    expect(await listPendingRedemptions(env.DB, avaId)).toHaveLength(1);
    // The parent can still refuse it, which releases the reservation.
    await rejectRedemption(env.DB, {
      redemptionId: id,
      reviewerId: parentId,
      comment: null,
      now: NOW,
    });
    expect(await money(avaId)).toEqual({ balance: 50, reserved: 0 });
  });

  it('refuses an unknown id and a request that is already decided', async () => {
    await fund(avaId, 500);
    const rewardId = await reward(100, [avaId], 5);
    const id = await askOk(avaId, rewardId);
    const input = { redemptionId: id, reviewerId: parentId, comment: null, now: NOW };
    await approveRedemption(env.DB, input);
    expect(await approveRedemption(env.DB, input)).toEqual({ ok: false, reason: 'not_pending' });
    expect(await rejectRedemption(env.DB, input)).toEqual({ ok: false, reason: 'not_pending' });
    expect(await approveRedemption(env.DB, { ...input, redemptionId: 999999 })).toEqual({
      ok: false,
      reason: 'not_found',
    });
  });
});

describe('refusing and cancelling', () => {
  it('refuse releases the reservation and writes no ledger row', async () => {
    await fund(avaId, 500);
    const rewardId = await reward(200, [avaId]);
    const id = await askOk(avaId, rewardId);
    const result = await rejectRedemption(env.DB, {
      redemptionId: id,
      reviewerId: parentId,
      comment: 'Not today',
      now: NOW,
    });
    expect(result).toEqual({ ok: true });
    expect(await money(avaId)).toEqual({ balance: 500, reserved: 0 });
    const count = await env.DB.prepare(
      "SELECT COUNT(*) AS c FROM point_ledger WHERE type = 'redemption'",
    ).first<{ c: number }>();
    expect(count?.c).toBe(0);
    const [item] = await listKidRedemptions(env.DB, avaId, NOW);
    expect(item).toMatchObject({ status: 'rejected', reviewComment: 'Not today' });
  });

  it('cancel releases the reservation, and only works while pending', async () => {
    await fund(avaId, 500);
    const rewardId = await reward(200, [avaId], 5);
    const id = await askOk(avaId, rewardId);
    expect(await cancelRedemption(env.DB, { redemptionId: id, kidId: avaId, now: NOW })).toEqual({
      ok: true,
    });
    expect(await money(avaId)).toEqual({ balance: 500, reserved: 0 });
    expect(await cancelRedemption(env.DB, { redemptionId: id, kidId: avaId, now: NOW })).toEqual({
      ok: false,
      reason: 'not_pending',
    });
    // A cancelled request is not a decision, so it is not on the kid's history.
    expect(await listKidRedemptions(env.DB, avaId, NOW)).toHaveLength(0);
  });

  it('cannot cancel once a parent has approved it', async () => {
    await fund(avaId, 500);
    const rewardId = await reward(200, [avaId]);
    const id = await askOk(avaId, rewardId);
    await approveRedemption(env.DB, {
      redemptionId: id,
      reviewerId: parentId,
      comment: null,
      now: NOW,
    });
    expect(await cancelRedemption(env.DB, { redemptionId: id, kidId: avaId, now: NOW })).toEqual({
      ok: false,
      reason: 'not_pending',
    });
    expect((await money(avaId)).balance).toBe(300);
  });

  it('one kid cannot cancel a sibling request: it looks like a made-up id', async () => {
    await fund(avaId, 500);
    const rewardId = await reward(200, [avaId]);
    const id = await askOk(avaId, rewardId);
    expect(await cancelRedemption(env.DB, { redemptionId: id, kidId: benId, now: NOW })).toEqual({
      ok: false,
      reason: 'not_found',
    });
    expect(await money(avaId)).toEqual({ balance: 500, reserved: 200 });
  });
});

describe('listing', () => {
  it('lists pending requests oldest first, for one kid or for everyone', async () => {
    await fund(avaId, 1000);
    await fund(benId, 1000);
    const rewardId = await reward(100, [avaId, benId], 5, 'Movie');
    await askOk(avaId, rewardId, new Date('2026-11-28T15:00:00Z'));
    await askOk(benId, rewardId, new Date('2026-11-28T16:00:00Z'));
    const all = await listPendingRedemptions(env.DB);
    expect(all.map((i) => i.kidName)).toEqual(['Ava', 'Ben']);
    expect((await listPendingRedemptions(env.DB, benId)).map((i) => i.kidName)).toEqual(['Ben']);
    expect(all[0]).toMatchObject({ rewardTitle: 'Movie', costCents: 100, requestedByName: null });
  });

  it('shows a kid only their own purchases, waiting first, then decided in the last 30 days', async () => {
    await fund(avaId, 1000);
    await fund(benId, 1000);
    const rewardId = await reward(100, [avaId, benId], 5);
    const decided = await askOk(avaId, rewardId);
    await approveRedemption(env.DB, {
      redemptionId: decided,
      reviewerId: parentId,
      comment: null,
      now: NOW,
    });
    await askOk(avaId, rewardId);
    await askOk(benId, rewardId);
    const items = await listKidRedemptions(env.DB, avaId, NOW);
    expect(items.map((i) => i.status)).toEqual(['pending', 'approved']);
    // A decision older than 30 days drops off the list.
    const later = new Date(NOW.getTime() + 31 * 24 * 60 * 60 * 1000);
    expect((await listKidRedemptions(env.DB, avaId, later)).map((i) => i.status)).toEqual([
      'pending',
    ]);
  });
});

describe('invariants', () => {
  it('keeps I1 and I2 after any mix of requests and decisions', async () => {
    await fund(avaId, 1000);
    const rewardId = await reward(100, [avaId], 10);
    const ids: number[] = [];
    for (let i = 0; i < 5; i++) ids.push(await askOk(avaId, rewardId));
    const decide = { reviewerId: parentId, comment: null, now: NOW };
    await approveRedemption(env.DB, { redemptionId: ids[0] ?? 0, ...decide });
    await rejectRedemption(env.DB, { redemptionId: ids[1] ?? 0, ...decide });
    await cancelRedemption(env.DB, { redemptionId: ids[2] ?? 0, kidId: avaId, now: NOW });
    const m = await money(avaId);
    expect(m.balance).toBe(await ledgerTotal(avaId));
    const pending = await env.DB.prepare(
      `SELECT COALESCE(SUM(cost_cents_snapshot), 0) AS c FROM reward_redemptions
       WHERE kid_id = ? AND status = 'pending'`,
    )
      .bind(avaId)
      .first<{ c: number }>();
    expect(m.reserved).toBe(pending?.c);
    // Available money never went below zero.
    expect(m.balance - m.reserved).toBeGreaterThanOrEqual(0);
  });
});
