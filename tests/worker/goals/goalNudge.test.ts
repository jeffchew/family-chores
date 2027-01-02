// Tests for the weekly goal nudge on kid Home (ADR 0041 section 5a). Permanent.
//
// Why this exists: the Home card shows exactly one of ten states in a fixed order, and its copy
// must never promise something the numbers do not back. The first half pins the pure classifier
// at every boundary. The second half drives the real routes to prove each state is reachable,
// kids never see each other's goal (ADR 0003), a parent gets no goal of their own, the admin twin
// answers for a kid, and a GET never writes a ledger row (invariants I1 to I7 stay untouched).
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  classifyNudge,
  earlyNudgeState,
  leftToSaveCents,
  vaultPayoutDate,
  type NudgeInput,
} from '../../../src/worker/domain/goalNudge';
import type { PlannerVault } from '../../../src/worker/domain/goalPlanner';
import { addDays, localDate } from '../../../src/worker/domain/recurrence';
import { adjustKidMoney } from '../../../src/worker/repositories/adjustments';
import { getGoalNudge, type GoalNudge } from '../../../src/worker/repositories/goalNudge';
import { approveRedemption, requestRedemption } from '../../../src/worker/repositories/redemptions';
import { createReward } from '../../../src/worker/repositories/rewards';
import { depositToSavings } from '../../../src/worker/repositories/savings';
import { call, resetAuthTables, signedIn, type Caller } from '../../helpers';

// A kid part-way through an amount goal, with a pace that fits the usual left-over.
function input(over: Partial<NudgeInput> = {}): NudgeInput {
  return {
    kind: 'amount',
    purchase: 'none',
    reached: false,
    readyToBuy: false,
    availableCents: 1000,
    weeklyNeededCents: 400,
    addedThisWeekCents: 0,
    usualLeftOverCents: 1000,
    activeWeeks: 4,
    ...over,
  };
}

describe('classifyNudge', () => {
  it('shows "bought" and "waiting for a parent" for a reward before anything else', () => {
    expect(classifyNudge(input({ kind: 'reward', purchase: 'approved', reached: true }))).toBe(
      'bought',
    );
    expect(classifyNudge(input({ kind: 'reward', purchase: 'pending', readyToBuy: true }))).toBe(
      'waiting_parent',
    );
  });

  it('tells a reward that is ready to buy from one that waits on a Time Vault', () => {
    expect(classifyNudge(input({ kind: 'reward', readyToBuy: true, reached: true }))).toBe(
      'ready_to_buy',
    );
    expect(classifyNudge(input({ kind: 'reward', readyToBuy: false, reached: true }))).toBe(
      'waiting_vault',
    );
    expect(classifyNudge(input({ kind: 'reward' }))).toBe('save_more');
  });

  it('shows "reached" for an amount goal and ignores the purchase fields', () => {
    expect(classifyNudge(input({ reached: true }))).toBe('reached');
    expect(classifyNudge(input({ purchase: 'approved', readyToBuy: true }))).toBe('save_more');
  });

  it('calls a pace that no deposit can meet too big', () => {
    expect(classifyNudge(input({ weeklyNeededCents: null }))).toBe('too_big');
    expect(classifyNudge(input({ weeklyNeededCents: null, activeWeeks: 0 }))).toBe('too_big');
  });

  it('calls a pace above the usual left-over too big, but only with history to judge by', () => {
    expect(classifyNudge(input({ weeklyNeededCents: 1001 }))).toBe('too_big');
    expect(classifyNudge(input({ weeklyNeededCents: 1000 }))).toBe('save_more');
    expect(classifyNudge(input({ weeklyNeededCents: 1001, activeWeeks: 0 }))).toBe('save_more');
    expect(
      classifyNudge(input({ weeklyNeededCents: 1001, usualLeftOverCents: 0, activeWeeks: 0 })),
    ).toBe('save_more');
  });

  it('is on pace when this week is covered, or when no deposit is needed', () => {
    expect(classifyNudge(input({ addedThisWeekCents: 400 }))).toBe('on_pace');
    expect(classifyNudge(input({ addedThisWeekCents: 900 }))).toBe('on_pace');
    expect(classifyNudge(input({ weeklyNeededCents: 0, availableCents: 0 }))).toBe('on_pace');
    expect(classifyNudge(input({ addedThisWeekCents: 399 }))).toBe('save_more');
  });

  it('asks to save more when there is Spendable, and tells chores when there is none', () => {
    expect(classifyNudge(input({ addedThisWeekCents: 100, availableCents: 1 }))).toBe('save_more');
    expect(classifyNudge(input({ availableCents: 0 }))).toBe('no_spendable');
    expect(classifyNudge(input({ availableCents: 0, addedThisWeekCents: 400 }))).toBe('on_pace');
  });
});

describe('earlyNudgeState', () => {
  it('is null while a goal is still being saved for', () => {
    expect(earlyNudgeState(input())).toBeNull();
    expect(earlyNudgeState(input({ kind: 'reward' }))).toBeNull();
  });

  it('names the states that need no weekly pace', () => {
    expect(earlyNudgeState(input({ reached: true }))).toBe('reached');
    expect(earlyNudgeState(input({ kind: 'reward', purchase: 'approved' }))).toBe('bought');
  });
});

describe('leftToSaveCents', () => {
  it('is the pace minus what was added, never below zero', () => {
    expect(leftToSaveCents(400, 150)).toBe(250);
    expect(leftToSaveCents(400, 400)).toBe(0);
    expect(leftToSaveCents(400, 900)).toBe(0);
    expect(leftToSaveCents(400, -50)).toBe(400);
    expect(leftToSaveCents(0, 0)).toBe(0);
  });
});

describe('vaultPayoutDate', () => {
  const vaults: PlannerVault[] = [
    { maturesOn: '2027-03-10', principalCents: 1000, payoutCents: 1040 },
    { maturesOn: '2027-02-01', principalCents: 500, payoutCents: 510 },
  ];

  it('is the date of the soonest Time Vault that closes the gap', () => {
    expect(vaultPayoutDate(vaults, 0, 400, 900)).toBe('2027-02-01');
    expect(vaultPayoutDate(vaults, 0, 400, 1000)).toBe('2027-03-10');
    expect(vaultPayoutDate(vaults, 500, 0, 510)).toBe('2027-02-01');
  });

  it('is null when Time Vaults cannot close the gap', () => {
    expect(vaultPayoutDate(vaults, 0, 0, 5000)).toBeNull();
    expect(vaultPayoutDate([], 0, 0, 100)).toBeNull();
  });
});

describe('goal nudge routes', () => {
  let parent: Caller;
  let ava: Caller;
  let ben: Caller;
  let seq = 0;

  // A New York calendar date `n` days from today.
  const day = (n: number): string => addDays(localDate(new Date()), n);
  const nextId = (prefix: string): string => `${prefix}-${String((seq += 1)).padStart(6, '0')}`;

  /** Credits a kid's Spendable cleanly through a parent adjustment so invariant I1 holds. */
  async function fundKid(kidId: number, amountCents: number, daysAgo = 0): Promise<void> {
    await adjustKidMoney(env.DB, {
      kidId,
      deltaCents: amountCents,
      reason: 'Allowance',
      note: null,
      category: null,
      clientId: nextId('fund'),
      actorId: parent.id,
      now: new Date(Date.now() - daysAgo * 86_400_000),
    });
  }

  async function deposit(who: Caller, amountCents: number): Promise<void> {
    const res = await call('POST', '/api/me/savings/deposit', {
      as: who,
      body: { amountCents, clientId: nextId('dep') },
    });
    expect(res.status).toBe(201);
  }

  async function makeReward(priceCents: number, kidIds: number[]): Promise<number> {
    return createReward(env.DB, {
      title: 'Lego set',
      description: '',
      priceCents,
      dailyLimit: 1,
      icon: 'game-console',
      kidIds,
      now: Math.floor(Date.now() / 1000),
    });
  }

  async function setAmountGoal(who: Caller, targetCents: number, days = 60): Promise<number> {
    const res = await call('POST', '/api/me/goal', {
      as: who,
      body: {
        kind: 'amount',
        title: 'New bike',
        targetCents,
        targetDate: day(days),
        clientId: nextId('goal'),
      },
    });
    expect(res.status).toBe(201);
    return ((await res.json()) as { id: number }).id;
  }

  async function setRewardGoal(who: Caller, rewardId: number): Promise<number> {
    const res = await call('POST', '/api/me/goal', {
      as: who,
      body: { kind: 'reward', rewardId, targetDate: day(45), clientId: nextId('goal') },
    });
    expect(res.status).toBe(201);
    return ((await res.json()) as { id: number }).id;
  }

  async function nudge(who: Caller): Promise<GoalNudge> {
    const res = await call('GET', '/api/me/goal/nudge', { as: who });
    expect(res.status).toBe(200);
    return (await res.json()) as GoalNudge;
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

  it('has no card until there is a goal, and gives a parent none of their own', async () => {
    expect(await nudge(ava)).toEqual({ state: 'none' });
    expect(await nudge(parent)).toEqual({ state: 'none' });
    expect((await call('GET', '/api/me/goal/nudge')).status).toBe(401);
  });

  it('shows "reached" once Savings covers an amount goal', async () => {
    await fundKid(ava.id, 800);
    await setAmountGoal(ava, 500, 30);
    expect((await nudge(ava)).state).not.toBe('reached');
    await deposit(ava, 500);
    expect(await nudge(ava)).toMatchObject({
      state: 'reached',
      goalKind: 'amount',
      goalTitle: 'New bike',
      targetCents: 500,
    });
  });

  it('asks to save more, suggests the amount left, then is on pace once it is saved', async () => {
    await fundKid(ava.id, 5000);
    const goalId = await setAmountGoal(ava, 20_000);

    const first = await nudge(ava);
    expect(first.state).toBe('save_more');
    expect(first.goalId).toBe(goalId);
    expect(first.weeklyNeededCents).toBeGreaterThan(0);
    expect(first.addedThisWeekCents).toBe(0);
    expect(first.leftToSaveCents).toBe(first.weeklyNeededCents);
    expect(first.suggestedDepositCents).toBe(first.leftToSaveCents);
    expect(first.earlyEstimate).toBe(true);

    await deposit(ava, first.suggestedDepositCents);
    const second = await nudge(ava);
    expect(second.state).toBe('on_pace');
    expect(second.addedThisWeekCents).toBe(first.suggestedDepositCents);
    expect(second.leftToSaveCents).toBe(0);
    expect(second.suggestedDepositCents).toBe(0);
    if (second.extra) expect(second.extra.daysSooner).toBeGreaterThanOrEqual(1);
  });

  it('suggests only what the kid has when the pace is more than the Spendable', async () => {
    // Four past weeks of $20 income, each moved into Savings two days later so it does not sit in
    // Spendable. The usual left-over is then $20 a week, which covers the weekly pace, so the card
    // is not "too big". Savings holds $80 toward a $120 goal, so the pace is a few dollars a week.
    // Only $1 is available today, less than the pace, so the deposit button caps at exactly $1.
    for (const [i, daysAgo] of [35, 28, 21, 14].entries()) {
      await fundKid(ava.id, 2000, daysAgo);
      await depositToSavings(env.DB, {
        kidId: ava.id,
        actorId: ava.id,
        amountCents: 2000,
        clientId: `hist-dep-${i}`,
        now: new Date(Date.now() - (daysAgo - 2) * 86_400_000),
      });
    }
    await fundKid(ava.id, 100);
    await setAmountGoal(ava, 12_000);
    const card = await nudge(ava);
    expect(card.state).toBe('save_more');
    expect(card.leftToSaveCents).toBeGreaterThan(100);
    expect(card.suggestedDepositCents).toBe(100);
  });

  it('points to chores when there is no Spendable left to save', async () => {
    await setAmountGoal(ava, 20_000);
    expect((await nudge(ava)).state).toBe('no_spendable');

    // Everything moved to Savings still leaves some of the weekly pace to go.
    await fundKid(ava.id, 1000);
    await deposit(ava, 1000);
    expect(await nudge(ava)).toMatchObject({
      state: 'no_spendable',
      availableCents: 0,
      addedThisWeekCents: 1000,
    });
  });

  it('reaches no_spendable through getGoalNudge a week later, when nothing was added that week', async () => {
    await setAmountGoal(ava, 5000);
    await fundKid(ava.id, 1000);
    await deposit(ava, 1000);
    const later = new Date(Date.now() + 7 * 86_400_000);
    expect(await getGoalNudge(env.DB, ava.id, later)).toMatchObject({
      state: 'no_spendable',
      addedThisWeekCents: 0,
    });
  });

  it('counts a Time Vault as added this week, and moving money back as taking it away', async () => {
    await fundKid(ava.id, 5000);
    await setAmountGoal(ava, 20_000);
    const vault = await call('POST', '/api/me/investments', {
      as: ava,
      body: { principalCents: 500, durationDays: 14, clientId: nextId('inv') },
    });
    expect(vault.status).toBe(201);
    expect((await nudge(ava)).addedThisWeekCents).toBe(500);

    await deposit(ava, 300);
    expect((await nudge(ava)).addedThisWeekCents).toBe(800);
    const back = await call('POST', '/api/me/savings/withdraw', {
      as: ava,
      body: { amountCents: 300, clientId: nextId('wd') },
    });
    expect(back.status).toBe(201);
    expect((await nudge(ava)).addedThisWeekCents).toBe(500);
  });

  it('calls a pace above what the kid usually has left over too big, given some history', async () => {
    for (const daysAgo of [9, 16, 23]) await fundKid(ava.id, 500, daysAgo);
    await setAmountGoal(ava, 20_000);
    expect(await nudge(ava)).toMatchObject({ state: 'too_big' });
  });

  it('keeps a small goal in reach for a kid with the same history', async () => {
    for (const daysAgo of [9, 16, 23]) await fundKid(ava.id, 500, daysAgo);
    await setAmountGoal(ava, 3000);
    const card = await nudge(ava);
    expect(card.state).toBe('save_more');
    expect(card.weeklyNeededCents).toBeLessThanOrEqual(500);
  });

  it('calls a date with no deposit Monday left too big', async () => {
    await fundKid(ava.id, 5000);
    await setAmountGoal(ava, 1_000_000, 1);
    const card = await nudge(ava);
    // Tomorrow is a Monday only one day in seven. Otherwise there is no Monday to deposit on.
    if (card.weeklyNeededCents === null) expect(card.state).toBe('too_big');
    else expect(card.weeklyNeededCents).toBeGreaterThan(0);
  });

  it('walks a reward goal from ready to buy, to waiting for a parent, to bought', async () => {
    const rewardId = await makeReward(2000, [ava.id]);
    await fundKid(ava.id, 2000);
    const goalId = await setRewardGoal(ava, rewardId);

    // All $20.00 is Spendable: ready to buy, and no Savings to withdraw.
    expect(await nudge(ava)).toMatchObject({
      state: 'ready_to_buy',
      goalKind: 'reward',
      goalTitle: 'Lego set',
      goalId,
      suggestedWithdrawCents: 0,
    });

    // $8.00 in Savings: the Get it button withdraws exactly the $8.00 that is missing.
    await deposit(ava, 800);
    expect(await nudge(ava)).toMatchObject({
      state: 'ready_to_buy',
      availableCents: 1200,
      suggestedWithdrawCents: 800,
    });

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
    expect((await nudge(ava)).state).toBe('waiting_parent');

    const approved = await approveRedemption(env.DB, {
      redemptionId: req.redemptionId,
      reviewerId: parent.id,
      comment: null,
      now: new Date(),
    });
    expect(approved.ok).toBe(true);
    expect((await nudge(ava)).state).toBe('bought');
  });

  it('waits on a Time Vault when Savings plus Spendable is short but the vault covers it', async () => {
    const rewardId = await makeReward(2000, [ava.id]);
    await fundKid(ava.id, 2500);
    await setRewardGoal(ava, rewardId);
    const vault = await call('POST', '/api/me/investments', {
      as: ava,
      body: { principalCents: 2000, durationDays: 14, clientId: nextId('inv') },
    });
    expect(vault.status).toBe(201);

    const card = await nudge(ava);
    expect(card.state).toBe('waiting_vault');
    expect(card.vaultMaturesOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(card.suggestedWithdrawCents).toBe(0);
  });

  it('keeps a reward goal that has not been funded as a plain saving card', async () => {
    const rewardId = await makeReward(2000, [ava.id]);
    await setRewardGoal(ava, rewardId);
    expect((await nudge(ava)).state).toBe('no_spendable');
  });

  it('never shows one kid another kid\u2019s goal', async () => {
    await fundKid(ava.id, 800);
    await setAmountGoal(ava, 500, 30);
    await deposit(ava, 500);
    expect((await nudge(ava)).state).toBe('reached');
    expect(await nudge(ben)).toEqual({ state: 'none' });
  });

  it('answers for a kid on the admin twin, with 404 and 400 for bad ids', async () => {
    await fundKid(ava.id, 5000);
    await setAmountGoal(ava, 20_000);

    const read = await call('GET', `/api/admin/kids/${ava.id}/goal/nudge`, { as: parent });
    expect(read.status).toBe(200);
    expect(await read.json()).toMatchObject({ state: 'save_more', targetCents: 20_000 });

    const none = await call('GET', `/api/admin/kids/${ben.id}/goal/nudge`, { as: parent });
    expect(await none.json()).toEqual({ state: 'none' });

    for (const id of [parent.id, 999_999]) {
      const res = await call('GET', `/api/admin/kids/${id}/goal/nudge`, { as: parent });
      expect(res.status).toBe(404);
    }
    const bad = await call('GET', '/api/admin/kids/abc/goal/nudge', { as: parent });
    expect(bad.status).toBe(400);

    // A kid may not use the parent route.
    const kid = await call('GET', `/api/admin/kids/${ava.id}/goal/nudge`, { as: ben });
    expect(kid.status).toBe(403);
  });

  it('never writes a ledger row or changes a balance', async () => {
    await fundKid(ava.id, 5000);
    await deposit(ava, 2000);
    const rewardId = await makeReward(1000, [ava.id]);
    await setRewardGoal(ava, rewardId);

    const before = await ledgerCounts();
    const balances = await env.DB.prepare(
      'SELECT balance_cents, reserved_cents, savings_cents FROM users WHERE id = ?',
    )
      .bind(ava.id)
      .first();

    await nudge(ava);
    await nudge(ava);
    await call('GET', `/api/admin/kids/${ava.id}/goal/nudge`, { as: parent });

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
