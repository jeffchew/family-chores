// Tests for General Insights, Kid "My progress", and fixed preset categories (ADR 0031). Permanent.
//
// Covers:
// - Category validation & persistence on chores, bonus requests, and direction-aware adjustments
// - Parent overview analytics: cash flow daily/weekly bucketing, internal transfer exclusion on
//   "All kids" vs inclusion on single kid, backwards balance reconstruction, category breakdown,
//   top chores, and spending breakdown (rewards, off-shop purchase, consequence, correction, transfer)
// - Kid "My progress" analytics & preview twin: streak math (today, active through yesterday, broken,
//   personal best), Mon-Sun NY week earnings delta, savings rate edge cases, strict sibling isolation,
//   and parent calling /api/me/insights
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { rangeWindow } from '../../../src/worker/repositories/history';
import { computeChoreStreaks } from '../../../src/worker/repositories/insights';
import type {
  KidInsightsSummary,
  ParentInsightsOverview,
} from '../../../src/worker/repositories/insights';
import { call, resetAuthTables, signedIn, type Caller } from '../../helpers';

let parent: Caller;
let kidA: Caller;
let kidB: Caller;

beforeEach(async () => {
  await resetAuthTables();
  parent = await signedIn('parent', 'Alex');
  kidA = await signedIn('kid', 'Maya');
  kidB = await signedIn('kid', 'Leo');
});

describe('preset category validation & persistence (ADR 0031)', () => {
  it('stores optional preset category on chores and rejects invalid categories', async () => {
    // Valid category on create
    const created = await call('POST', '/api/admin/chores', {
      as: parent,
      body: {
        title: 'Duolingo practice',
        description: '',
        valueCents: 100,
        category: 'learning',
        maxPerPeriod: 1,
        kidIds: [kidA.id],
        kind: 'recurring',
        cadence: { type: 'daily' },
      },
    });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: number };

    // Listed on parent chores & kid chores
    const adminList = await call('GET', '/api/admin/chores', { as: parent });
    const chores = (
      (await adminList.json()) as { chores: { id: number; category: string | null }[] }
    ).chores;
    expect(chores.find((c) => c.id === id)?.category).toBe('learning');

    const kidList = await call('GET', '/api/me/chores', { as: kidA });
    const kidChores = (
      (await kidList.json()) as { chores: { id: number; category: string | null }[] }
    ).chores;
    expect(kidChores[0]?.category).toBe('learning');

    // Clear category back to null on update
    const updated = await call('PUT', `/api/admin/chores/${id}`, {
      as: parent,
      body: {
        title: 'Duolingo practice',
        description: '',
        valueCents: 100,
        category: null,
        maxPerPeriod: 1,
        kidIds: [kidA.id],
        kind: 'recurring',
        cadence: { type: 'daily' },
      },
    });
    expect(updated.status).toBe(200);
    const afterUpdate = await call('GET', '/api/admin/chores', { as: parent });
    const choresAfter = (
      (await afterUpdate.json()) as { chores: { id: number; category: string | null }[] }
    ).chores;
    expect(choresAfter.find((c) => c.id === id)?.category).toBeNull();

    // Invalid category rejected with 400
    const bad = await call('POST', '/api/admin/chores', {
      as: parent,
      body: {
        title: 'Bad chore',
        description: '',
        valueCents: 50,
        category: 'yardwork',
        maxPerPeriod: 1,
        kidIds: [kidA.id],
        kind: 'recurring',
        cadence: { type: 'daily' },
      },
    });
    expect(bad.status).toBe(400);
  });

  it('validates bonus request categories and exposes them on Home', async () => {
    const ok = await call('POST', '/api/me/bonus-requests', {
      as: kidA,
      body: {
        clientId: 'bonus-cat-1',
        amountCents: 75,
        category: 'coins_cash',
        comment: 'Found 3 quarters',
      },
    });
    expect(ok.status).toBe(201);

    // Omitted category still allowed for rolling-deploy safety
    const omitted = await call('POST', '/api/me/bonus-requests', {
      as: kidA,
      body: {
        clientId: 'bonus-cat-2',
        amountCents: 50,
        comment: 'Legacy client without category',
      },
    });
    expect(omitted.status).toBe(201);

    // Invalid category rejected
    const bad = await call('POST', '/api/me/bonus-requests', {
      as: kidA,
      body: {
        clientId: 'bonus-cat-3',
        amountCents: 50,
        category: 'not_a_real_category',
        comment: 'Nope',
      },
    });
    expect(bad.status).toBe(400);

    // Category returned on parent Home and kid Home
    const parentHome = await call('GET', '/api/admin/home', { as: parent });
    const parentData = (await parentHome.json()) as {
      kids: { id: number; pendingBonusRequests: { comment: string; category: string | null }[] }[];
    };
    const kidEntry = parentData.kids.find((k) => k.id === kidA.id);
    expect(
      kidEntry?.pendingBonusRequests.find((b) => b.comment === 'Found 3 quarters')?.category,
    ).toBe('coins_cash');
    expect(
      kidEntry?.pendingBonusRequests.find((b) => b.comment === 'Legacy client without category')
        ?.category,
    ).toBeNull();

    const kidHome = await call('GET', '/api/me/home', { as: kidA });
    const kidData = (await kidHome.json()) as {
      bonusRequests: { comment: string; category: string | null }[];
    };
    expect(kidData.bonusRequests.find((b) => b.comment === 'Found 3 quarters')?.category).toBe(
      'coins_cash',
    );
  });

  it('validates direction-aware adjustment categories', async () => {
    // Add with add-category succeeds
    const addOk = await call('POST', `/api/admin/kids/${kidA.id}/adjustments`, {
      as: parent,
      body: {
        clientId: 'adj-add-ok',
        direction: 'add',
        amountCents: 1000,
        category: 'bonus',
        reason: 'Great week',
      },
    });
    expect(addOk.status).toBe(201);

    // Add with deduct-only category (consequence) rejected
    const addWrongDir = await call('POST', `/api/admin/kids/${kidA.id}/adjustments`, {
      as: parent,
      body: {
        clientId: 'adj-add-wrong',
        direction: 'add',
        amountCents: 100,
        category: 'consequence',
        reason: 'Wrong direction',
      },
    });
    expect(addWrongDir.status).toBe(400);

    // Deduct with add-only category (refund) rejected
    const deductWrongDir = await call('POST', `/api/admin/kids/${kidA.id}/adjustments`, {
      as: parent,
      body: {
        clientId: 'adj-deduct-wrong',
        direction: 'deduct',
        amountCents: 100,
        category: 'refund',
        reason: 'Wrong direction',
      },
    });
    expect(deductWrongDir.status).toBe(400);

    // Deduct with consequence succeeds and surfaces on kid Home
    const deductOk = await call('POST', `/api/admin/kids/${kidA.id}/adjustments`, {
      as: parent,
      body: {
        clientId: 'adj-deduct-ok',
        direction: 'deduct',
        amountCents: 200,
        category: 'consequence',
        reason: 'Broke rule',
      },
    });
    expect(deductOk.status).toBe(201);

    const kidHome = await call('GET', '/api/me/home', { as: kidA });
    const kidData = (await kidHome.json()) as {
      adjustments: { reason: string; category: string | null }[];
    };
    expect(kidData.adjustments.find((a) => a.reason === 'Broke rule')?.category).toBe(
      'consequence',
    );
    expect(kidData.adjustments.find((a) => a.reason === 'Great week')?.category).toBe('bonus');
  });
});

describe('computeChoreStreaks unit checks', () => {
  const noon = (ymd: string) => Math.floor(Date.parse(`${ymd}T16:00:00Z`) / 1000);

  it('computes active streak including today and personal best', () => {
    const res = computeChoreStreaks(
      ['2026-05-01', '2026-05-02', '2026-05-03', '2026-05-04', '2026-05-09', '2026-05-10'].map(
        noon,
      ),
      '2026-05-10',
    );
    expect(res).toEqual({ currentStreakDays: 2, bestStreakDays: 4, completedToday: true });
  });

  it('keeps streak alive through today when yesterday was completed', () => {
    const res = computeChoreStreaks(
      ['2026-05-07', '2026-05-08', '2026-05-09'].map(noon),
      '2026-05-10',
    );
    expect(res).toEqual({ currentStreakDays: 3, bestStreakDays: 3, completedToday: false });
  });

  it('resets current streak to 0 after a missed day while keeping best streak', () => {
    const res = computeChoreStreaks(['2026-05-01', '2026-05-02'].map(noon), '2026-05-10');
    expect(res).toEqual({ currentStreakDays: 0, bestStreakDays: 2, completedToday: false });
  });
});

describe('Parent and Kid Insights endpoints', () => {
  it('computes cash flow, internal transfer exclusion, balance history, categories, spending, and sibling isolation', async () => {
    // Create two categorized chores and one uncategorized chore
    const c1 = await call('POST', '/api/admin/chores', {
      as: parent,
      body: {
        title: 'Math practice',
        description: '',
        valueCents: 300,
        category: 'learning',
        maxPerPeriod: 2,
        kidIds: [kidA.id],
        kind: 'recurring',
        cadence: { type: 'daily' },
      },
    });
    expect(c1.status).toBe(201);

    const c2 = await call('POST', '/api/admin/chores', {
      as: parent,
      body: {
        title: 'Clean room',
        description: '',
        valueCents: 200,
        category: 'cleaning',
        maxPerPeriod: 1,
        kidIds: [kidB.id],
        kind: 'recurring',
        cadence: { type: 'daily' },
      },
    });
    expect(c2.status).toBe(201);

    // Kid A completes Math practice ($3.00) -> approved
    const kidAChoresRes = await call('GET', '/api/me/chores', { as: kidA });
    const kidAChoreId = ((await kidAChoresRes.json()) as { chores: { id: number }[] }).chores[0]!
      .id;
    const subA = await call('POST', `/api/me/chores/${kidAChoreId}/submit`, {
      as: kidA,
      body: { clientId: 'ins-sub-a1' },
    });
    expect(subA.status).toBe(201);
    const subAId = ((await subA.json()) as { id: number }).id;
    expect(
      (await call('POST', `/api/admin/submissions/${subAId}/approve`, { as: parent })).status,
    ).toBe(200);

    // Kid B completes Clean room ($2.00) -> approved
    const kidBChoresRes = await call('GET', '/api/me/chores', { as: kidB });
    const kidBChoreId = ((await kidBChoresRes.json()) as { chores: { id: number }[] }).chores[0]!
      .id;
    const subB = await call('POST', `/api/me/chores/${kidBChoreId}/submit`, {
      as: kidB,
      body: { clientId: 'ins-sub-b1' },
    });
    expect(subB.status).toBe(201);
    const subBId = ((await subB.json()) as { id: number }).id;
    expect(
      (await call('POST', `/api/admin/submissions/${subBId}/approve`, { as: parent })).status,
    ).toBe(200);

    // Parent adds $10.00 bonus to Kid A, deducts $1.00 consequence and $2.00 off-shop purchase
    expect(
      (
        await call('POST', `/api/admin/kids/${kidA.id}/adjustments`, {
          as: parent,
          body: {
            clientId: 'ins-adj-1',
            direction: 'add',
            amountCents: 1000,
            category: 'bonus',
            reason: 'Birthday gift',
          },
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await call('POST', `/api/admin/kids/${kidA.id}/adjustments`, {
          as: parent,
          body: {
            clientId: 'ins-adj-2',
            direction: 'deduct',
            amountCents: 100,
            category: 'consequence',
            reason: 'Left lights on',
          },
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await call('POST', `/api/admin/kids/${kidA.id}/adjustments`, {
          as: parent,
          body: {
            clientId: 'ins-adj-3',
            direction: 'deduct',
            amountCents: 200,
            category: 'purchase',
            reason: 'V-Bucks card',
          },
        })
      ).status,
    ).toBe(201);

    // Parent creates a reward ($4.00) and Kid A buys & gets approved
    const rewRes = await call('POST', '/api/admin/rewards', {
      as: parent,
      body: {
        title: 'Screen time 1hr',
        description: '',
        priceCents: 400,
        dailyLimit: 1,
        kidIds: [kidA.id],
      },
    });
    expect(rewRes.status).toBe(201);
    const rewardId = ((await rewRes.json()) as { id: number }).id;
    const buyRes = await call('POST', `/api/me/rewards/${rewardId}/request`, {
      as: kidA,
      body: { clientId: 'ins-buy-1' },
    });
    expect(buyRes.status).toBe(201);
    const redId = ((await buyRes.json()) as { id: number }).id;
    expect(
      (await call('POST', `/api/admin/redemptions/${redId}/approve`, { as: parent })).status,
    ).toBe(200);

    // Kid A transfers $1.50 to Kid B -> approved
    const txRes = await call('POST', '/api/me/transfers', {
      as: kidA,
      body: { clientId: 'ins-tx-1', toKidId: kidB.id, amountCents: 150, comment: 'Thanks' },
    });
    expect(txRes.status).toBe(201);
    const txId = ((await txRes.json()) as { id: number }).id;
    expect(
      (await call('POST', `/api/admin/transfers/${txId}/approve`, { as: parent })).status,
    ).toBe(200);

    // Final balances:
    // Kid A: +300 + 1000 - 100 - 200 - 400 - 150 = 450
    // Kid B: +200 + 150 = 350
    // Household total balance = 800

    // 1. Parent overview ("All kids", 30d): internal transfer ($1.50) excluded from earned & spent!
    const allRes = await call('GET', '/api/admin/insights/overview?days=30', { as: parent });
    expect(allRes.status).toBe(200);
    const allData = (await allRes.json()) as ParentInsightsOverview;
    expect(allData.totals.earnedCents).toBe(300 + 200 + 1000); // 1500 (excludes 150 transfer_in)
    expect(allData.totals.spentCents).toBe(100 + 200 + 400); // 700 (excludes 150 transfer_out)
    expect(allData.totals.netCents).toBe(800);
    expect(allData.totals.choresDone).toBe(2);
    expect(allData.totals.currentBalanceCents).toBe(800);

    // Last bucket balance equals each kid's current balance
    const kidASeries = allData.balanceSeries.find((s) => s.kidId === kidA.id);
    const kidBSeries = allData.balanceSeries.find((s) => s.kidId === kidB.id);
    expect(kidASeries?.balancesCents.at(-1)).toBe(450);
    expect(kidBSeries?.balancesCents.at(-1)).toBe(350);

    // Categories include learning ($3) and cleaning ($2)
    expect(allData.choresByCategory).toEqual([
      { category: 'learning', count: 1, earnedCents: 300 },
      { category: 'cleaning', count: 1, earnedCents: 200 },
    ]);

    // Spending breakdown separates Screen time 1hr, Off-shop purchases, Consequences / fines (no transfer)
    expect(allData.spendingBreakdown.map((s) => [s.kind, s.label, s.spentCents])).toEqual([
      ['reward', 'Screen time 1hr', 400],
      ['purchase', 'Off-shop purchases', 200],
      ['consequence', 'Consequences / fines', 100],
    ]);

    // 2. Parent overview filtered to Kid A: includes transfer_out ($1.50)!
    const oneRes = await call('GET', `/api/admin/insights/overview?days=30&kidId=${kidA.id}`, {
      as: parent,
    });
    expect(oneRes.status).toBe(200);
    const oneData = (await oneRes.json()) as ParentInsightsOverview;
    expect(oneData.totals.earnedCents).toBe(1300);
    expect(oneData.totals.spentCents).toBe(850); // 400 + 200 + 100 + 150 transfer
    expect(oneData.totals.netCents).toBe(450);
    expect(oneData.totals.currentBalanceCents).toBe(450);
    expect(
      oneData.spendingBreakdown.some((s) => s.kind === 'transfer' && s.spentCents === 150),
    ).toBe(true);

    // 3. Kid A "My progress": strictly Kid A's data, never Kid B's "Clean room"
    const kidAInsightsRes = await call('GET', '/api/me/insights?days=30', { as: kidA });
    expect(kidAInsightsRes.status).toBe(200);
    const kidAInsights = (await kidAInsightsRes.json()) as KidInsightsSummary;
    expect(kidAInsights.motivation.currentStreakDays).toBe(1);
    expect(kidAInsights.motivation.bestStreakDays).toBe(1);
    expect(kidAInsights.motivation.completedToday).toBe(true);
    expect(kidAInsights.motivation.earnedCents).toBe(1300);
    expect(kidAInsights.motivation.spentCents).toBe(850);
    expect(kidAInsights.motivation.savedCents).toBe(450);
    expect(kidAInsights.motivation.savingsRatePct).toBe(Math.round((450 / 1300) * 100));
    expect(kidAInsights.balanceHistory.balancesCents.at(-1)).toBe(450);
    expect(kidAInsights.topChores.map((c) => c.title)).toEqual(['Math practice']);
    expect(kidAInsights.choresByCategory.map((c) => c.category)).toEqual(['learning']);

    // 4. Parent preview twin matches Kid A's payload identically
    const previewRes = await call('GET', `/api/admin/kids/${kidA.id}/insights?days=30`, {
      as: parent,
    });
    expect(previewRes.status).toBe(200);
    const previewData = (await previewRes.json()) as KidInsightsSummary;
    expect(previewData).toEqual(kidAInsights);

    // 5. Kid B "My progress": sees only Clean room & +$1.50 received transfer, zero spending (100% savings)
    const kidBInsightsRes = await call('GET', '/api/me/insights?days=30', { as: kidB });
    expect(kidBInsightsRes.status).toBe(200);
    const kidBInsights = (await kidBInsightsRes.json()) as KidInsightsSummary;
    expect(kidBInsights.motivation.earnedCents).toBe(350);
    expect(kidBInsights.motivation.spentCents).toBe(0);
    expect(kidBInsights.motivation.savingsRatePct).toBe(100);
    expect(kidBInsights.topChores.map((c) => c.title)).toEqual(['Clean room']);
    expect(kidBInsights.spendingBreakdown).toEqual([]);

    // 6. Parent calling /api/me/insights gets 200 zeroed payload (authorization matrix compatibility)
    const parentSelfRes = await call('GET', '/api/me/insights?days=7', { as: parent });
    expect(parentSelfRes.status).toBe(200);
    const parentSelf = (await parentSelfRes.json()) as KidInsightsSummary;
    expect(parentSelf.motivation.earnedCents).toBe(0);
    expect(parentSelf.motivation.savingsRatePct).toBeNull();
  });

  it('reconstructs historical balance accurately across past days', async () => {
    // Seed 3 days ago: +500; 1 day ago: -200; current balance = 300
    const now = Math.floor(Date.now() / 1000);
    await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO point_ledger (kid_id, delta_cents, type, ref_type, ref_id, reason, actor_id, created_at)
         VALUES (?, 500, 'adjustment', 'seed', 1, 'earlier', ?, ?)`,
      ).bind(kidA.id, parent.id, now - 3 * 86400),
      env.DB.prepare(
        `INSERT INTO point_ledger (kid_id, delta_cents, type, ref_type, ref_id, reason, actor_id, created_at)
         VALUES (?, -200, 'adjustment', 'seed', 2, 'later', ?, ?)`,
      ).bind(kidA.id, parent.id, now - 1 * 86400),
      env.DB.prepare('UPDATE users SET balance_cents = 300 WHERE id = ?').bind(kidA.id),
    ]);

    const res = await call('GET', '/api/me/insights?days=7', { as: kidA });
    expect(res.status).toBe(200);
    const data = (await res.json()) as KidInsightsSummary;
    const balances = data.balanceHistory.balancesCents;
    // 7-day window has 7 buckets [day-6, day-5, day-4, day-3, day-2, day-1, today]
    expect(balances.length).toBe(7);
    expect(balances[0]).toBe(0);
    expect(balances[3]).toBe(500);
    expect(balances[4]).toBe(500);
    expect(balances[5]).toBe(300);
    expect(balances[6]).toBe(300);
  });

  it('filters parent overview to Today (12am–now) and Yesterday (12am–12am) with exact historical balance', async () => {
    const now = new Date();
    const todayStart = rangeWindow('1', now).startEpoch!;
    const yesterdayStart = rangeWindow('yesterday', now).startEpoch!;

    // Create a daily chore and a reward for kidA.
    const choreRes = await call('POST', '/api/admin/chores', {
      as: parent,
      body: {
        title: 'Make bed',
        description: '',
        valueCents: 200,
        category: 'household',
        maxPerPeriod: 5,
        kidIds: [kidA.id],
        kind: 'recurring',
        cadence: { type: 'daily' },
      },
    });
    expect(choreRes.status).toBe(201);
    const rewardRes = await call('POST', '/api/admin/rewards', {
      as: parent,
      body: {
        title: 'Comic book',
        description: '',
        priceCents: 150,
        dailyLimit: 5,
        kidIds: [kidA.id],
      },
    });
    expect(rewardRes.status).toBe(201);
    const { id: rewardId } = (await rewardRes.json()) as { id: number };

    const kidChores = (await (await call('GET', '/api/me/chores', { as: kidA })).json()) as {
      chores: { id: number }[];
    };
    const occId = kidChores.chores[0]!.id;

    // 1. Two days ago 11:59:59 PM NY: +100 adjustment (balance -> 100). Excluded from Today & Yesterday.
    expect(
      (
        await call('POST', `/api/admin/kids/${kidA.id}/adjustments`, {
          as: parent,
          body: {
            clientId: 'ins-win-adj-1',
            direction: 'add',
            amountCents: 100,
            category: 'bonus',
            reason: 'Two days ago',
          },
        })
      ).status,
    ).toBe(201);
    await env.DB.prepare('UPDATE adjustments SET created_at = ? WHERE reason = ?')
      .bind(yesterdayStart - 1, 'Two days ago')
      .run();
    await env.DB.prepare(
      `UPDATE point_ledger SET created_at = ?
       WHERE ref_type = 'adjustment'
         AND ref_id = (SELECT id FROM adjustments WHERE reason = ?)`,
    )
      .bind(yesterdayStart - 1, 'Two days ago')
      .run();

    // 2. Yesterday 11:59:59 PM NY: chore approved (+200) and reward approved (-150) -> end-of-yesterday balance = 150.
    const ySub = (await (
      await call('POST', `/api/me/chores/${occId}/submit`, {
        as: kidA,
        body: { clientId: 'ins-win-sub-y' },
      })
    ).json()) as { id: number };
    expect(
      (await call('POST', `/api/admin/submissions/${ySub.id}/approve`, { as: parent })).status,
    ).toBe(200);
    await env.DB.prepare(
      'UPDATE chore_submissions SET submitted_at = ?, reviewed_at = ? WHERE id = ?',
    )
      .bind(todayStart - 1, todayStart - 1, ySub.id)
      .run();
    await env.DB.prepare(
      "UPDATE point_ledger SET created_at = ? WHERE ref_type = 'chore_submission' AND ref_id = ?",
    )
      .bind(todayStart - 1, ySub.id)
      .run();

    const yRew = (await (
      await call('POST', `/api/me/rewards/${rewardId}/request`, {
        as: kidA,
        body: { clientId: 'ins-win-rew-y' },
      })
    ).json()) as { id: number };
    expect(
      (await call('POST', `/api/admin/redemptions/${yRew.id}/approve`, { as: parent })).status,
    ).toBe(200);
    await env.DB.prepare(
      'UPDATE reward_redemptions SET requested_at = ?, reviewed_at = ? WHERE id = ?',
    )
      .bind(todayStart - 1, todayStart - 1, yRew.id)
      .run();
    await env.DB.prepare(
      "UPDATE point_ledger SET created_at = ? WHERE ref_type = 'reward_redemption' AND ref_id = ?",
    )
      .bind(todayStart - 1, yRew.id)
      .run();

    // 3. Today 12:00:00 AM NY: chore approved (+200) and right now +300 adjustment -> current balance = 650.
    const tSub = (await (
      await call('POST', `/api/me/chores/${occId}/submit`, {
        as: kidA,
        body: { clientId: 'ins-win-sub-t' },
      })
    ).json()) as { id: number };
    expect(
      (await call('POST', `/api/admin/submissions/${tSub.id}/approve`, { as: parent })).status,
    ).toBe(200);
    await env.DB.prepare(
      'UPDATE chore_submissions SET submitted_at = ?, reviewed_at = ? WHERE id = ?',
    )
      .bind(todayStart, todayStart, tSub.id)
      .run();
    await env.DB.prepare(
      "UPDATE point_ledger SET created_at = ? WHERE ref_type = 'chore_submission' AND ref_id = ?",
    )
      .bind(todayStart, tSub.id)
      .run();

    expect(
      (
        await call('POST', `/api/admin/kids/${kidA.id}/adjustments`, {
          as: parent,
          body: {
            clientId: 'ins-win-adj-t',
            direction: 'add',
            amountCents: 300,
            category: 'bonus',
            reason: 'Today bonus',
          },
        })
      ).status,
    ).toBe(201);

    // Today (days=1): only today's +200 chore and +300 bonus, NOT yesterday's 11:59:59 PM chore/reward.
    const todayRes = await call('GET', `/api/admin/insights/overview?days=1&kidId=${kidA.id}`, {
      as: parent,
    });
    expect(todayRes.status).toBe(200);
    const todayData = (await todayRes.json()) as ParentInsightsOverview;
    expect(todayData.range).toBe('1');
    expect(todayData.bucketUnit).toBe('day');
    expect(todayData.cashFlow).toHaveLength(1);
    expect(todayData.totals).toMatchObject({
      earnedCents: 500,
      spentCents: 0,
      netCents: 500,
      choresDone: 1,
      currentBalanceCents: 650,
    });
    expect(todayData.spendingBreakdown).toEqual([]);
    expect(todayData.balanceSeries[0]?.balancesCents).toEqual([650]);

    // Yesterday (days=yesterday): strictly yesterday's +200 chore and -150 reward, with end-of-yesterday balance = 150.
    const yestRes = await call(
      'GET',
      `/api/admin/insights/overview?days=yesterday&kidId=${kidA.id}`,
      { as: parent },
    );
    expect(yestRes.status).toBe(200);
    const yestData = (await yestRes.json()) as ParentInsightsOverview;
    expect(yestData.range).toBe('yesterday');
    expect(yestData.bucketUnit).toBe('day');
    expect(yestData.cashFlow).toHaveLength(1);
    expect(yestData.totals).toMatchObject({
      earnedCents: 200,
      spentCents: 150,
      netCents: 50,
      choresDone: 1,
      currentBalanceCents: 650,
    });
    expect(yestData.spendingBreakdown).toEqual([
      {
        key: `reward:${rewardId}`,
        kind: 'reward',
        label: 'Comic book',
        count: 1,
        spentCents: 150,
      },
    ]);
    expect(yestData.balanceSeries[0]?.balancesCents).toEqual([150]);
  });

  it('ranks topChores by total earned and topChoresByCount by completions independently', async () => {
    // Seed 11 distinct chores: 10 high-value chores done 1x each ($10.00..$1.00) plus 1 low-value
    // frequent chore ("Brush teeth", $0.25 done 3x = $0.75) that should miss top-10 by earnings
    // yet rank #1 in topChoresByCount.
    const highValueSpecs = Array.from({ length: 10 }, (_, idx) => ({
      title: `Big chore ${idx + 1}`,
      valueCents: (10 - idx) * 100,
    }));

    for (const spec of highValueSpecs) {
      const created = await call('POST', '/api/admin/chores', {
        as: parent,
        body: {
          title: spec.title,
          description: '',
          valueCents: spec.valueCents,
          category: 'household',
          maxPerPeriod: 5,
          kidIds: [kidA.id],
          kind: 'recurring',
          cadence: { type: 'daily' },
        },
      });
      expect(created.status).toBe(201);
    }

    const freqCreated = await call('POST', '/api/admin/chores', {
      as: parent,
      body: {
        title: 'Brush teeth',
        description: '',
        valueCents: 25,
        category: 'personal',
        maxPerPeriod: 5,
        kidIds: [kidA.id],
        kind: 'recurring',
        cadence: { type: 'daily' },
      },
    });
    expect(freqCreated.status).toBe(201);

    const kidChoresRes = await call('GET', '/api/me/chores', { as: kidA });
    const kidChores = ((await kidChoresRes.json()) as { chores: { id: number; title: string }[] })
      .chores;

    for (const chore of kidChores) {
      const repeats = chore.title === 'Brush teeth' ? 3 : 1;
      for (let i = 0; i < repeats; i += 1) {
        const sub = await call('POST', `/api/me/chores/${chore.id}/submit`, {
          as: kidA,
          body: { clientId: `top-sub-${chore.id}-${i}` },
        });
        expect(sub.status).toBe(201);
        const { id: subId } = (await sub.json()) as { id: number };
        expect(
          (await call('POST', `/api/admin/submissions/${subId}/approve`, { as: parent })).status,
        ).toBe(200);
      }
    }

    const res = await call('GET', '/api/admin/insights/overview?days=30', { as: parent });
    expect(res.status).toBe(200);
    const data = (await res.json()) as ParentInsightsOverview;

    expect(data.topChores).toHaveLength(10);
    expect(data.topChores[0]).toMatchObject({
      title: 'Big chore 1',
      earnedCents: 1000,
      count: 1,
    });
    expect(data.topChores.some((c) => c.title === 'Brush teeth')).toBe(false);

    expect(data.topChoresByCount).toHaveLength(10);
    expect(data.topChoresByCount[0]).toMatchObject({
      title: 'Brush teeth',
      count: 3,
      earnedCents: 75,
    });
    // Tie-breaker when count === 1 falls back to earnedCents DESC.
    expect(data.topChoresByCount[1]).toMatchObject({
      title: 'Big chore 1',
      count: 1,
      earnedCents: 1000,
    });

    // Kid My progress also ranks top-5 topChores and topChoresByCount independently.
    const kidRes = await call('GET', '/api/me/insights?days=30', { as: kidA });
    expect(kidRes.status).toBe(200);
    const kidData = (await kidRes.json()) as KidInsightsSummary;

    expect(kidData.topChores).toHaveLength(5);
    expect(kidData.topChores[0]).toMatchObject({
      title: 'Big chore 1',
      earnedCents: 1000,
      count: 1,
    });
    expect(kidData.topChores.some((c) => c.title === 'Brush teeth')).toBe(false);

    expect(kidData.topChoresByCount).toHaveLength(5);
    expect(kidData.topChoresByCount[0]).toMatchObject({
      title: 'Brush teeth',
      count: 3,
      earnedCents: 75,
    });
    expect(kidData.topChoresByCount[1]).toMatchObject({
      title: 'Big chore 1',
      count: 1,
      earnedCents: 1000,
    });

    // Parent preview twin returns the same independent top-5 rankings.
    const previewRes = await call('GET', `/api/admin/kids/${kidA.id}/insights?days=30`, {
      as: parent,
    });
    expect(previewRes.status).toBe(200);
    const previewData = (await previewRes.json()) as KidInsightsSummary;
    expect(previewData.topChoresByCount).toEqual(kidData.topChoresByCount);
  });

  it('rejects invalid query params on Insights endpoints', async () => {
    expect(
      (await call('GET', '/api/admin/insights/overview?days=999', { as: parent })).status,
    ).toBe(400);
    expect(
      (await call('GET', '/api/admin/insights/overview?days=30&kidId=abc', { as: parent })).status,
    ).toBe(400);
    expect(
      (await call('GET', '/api/admin/insights/investments?kidId=abc', { as: parent })).status,
    ).toBe(400);
    expect((await call('GET', '/api/me/insights?days=all', { as: kidA })).status).toBe(400);
    expect(
      (await call('GET', '/api/admin/kids/99999/insights?days=30', { as: parent })).status,
    ).toBe(404);
    expect(
      (await call('GET', '/api/admin/kids/99999/insights/investments', { as: parent })).status,
    ).toBe(404);
    expect(
      (await call('GET', `/api/admin/kids/${parent.id}/insights?days=30`, { as: parent })).status,
    ).toBe(404);
  });
});
