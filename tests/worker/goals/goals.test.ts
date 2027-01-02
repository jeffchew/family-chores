// End-to-end tests for kid savings goals (ADR 0041, spec section 5.15). Permanent.
//
// Why this exists: proves goal validation (date range, caps, names), the one-active-goal rule,
// idempotent create, both goal kinds (amount and reward, including a reward whose price changes or
// that leaves the shop), what counts toward a goal, the "ready to buy" and "bought" reads, the
// complete / cancel rules, sibling isolation (ADR 0003), parent View-as-kid attribution (ADR 0022),
// and that a goal never writes a ledger row (invariants I1 to I7 stay untouched).
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { addDays, localDate } from '../../../src/worker/domain/recurrence';
import { adjustKidMoney } from '../../../src/worker/repositories/adjustments';
import { getKidGoalPayload, type KidGoalPayload } from '../../../src/worker/repositories/goals';
import { buyInvestment, cancelInvestment } from '../../../src/worker/repositories/investments';
import { approveRedemption, requestRedemption } from '../../../src/worker/repositories/redemptions';
import { createReward } from '../../../src/worker/repositories/rewards';
import { depositToSavings } from '../../../src/worker/repositories/savings';
import { nyMidnightEpoch } from '../../../src/worker/domain/savings';
import { call, resetAuthTables, signedIn, type Caller } from '../../helpers';

let parent: Caller;
let ava: Caller;
let ben: Caller;
let seq = 0;

// A New York calendar date `n` days from today.
const day = (n: number): string => addDays(localDate(new Date()), n);
const nextId = (prefix: string): string => `${prefix}-${String((seq += 1)).padStart(6, '0')}`;

/** Credits a kid's Spendable cleanly through a parent adjustment so invariant I1 holds. */
async function fundKid(kidId: number, amountCents: number): Promise<void> {
  await adjustKidMoney(env.DB, {
    kidId,
    deltaCents: amountCents,
    reason: 'Allowance',
    note: null,
    category: null,
    clientId: nextId('fund'),
    actorId: parent.id,
    now: new Date(),
  });
}

/** Moves Spendable into Savings through the real deposit route. */
async function deposit(who: Caller, amountCents: number): Promise<void> {
  const res = await call('POST', '/api/me/savings/deposit', {
    as: who,
    body: { amountCents, clientId: nextId('dep') },
  });
  expect(res.status).toBe(201);
}

async function makeReward(
  priceCents: number,
  kidIds: number[],
  title = 'Lego set',
): Promise<number> {
  return createReward(env.DB, {
    title,
    description: '',
    priceCents,
    dailyLimit: 1,
    icon: 'game-console',
    kidIds,
    now: Math.floor(Date.now() / 1000),
  });
}

async function getGoal(who: Caller): Promise<KidGoalPayload> {
  const res = await call('GET', '/api/me/goal', { as: who });
  expect(res.status).toBe(200);
  return (await res.json()) as KidGoalPayload;
}

function amountBody(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    kind: 'amount',
    title: 'New bike',
    targetCents: 20_000,
    targetDate: day(60),
    clientId: nextId('goal'),
    ...over,
  };
}

async function ledgerCounts(): Promise<{ points: number; savings: number }> {
  const points = await env.DB.prepare('SELECT COUNT(*) AS n FROM point_ledger').first<{
    n: number;
  }>();
  const savings = await env.DB.prepare('SELECT COUNT(*) AS n FROM savings_ledger').first<{
    n: number;
  }>();
  return { points: points!.n, savings: savings!.n };
}

beforeEach(async () => {
  await resetAuthTables();
  parent = await signedIn('parent', 'Pat');
  ava = await signedIn('kid', 'Ava');
  ben = await signedIn('kid', 'Ben');
});

describe('amount goals', () => {
  it('has no goal until one is set', async () => {
    const payload = await getGoal(ava);
    expect(payload.goal).toBeNull();
    expect(payload.recent).toEqual([]);
    expect(payload.countedCents).toBe(0);
  });

  it('sets an amount goal and reads it back', async () => {
    const res = await call('POST', '/api/me/goal', { as: ava, body: amountBody() });
    expect(res.status).toBe(201);
    const created = (await res.json()) as { id: number; replay: boolean };
    expect(created.replay).toBe(false);

    const { goal } = await getGoal(ava);
    expect(goal).toMatchObject({
      id: created.id,
      kind: 'amount',
      title: 'New bike',
      targetCents: 20_000,
      targetDate: day(60),
      createdBy: ava.id,
      reached: false,
      readyToBuy: false,
      purchase: 'none',
      reward: null,
    });
  });

  it('names an unnamed goal "Savings goal"', async () => {
    for (const title of [undefined, null, '', '   ']) {
      await call('POST', '/api/me/goal', {
        as: ava,
        body: amountBody({ title, clientId: nextId('goal') }),
      });
      const { goal } = await getGoal(ava);
      expect(goal?.title).toBe('Savings goal');
      const cancel = await call('POST', `/api/me/goal/${goal!.id}/cancel`, { as: ava });
      expect(cancel.status).toBe(200);
    }
  });

  it('counts Savings plus Time Vaults, never Spendable', async () => {
    await fundKid(ava.id, 5000);
    await call('POST', '/api/me/goal', { as: ava, body: amountBody() });
    expect((await getGoal(ava)).countedCents).toBe(0);

    await deposit(ava, 1500);
    const vault = await call('POST', '/api/me/investments', {
      as: ava,
      body: { principalCents: 500, durationDays: 14, clientId: nextId('inv') },
    });
    expect(vault.status).toBe(201);
    const { id } = (await vault.json()) as { id: number };

    let payload = await getGoal(ava);
    expect(payload).toMatchObject({ savingsCents: 1500, vaultsCents: 500, countedCents: 2000 });

    // A matured vault counts at its payout (principal plus bonus).
    const past = Math.floor(Date.now() / 1000) - 60;
    await env.DB.prepare(
      'UPDATE investments SET created_at = ? - 14 * 86400, matures_at = ? WHERE id = ?',
    )
      .bind(past, past, id)
      .run();
    payload = await getGoal(ava);
    expect(payload).toMatchObject({ vaultsCents: 520, countedCents: 2020 });
    // The remaining Spendable ($30.00) is not counted.
    expect(payload.availableCents).toBe(3000);
  });

  it('refuses invalid bodies with 400', async () => {
    const bad: Record<string, unknown>[] = [
      { targetDate: day(0) }, // today is not allowed, the date starts tomorrow
      { targetDate: day(-3) },
      { targetDate: day(1096) }, // more than 3 years out
      { targetDate: '2026-02-31' }, // not a real date
      { targetDate: 'soon' },
      { targetCents: 99 }, // under $1.00
      { targetCents: 1_000_001 }, // over $10,000.00
      { targetCents: 1500.5 },
      { targetCents: '2000' },
      { clientId: 'short' },
      { kind: 'savings' },
      { title: 'x'.repeat(41) },
      { title: 'tab\there' },
      { title: 7 },
    ];
    for (const over of bad) {
      const res = await call('POST', '/api/me/goal', { as: ava, body: amountBody(over) });
      expect(res.status, JSON.stringify(over)).toBe(400);
    }
    expect((await getGoal(ava)).goal).toBeNull();
  });

  it('accepts the boundary values', async () => {
    const res = await call('POST', '/api/me/goal', {
      as: ava,
      body: amountBody({ targetCents: 100, targetDate: day(1), title: 'x'.repeat(40) }),
    });
    expect(res.status).toBe(201);
    await call('POST', `/api/me/goal/${(await getGoal(ava)).goal!.id}/cancel`, { as: ava });
    const far = await call('POST', '/api/me/goal', {
      as: ava,
      body: amountBody({ targetCents: 1_000_000, targetDate: day(1095) }),
    });
    expect(far.status).toBe(201);
  });

  it('allows only one active goal at a time', async () => {
    expect((await call('POST', '/api/me/goal', { as: ava, body: amountBody() })).status).toBe(201);
    const second = await call('POST', '/api/me/goal', { as: ava, body: amountBody() });
    expect(second.status).toBe(409);
    expect(await second.json()).toEqual({ error: 'goal_exists' });

    const { goal } = await getGoal(ava);
    await call('POST', `/api/me/goal/${goal!.id}/cancel`, { as: ava });
    expect((await call('POST', '/api/me/goal', { as: ava, body: amountBody() })).status).toBe(201);
  });

  it('is idempotent on clientId and rejects a reused id with different details', async () => {
    const body = amountBody();
    const first = await call('POST', '/api/me/goal', { as: ava, body });
    const again = await call('POST', '/api/me/goal', { as: ava, body });
    expect(first.status).toBe(201);
    expect(again.status).toBe(200);
    const a = (await first.json()) as { id: number };
    const b = (await again.json()) as { id: number; replay: boolean };
    expect(b).toEqual({ id: a.id, replay: true });

    const conflict = await call('POST', '/api/me/goal', {
      as: ava,
      body: { ...body, targetCents: 30_000 },
    });
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toEqual({ error: 'client_id_conflict' });

    // A sibling reusing the id gets a conflict and learns nothing about Ava's goal.
    const sibling = await call('POST', '/api/me/goal', { as: ben, body });
    expect(sibling.status).toBe(409);
    expect(await sibling.json()).toEqual({ error: 'client_id_conflict' });
    expect((await getGoal(ben)).goal).toBeNull();

    const rows = await env.DB.prepare('SELECT COUNT(*) AS n FROM savings_goals').first<{
      n: number;
    }>();
    expect(rows!.n).toBe(1);
  });

  it('edits name, target and date of an amount goal', async () => {
    const { id } = (await (
      await call('POST', '/api/me/goal', { as: ava, body: amountBody() })
    ).json()) as { id: number };

    const res = await call('PATCH', `/api/me/goal/${id}`, {
      as: ava,
      body: { title: 'Scooter', targetCents: 9000, targetDate: day(90) },
    });
    expect(res.status).toBe(200);
    expect((await getGoal(ava)).goal).toMatchObject({
      title: 'Scooter',
      targetCents: 9000,
      targetDate: day(90),
    });

    // One field at a time leaves the rest alone.
    await call('PATCH', `/api/me/goal/${id}`, { as: ava, body: { targetDate: day(30) } });
    expect((await getGoal(ava)).goal).toMatchObject({ title: 'Scooter', targetCents: 9000 });

    for (const body of [{}, { targetDate: day(0) }, { targetCents: 50 }, { title: '' }]) {
      const bad = await call('PATCH', `/api/me/goal/${id}`, { as: ava, body });
      expect(bad.status, JSON.stringify(body)).toBe(400);
    }
  });
});

describe('reward goals', () => {
  it('uses the reward title and its live price as the target', async () => {
    const rewardId = await makeReward(2000, [ava.id]);
    const res = await call('POST', '/api/me/goal', {
      as: ava,
      body: { kind: 'reward', rewardId, targetDate: day(45), clientId: nextId('goal') },
    });
    expect(res.status).toBe(201);

    const { goal } = await getGoal(ava);
    expect(goal).toMatchObject({
      kind: 'reward',
      title: 'Lego set',
      targetCents: 2000,
      reward: {
        id: rewardId,
        title: 'Lego set',
        priceCents: 2000,
        icon: 'game-console',
        offered: true,
      },
    });

    // A parent raises the price: the goal follows it.
    await env.DB.prepare('UPDATE rewards SET price_cents = 3000 WHERE id = ?').bind(rewardId).run();
    expect((await getGoal(ava)).goal?.targetCents).toBe(3000);

    // The reward leaves the shop: the goal keeps the price it stored when it was set.
    await env.DB.prepare('UPDATE rewards SET archived = 1 WHERE id = ?').bind(rewardId).run();
    expect((await getGoal(ava)).goal).toMatchObject({
      targetCents: 2000,
      reward: { offered: false },
    });
  });

  it('falls back to the stored price when the reward is no longer offered to the kid', async () => {
    const rewardId = await makeReward(2000, [ava.id]);
    await call('POST', '/api/me/goal', {
      as: ava,
      body: { kind: 'reward', rewardId, targetDate: day(45), clientId: nextId('goal') },
    });
    await env.DB.prepare('DELETE FROM reward_kids WHERE reward_id = ?').bind(rewardId).run();
    await env.DB.prepare('UPDATE rewards SET price_cents = 9000 WHERE id = ?').bind(rewardId).run();
    expect((await getGoal(ava)).goal).toMatchObject({
      targetCents: 2000,
      reward: { offered: false },
    });
  });

  it('refuses a reward that is not offered, archived, unknown, or over $10,000', async () => {
    const siblingOnly = await makeReward(2000, [ben.id], 'Ben only');
    const archived = await makeReward(2000, [ava.id], 'Old toy');
    await env.DB.prepare('UPDATE rewards SET archived = 1 WHERE id = ?').bind(archived).run();
    const huge = await makeReward(1_000_001, [ava.id], 'Pony');

    for (const rewardId of [siblingOnly, archived, huge, 999_999]) {
      const res = await call('POST', '/api/me/goal', {
        as: ava,
        body: { kind: 'reward', rewardId, targetDate: day(45), clientId: nextId('goal') },
      });
      expect(res.status, `reward ${rewardId}`).toBe(409);
      expect(await res.json()).toEqual({ error: 'reward_unavailable' });
    }
    expect((await getGoal(ava)).goal).toBeNull();

    const missingId = await call('POST', '/api/me/goal', {
      as: ava,
      body: { kind: 'reward', targetDate: day(45), clientId: nextId('goal') },
    });
    expect(missingId.status).toBe(400);
  });

  it('lets only the date be edited', async () => {
    const rewardId = await makeReward(2000, [ava.id]);
    const { id } = (await (
      await call('POST', '/api/me/goal', {
        as: ava,
        body: { kind: 'reward', rewardId, targetDate: day(45), clientId: nextId('goal') },
      })
    ).json()) as { id: number };

    for (const body of [
      { title: 'Other' },
      { targetCents: 500 },
      { title: 'Other', targetDate: day(50) },
    ]) {
      const res = await call('PATCH', `/api/me/goal/${id}`, { as: ava, body });
      expect(res.status, JSON.stringify(body)).toBe(400);
    }
    const ok = await call('PATCH', `/api/me/goal/${id}`, {
      as: ava,
      body: { targetDate: day(80) },
    });
    expect(ok.status).toBe(200);
    expect((await getGoal(ava)).goal).toMatchObject({ title: 'Lego set', targetDate: day(80) });
  });

  it('reads "ready to buy" across Savings and Spendable, then waiting, then bought', async () => {
    const rewardId = await makeReward(2000, [ava.id]);
    await fundKid(ava.id, 2000);
    await call('POST', '/api/me/goal', {
      as: ava,
      body: { kind: 'reward', rewardId, targetDate: day(45), clientId: nextId('goal') },
    });
    // All $20.00 is Spendable: not reached (Spendable does not count) but ready to buy.
    expect((await getGoal(ava)).goal).toMatchObject({ reached: false, readyToBuy: true });

    // Move $8.00 to Savings: still ready to buy ($8 + $12).
    await deposit(ava, 800);
    expect((await getGoal(ava)).goal).toMatchObject({
      reached: false,
      readyToBuy: true,
      purchase: 'none',
    });

    // Completing is refused: not reached and not bought.
    const goalId = (await getGoal(ava)).goal!.id;
    const early = await call('POST', `/api/me/goal/${goalId}/complete`, { as: ava });
    expect(early.status).toBe(409);
    expect(await early.json()).toEqual({ error: 'not_reached' });

    // Withdraw to Spendable and request the reward through the normal shop.
    const withdraw = await call('POST', '/api/me/savings/withdraw', {
      as: ava,
      body: { amountCents: 800, clientId: nextId('wd') },
    });
    expect(withdraw.status).toBe(201);
    const req = await requestRedemption(env.DB, {
      kidId: ava.id,
      rewardId,
      clientId: nextId('red'),
      comment: null,
      now: new Date(),
    });
    expect(req.ok).toBe(true);
    if (!req.ok) return;
    expect((await getGoal(ava)).goal).toMatchObject({ purchase: 'pending', readyToBuy: false });

    // A parent approves: the goal reads as bought, and Done completes it even though Savings is empty.
    const approved = await approveRedemption(env.DB, {
      redemptionId: req.redemptionId,
      reviewerId: parent.id,
      comment: null,
      now: new Date(),
    });
    expect(approved.ok).toBe(true);
    const bought = (await getGoal(ava)).goal;
    expect(bought).toMatchObject({ purchase: 'approved', reached: false, readyToBuy: false });
    const done = await call('POST', `/api/me/goal/${goalId}/complete`, { as: ava });
    expect(done.status).toBe(200);
  });

  it('ignores purchases made before the goal was set', async () => {
    const rewardId = await makeReward(500, [ava.id]);
    await fundKid(ava.id, 1000);
    const req = await requestRedemption(env.DB, {
      kidId: ava.id,
      rewardId,
      clientId: nextId('red'),
      comment: null,
      now: new Date(Date.now() - 3 * 86_400_000),
    });
    expect(req.ok).toBe(true);
    if (req.ok) {
      await approveRedemption(env.DB, {
        redemptionId: req.redemptionId,
        reviewerId: parent.id,
        comment: null,
        now: new Date(Date.now() - 3 * 86_400_000),
      });
    }
    // The request is older than the goal, so it does not count as buying for it.
    await call('POST', '/api/me/goal', {
      as: ava,
      body: { kind: 'reward', rewardId, targetDate: day(45), clientId: nextId('goal') },
    });
    expect((await getGoal(ava)).goal?.purchase).toBe('none');
  });
});

describe('completing and cancelling', () => {
  it('completes a reached goal once and lists it in recent goals', async () => {
    await fundKid(ava.id, 3000);
    const { id } = (await (
      await call('POST', '/api/me/goal', { as: ava, body: amountBody({ targetCents: 2500 }) })
    ).json()) as { id: number };

    const early = await call('POST', `/api/me/goal/${id}/complete`, { as: ava });
    expect(early.status).toBe(409);
    expect(await early.json()).toEqual({ error: 'not_reached' });

    await deposit(ava, 2500);
    expect((await getGoal(ava)).goal?.reached).toBe(true);

    const done = await call('POST', `/api/me/goal/${id}/complete`, { as: ava });
    expect(done.status).toBe(200);
    const again = await call('POST', `/api/me/goal/${id}/complete`, { as: ava });
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ error: 'not_active' });

    const payload = await getGoal(ava);
    expect(payload.goal).toBeNull();
    expect(payload.recent).toHaveLength(1);
    expect(payload.recent[0]).toMatchObject({ id, status: 'completed', targetCents: 2500 });

    const row = await env.DB.prepare('SELECT resolved_by FROM savings_goals WHERE id = ?')
      .bind(id)
      .first<{ resolved_by: number }>();
    expect(row!.resolved_by).toBe(ava.id);
  });

  it('cancels an active goal and refuses edits afterwards', async () => {
    const { id } = (await (
      await call('POST', '/api/me/goal', { as: ava, body: amountBody() })
    ).json()) as { id: number };
    expect((await call('POST', `/api/me/goal/${id}/cancel`, { as: ava })).status).toBe(200);

    const again = await call('POST', `/api/me/goal/${id}/cancel`, { as: ava });
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ error: 'not_active' });

    const edit = await call('PATCH', `/api/me/goal/${id}`, {
      as: ava,
      body: { targetCents: 5000 },
    });
    expect(edit.status).toBe(409);
    expect((await getGoal(ava)).recent[0]).toMatchObject({ id, status: 'cancelled' });
  });

  it('keeps only the last 5 finished goals', async () => {
    for (let i = 0; i < 7; i += 1) {
      const res = await call('POST', '/api/me/goal', {
        as: ava,
        body: amountBody({ title: `Goal ${i}` }),
      });
      const { id } = (await res.json()) as { id: number };
      await call('POST', `/api/me/goal/${id}/cancel`, { as: ava });
    }
    const { recent } = await getGoal(ava);
    expect(recent).toHaveLength(5);
    expect(recent[0]?.title).toBe('Goal 6');
  });
});

describe('sibling isolation and parent View as kid', () => {
  it("hides a sibling's goal and refuses to touch it", async () => {
    const { id } = (await (
      await call('POST', '/api/me/goal', { as: ava, body: amountBody() })
    ).json()) as { id: number };

    expect((await getGoal(ben)).goal).toBeNull();
    for (const [method, path, body] of [
      ['PATCH', `/api/me/goal/${id}`, { targetCents: 5000 }],
      ['POST', `/api/me/goal/${id}/complete`, undefined],
      ['POST', `/api/me/goal/${id}/cancel`, undefined],
    ] as const) {
      const res = await call(method, path, { as: ben, body });
      expect(res.status, `${method} ${path}`).toBe(404);
    }
    expect((await getGoal(ava)).goal).toMatchObject({ id, targetCents: 20_000 });
    // Ben can still set his own goal alongside Ava's.
    expect((await call('POST', '/api/me/goal', { as: ben, body: amountBody() })).status).toBe(201);
  });

  it('lets a parent read and manage a kid goal, recording the parent as the actor', async () => {
    const created = await call('POST', `/api/admin/kids/${ava.id}/goal`, {
      as: parent,
      body: amountBody(),
    });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: number };

    const read = await call('GET', `/api/admin/kids/${ava.id}/goal`, { as: parent });
    expect(read.status).toBe(200);
    expect(((await read.json()) as KidGoalPayload).goal).toMatchObject({
      id,
      createdBy: parent.id,
    });
    expect((await getGoal(ava)).goal?.id).toBe(id);
    expect((await getGoal(ben)).goal).toBeNull();

    const edit = await call('PATCH', `/api/admin/kids/${ava.id}/goal/${id}`, {
      as: parent,
      body: { targetCents: 25_000 },
    });
    expect(edit.status).toBe(200);

    // The goal id must belong to the kid in the URL.
    const wrongKid = await call('POST', `/api/admin/kids/${ben.id}/goal/${id}/cancel`, {
      as: parent,
    });
    expect(wrongKid.status).toBe(404);

    const cancel = await call('POST', `/api/admin/kids/${ava.id}/goal/${id}/cancel`, {
      as: parent,
    });
    expect(cancel.status).toBe(200);
    const row = await env.DB.prepare('SELECT resolved_by FROM savings_goals WHERE id = ?')
      .bind(id)
      .first<{ resolved_by: number }>();
    expect(row!.resolved_by).toBe(parent.id);
  });

  it('answers 404 for a parent id, an unknown kid, or a deactivated kid on the twin routes', async () => {
    for (const kidId of [parent.id, 999_999]) {
      const get = await call('GET', `/api/admin/kids/${kidId}/goal`, { as: parent });
      expect(get.status).toBe(404);
      const post = await call('POST', `/api/admin/kids/${kidId}/goal`, {
        as: parent,
        body: amountBody(),
      });
      expect(post.status).toBe(404);
    }
    await env.DB.prepare('UPDATE users SET active = 0 WHERE id = ?').bind(ben.id).run();
    const gone = await call('GET', `/api/admin/kids/${ben.id}/goal`, { as: parent });
    expect(gone.status).toBe(404);
    const bad = await call('GET', '/api/admin/kids/abc/goal', { as: parent });
    expect(bad.status).toBe(400);
  });

  it('gives a parent no goal of their own on /api/me/goal', async () => {
    const payload = await getGoal(parent);
    expect(payload.goal).toBeNull();
    const post = await call('POST', '/api/me/goal', { as: parent, body: amountBody() });
    expect(post.status).toBe(404);
  });

  it('requires a session', async () => {
    expect((await call('GET', '/api/me/goal')).status).toBe(401);
    expect((await call('POST', '/api/me/goal', { body: amountBody() })).status).toBe(401);
  });
});

describe('ledger invariants', () => {
  it('never writes a ledger row or changes a balance', async () => {
    await fundKid(ava.id, 5000);
    await deposit(ava, 2000);
    const before = await ledgerCounts();
    const balances = await env.DB.prepare(
      'SELECT balance_cents, reserved_cents, savings_cents FROM users WHERE id = ?',
    )
      .bind(ava.id)
      .first();

    const rewardId = await makeReward(1000, [ava.id]);
    const created = await call('POST', '/api/me/goal', {
      as: ava,
      body: { kind: 'reward', rewardId, targetDate: day(30), clientId: nextId('goal') },
    });
    const { id } = (await created.json()) as { id: number };
    await getGoal(ava);
    await call('PATCH', `/api/me/goal/${id}`, { as: ava, body: { targetDate: day(40) } });
    expect((await call('POST', `/api/me/goal/${id}/complete`, { as: ava })).status).toBe(200);

    expect(await ledgerCounts()).toEqual(before);
    expect(
      await env.DB.prepare(
        'SELECT balance_cents, reserved_cents, savings_cents FROM users WHERE id = ?',
      )
        .bind(ava.id)
        .first(),
    ).toEqual(balances);
  });
});

describe('planner inputs for a kid with no goal', () => {
  it('sends inputs but no forecast on GET /api/me/goal so the dialog can suggest a date', async () => {
    const payload = await getGoal(ava);
    expect(payload.goal).toBeNull();
    expect(payload.forecast).toBeNull();
    expect(payload.plannerInputs).toMatchObject({
      todayYmd: payload.today,
      targetCents: 0,
      targetDate: payload.today,
    });
  });

  it('does the same on the parent twin route', async () => {
    const res = await call('GET', `/api/admin/kids/${ava.id}/goal`, { as: parent });
    expect(res.status).toBe(200);
    const payload = (await res.json()) as KidGoalPayload;
    expect(payload.goal).toBeNull();
    expect(payload.forecast).toBeNull();
    expect(payload.plannerInputs).not.toBeNull();
  });

  it('reflects the kid Savings in the inputs', async () => {
    await fundKid(ava.id, 5000);
    await deposit(ava, 2000);
    const payload = await getGoal(ava);
    expect(payload.plannerInputs?.savingsCents).toBe(2000);
  });

  it('still sends the goal target, inputs and forecast once a goal exists', async () => {
    await call('POST', '/api/me/goal', { as: ava, body: amountBody() });
    const payload = await getGoal(ava);
    expect(payload.goal).not.toBeNull();
    expect(payload.plannerInputs).toMatchObject({ targetCents: 20_000, targetDate: day(60) });
    expect(payload.forecast).not.toBeNull();
  });

  it('writes no ledger row when it builds the inputs', async () => {
    const before = await ledgerCounts();
    await getGoal(ava);
    await call('GET', `/api/admin/kids/${ava.id}/goal`, { as: parent });
    expect(await ledgerCounts()).toEqual(before);
  });

  it('excludes the current incomplete week and buckets completed weeks Mon–Sun', async () => {
    // Anchor on a fixed Wednesday so Monday–Sunday boundaries are deterministic.
    // Completed week: Mon 2026-11-30 .. Sun 2026-12-06. Current week: Mon 2026-12-07 onwards.
    const monLastWeek = new Date((nyMidnightEpoch('2026-11-30') + 10 * 3600) * 1000);
    const sunLastWeek = new Date((nyMidnightEpoch('2026-12-06') + 18 * 3600) * 1000);
    const monThisWeek = new Date((nyMidnightEpoch('2026-12-07') + 9 * 3600) * 1000);
    const wedThisWeek = new Date((nyMidnightEpoch('2026-12-09') + 12 * 3600) * 1000);
    const monNextWeek = new Date((nyMidnightEpoch('2026-12-14') + 9 * 3600) * 1000);

    // Income on Monday ($4) and Sunday ($6) of the same completed Mon–Sun week = $10 in 1 week.
    for (const [amount, at] of [
      [400, monLastWeek],
      [600, sunLastWeek],
    ] as const) {
      await adjustKidMoney(env.DB, {
        kidId: ava.id,
        deltaCents: amount,
        reason: 'Allowance',
        note: null,
        category: null,
        clientId: nextId('fund'),
        actorId: parent.id,
        now: at,
      });
    }

    // Current-week income ($50) and Savings deposit ($30) written days before `wedThisWeek`.
    await adjustKidMoney(env.DB, {
      kidId: ava.id,
      deltaCents: 5000,
      reason: 'Allowance',
      note: null,
      category: null,
      clientId: nextId('fund'),
      actorId: parent.id,
      now: monThisWeek,
    });
    await depositToSavings(env.DB, {
      kidId: ava.id,
      actorId: ava.id,
      amountCents: 3000,
      clientId: nextId('dep'),
      now: monThisWeek,
    });

    // Reading on Wednesday of the same week must exclude Monday's $50 income and $30 deposit
    // even though `created_at < now`, while combining last week's Mon+Sun into 1 active week.
    const midWeek = await getKidGoalPayload(env.DB, ava.id, wedThisWeek, {
      suggestForNewGoal: true,
    });
    expect(midWeek.plannerInputs).toMatchObject({
      activeWeeks: 1,
      incomeCents: 1000,
      savingsCents: 3000,
      baselinePlan: { savingsCents: 0 },
    });

    // Once the next Monday starts, the $50 income and $30 deposit belong to a completed week.
    // Averaged across the 2 active completed weeks, $30 total is $15/week (not $30/week).
    const nextWeek = await getKidGoalPayload(env.DB, ava.id, monNextWeek, {
      suggestForNewGoal: true,
    });
    expect(nextWeek.plannerInputs).toMatchObject({
      activeWeeks: 2,
      incomeCents: 3000, // median of [1000, 5000]
      baselinePlan: { savingsCents: 1500 },
    });
  });

  it('averages sparse vault purchases over active weeks and excludes cancelled vaults', async () => {
    // 4 completed weeks (Nov 9, Nov 16, Nov 23, Nov 30); read on Wed Dec 9.
    const wedDec9 = new Date((nyMidnightEpoch('2026-12-09') + 12 * 3600) * 1000);
    for (const ymd of ['2026-11-09', '2026-11-16', '2026-11-23', '2026-11-30']) {
      await adjustKidMoney(env.DB, {
        kidId: ava.id,
        deltaCents: 2000,
        reason: 'Allowance',
        note: null,
        category: null,
        clientId: nextId('fund'),
        actorId: parent.id,
        now: new Date((nyMidnightEpoch(ymd) + 10 * 3600) * 1000),
      });
    }

    // One $20 active vault bought in week 2, plus one $50 vault bought and cancelled in week 3.
    const wk2 = new Date((nyMidnightEpoch('2026-11-17') + 10 * 3600) * 1000);
    const wk3 = new Date((nyMidnightEpoch('2026-11-24') + 10 * 3600) * 1000);
    const activeBuy = await buyInvestment(env.DB, {
      kidId: ava.id,
      actorId: ava.id,
      principalCents: 2000,
      durationDays: 30,
      clientId: nextId('inv'),
      now: wk2,
    });
    expect(activeBuy.ok).toBe(true);

    const cancelledBuy = await buyInvestment(env.DB, {
      kidId: ava.id,
      actorId: ava.id,
      principalCents: 5000,
      durationDays: 90,
      clientId: nextId('inv'),
      now: wk3,
    });
    expect(cancelledBuy.ok).toBe(true);
    if (cancelledBuy.ok) {
      const cancelRes = await cancelInvestment(env.DB, {
        investmentId: cancelledBuy.investmentId,
        kidId: ava.id,
        actorId: ava.id,
        now: new Date(wk3.getTime() + 3600 * 1000),
      });
      expect(cancelRes.ok).toBe(true);
    }

    const payload = await getKidGoalPayload(env.DB, ava.id, wedDec9, { suggestForNewGoal: true });
    expect(payload.plannerInputs).toMatchObject({
      activeWeeks: 4,
      // $20 active vault / 4 active weeks = $5/week; the cancelled $50 vault is excluded.
      baselinePlan: { vaultCents: 500, vaultTermDays: 30 },
    });
  });

  it('uses per-kid chore value overrides, skips archived templates, and converts vault dates in household TZ', async () => {
    const now = Math.floor(Date.now() / 1000);
    // Repeatable template ($1.00 default), overridden to $4.00 for Ava.
    const activeTpl = await env.DB.prepare(
      `INSERT INTO chore_templates (title, description, value_cents, max_per_period, archived, created_at)
       VALUES ('Yard work', '', 100, 3, 0, ?)`,
    )
      .bind(now)
      .run();
    await env.DB.prepare(
      `INSERT INTO chore_assignments (template_id, kid_id, kind, cadence_json, starts_on, value_cents, archived, created_at)
       VALUES (?, ?, 'recurring', '{"type":"daily"}', '2020-01-01', 400, 0, ?)`,
    )
      .bind(activeTpl.meta.last_row_id, ava.id, now)
      .run();

    // Archived template with unarchived assignment must be excluded.
    const archivedTpl = await env.DB.prepare(
      `INSERT INTO chore_templates (title, description, value_cents, max_per_period, archived, created_at)
       VALUES ('Old chore', '', 900, 3, 1, ?)`,
    )
      .bind(now)
      .run();
    await env.DB.prepare(
      `INSERT INTO chore_assignments (template_id, kid_id, kind, cadence_json, starts_on, archived, created_at)
       VALUES (?, ?, 'recurring', '{"type":"daily"}', '2020-01-01', 0, ?)`,
    )
      .bind(archivedTpl.meta.last_row_id, ava.id, now)
      .run();

    // Active vault maturing at 2026-07-10T04:30:00Z = 00:30 EDT on 2026-07-10 (would be 2026-07-09
    // under a hardcoded UTC-5 offset).
    const edtMidnightPast = Math.floor(Date.UTC(2026, 6, 10, 4, 30, 0) / 1000);
    await env.DB.prepare(
      `INSERT INTO investments
         (kid_id, principal_cents, duration_days, bonus_bps, bonus_cents, maturity_cents,
          funding_source, status, client_id, created_by, created_at, matures_at)
       VALUES (?, 1000, 14, 400, 40, 1040, 'spendable', 'active', ?, ?, ?, ?)`,
    )
      .bind(ava.id, nextId('inv-edt'), ava.id, edtMidnightPast - 14 * 86_400, edtMidnightPast)
      .run();

    const payload = await getKidGoalPayload(env.DB, ava.id, new Date(Date.UTC(2026, 6, 1, 16, 0)), {
      suggestForNewGoal: true,
    });
    expect(payload.plannerInputs?.choreHeadroom).toEqual([
      { title: 'Yard work', valueCents: 400, maxPerPeriod: 3 },
    ]);
    expect(payload.plannerInputs?.choreValueCents).toBe(400);
    expect(payload.plannerInputs?.vaults).toEqual([
      { maturesOn: '2026-07-10', principalCents: 1000, payoutCents: 1040 },
    ]);
  });
});
