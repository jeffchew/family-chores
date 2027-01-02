// Tests for the goals array on Parent Insights, Investments tab (ADR 0041 step 7). Permanent.
//
// Why this exists: proves a parent sees each kid's active goal (title, progress, status, projected
// date) in one read, that a kid with no goal still gets an entry with `goal: null`, that the kid
// filter narrows the list, that the figures match what the kid sees on their own Goal screen, that
// a reward that left the shop is flagged, that a kid cannot read the parent route (ADR 0003), and
// that reading the insights writes no ledger row.
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { addDays, localDate } from '../../../src/worker/domain/recurrence';
import { adjustKidMoney } from '../../../src/worker/repositories/adjustments';
import type { KidGoalPayload } from '../../../src/worker/repositories/goals';
import type { ParentInvestmentInsights } from '../../../src/worker/repositories/insights';
import { createReward } from '../../../src/worker/repositories/rewards';
import { call, resetAuthTables, signedIn, type Caller } from '../../helpers';

let parent: Caller;
let ava: Caller;
let ben: Caller;
let seq = 0;

const day = (n: number): string => addDays(localDate(new Date()), n);
const nextId = (prefix: string): string => `${prefix}-${String((seq += 1)).padStart(6, '0')}`;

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

async function deposit(who: Caller, amountCents: number): Promise<void> {
  const res = await call('POST', '/api/me/savings/deposit', {
    as: who,
    body: { amountCents, clientId: nextId('dep') },
  });
  expect(res.status).toBe(201);
}

async function setAmountGoal(who: Caller, targetCents: number, title: string): Promise<void> {
  const res = await call('POST', '/api/me/goal', {
    as: who,
    body: {
      kind: 'amount',
      title,
      targetCents,
      targetDate: day(60),
      clientId: nextId('goal'),
    },
  });
  expect(res.status).toBe(201);
}

async function parentInsights(query = ''): Promise<ParentInvestmentInsights> {
  const res = await call('GET', `/api/admin/insights/investments${query}`, { as: parent });
  expect(res.status).toBe(200);
  return (await res.json()) as ParentInvestmentInsights;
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

describe('Parent Insights goals', () => {
  it('lists every active kid, with goal null when a kid has no goal', async () => {
    const insights = await parentInsights();
    expect(insights.goals.map((g) => g.kidId).sort()).toEqual([ava.id, ben.id].sort());
    expect(insights.goals.every((g) => g.goal === null)).toBe(true);
    const entry = insights.goals.find((g) => g.kidId === ava.id)!;
    expect(entry.kidName).toBe('Ava');
  });

  it('shows title, progress, status and projected date for a kid with a goal', async () => {
    await fundKid(ava.id, 5000);
    await deposit(ava, 3000);
    await setAmountGoal(ava, 20_000, 'New bike');

    const insights = await parentInsights();
    const entry = insights.goals.find((g) => g.kidId === ava.id)!;
    expect(entry.goal).toMatchObject({
      kind: 'amount',
      title: 'New bike',
      targetCents: 20_000,
      targetDate: day(60),
      savingsCents: 3000,
      vaultsCents: 0,
      countedCents: 3000,
      reached: false,
      purchase: 'none',
      rewardOffered: null,
    });
    expect(['ahead', 'on_track', 'behind']).toContain(entry.goal!.status);
    // Saving nothing new, only 1% a week interest: the target is out of reach by the goal date.
    expect(entry.goal!.status).toBe('behind');
    expect(entry.goal!.gapCents).toBeGreaterThan(0);

    // A sibling with no goal is unaffected.
    expect(insights.goals.find((g) => g.kidId === ben.id)!.goal).toBeNull();
  });

  it('matches what the kid sees on their own Goal screen', async () => {
    await fundKid(ava.id, 5000);
    await deposit(ava, 2500);
    await setAmountGoal(ava, 4000, 'Headphones');

    const kidRes = await call('GET', '/api/me/goal', { as: ava });
    const kid = (await kidRes.json()) as KidGoalPayload;
    const entry = (await parentInsights()).goals.find((g) => g.kidId === ava.id)!.goal!;

    expect(entry.id).toBe(kid.goal!.id);
    expect(entry.countedCents).toBe(kid.countedCents);
    expect(entry.status).toBe(kid.forecast!.status);
    expect(entry.projectedDate).toBe(kid.forecast!.expected.projectedDate);
    expect(entry.gapCents).toBe(kid.forecast!.gapCents);
  });

  it('marks a goal reached once Savings covers the target', async () => {
    await fundKid(ava.id, 5000);
    await deposit(ava, 2000);
    await setAmountGoal(ava, 1500, 'Book');

    const entry = (await parentInsights()).goals.find((g) => g.kidId === ava.id)!.goal!;
    expect(entry.reached).toBe(true);
    expect(entry.status).toBe('reached');
  });

  it('narrows to one kid with kidId', async () => {
    await setAmountGoal(ava, 5000, 'Game');
    await setAmountGoal(ben, 6000, 'Skates');

    const only = await parentInsights(`?kidId=${ben.id}`);
    expect(only.goals).toHaveLength(1);
    expect(only.goals[0]).toMatchObject({ kidId: ben.id });
    expect(only.goals[0]!.goal!.title).toBe('Skates');
  });

  it('ignores cancelled goals', async () => {
    await setAmountGoal(ava, 5000, 'Game');
    const kid = (await (await call('GET', '/api/me/goal', { as: ava })).json()) as KidGoalPayload;
    const cancel = await call('POST', `/api/me/goal/${kid.goal!.id}/cancel`, { as: ava });
    expect(cancel.status).toBe(200);

    const entry = (await parentInsights()).goals.find((g) => g.kidId === ava.id)!;
    expect(entry.goal).toBeNull();
  });

  it('flags a reward goal whose reward has left the shop and keeps the stored price', async () => {
    const rewardId = await createReward(env.DB, {
      title: 'Lego set',
      description: '',
      priceCents: 6000,
      dailyLimit: 1,
      icon: 'game-console',
      kidIds: [ava.id],
      now: Math.floor(Date.now() / 1000),
    });
    const created = await call('POST', '/api/me/goal', {
      as: ava,
      body: { kind: 'reward', rewardId, targetDate: day(60), clientId: nextId('goal') },
    });
    expect(created.status).toBe(201);

    let entry = (await parentInsights()).goals.find((g) => g.kidId === ava.id)!.goal!;
    expect(entry).toMatchObject({
      kind: 'reward',
      title: 'Lego set',
      targetCents: 6000,
      rewardOffered: true,
    });

    await env.DB.prepare('UPDATE rewards SET archived = 1 WHERE id = ?').bind(rewardId).run();
    entry = (await parentInsights()).goals.find((g) => g.kidId === ava.id)!.goal!;
    expect(entry).toMatchObject({ targetCents: 6000, rewardOffered: false });
  });

  it('is parent only and writes no ledger row', async () => {
    await fundKid(ava.id, 5000);
    await setAmountGoal(ava, 5000, 'Game');
    const before = await ledgerCounts();

    expect((await call('GET', '/api/admin/insights/investments', { as: ava })).status).toBe(403);
    await parentInsights();
    await parentInsights(`?kidId=${ava.id}`);

    expect(await ledgerCounts()).toEqual(before);
  });
});
