// End-to-end tests for Kid Savings Accounts and Time Vault interoperability (ADR 0035). Permanent.
//
// Why this exists: verifies pure Mon–Sun America/New_York weekly 1% interest evaluation (including
// lowest-balance-for-week, $500 interest cap, multi-week unclaimed stacking, compounding after
// redeem, and DST boundary weeks), atomic Deposit/Withdraw/Redeem-interest routes, dual ledger
// invariants (I1 + I7), idempotency, reserved-funds & shop_open=0 rules, sibling isolation
// (ADR 0003), parent View-as-kid audit attribution (ADR 0022), Time Vault funding from Savings and
// payout to Savings, Insights net-worth/earnings accounting, Parent Activity, and Gemini chat tools.
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { adjustKidMoney } from '../../../src/worker/repositories/adjustments';
import {
  getChatContextSummary,
  queryInvestments,
} from '../../../src/worker/repositories/chatQueries';
import { requestRedemption } from '../../../src/worker/repositories/redemptions';
import { createReward } from '../../../src/worker/repositories/rewards';
import {
  evaluateKidSavings,
  MAX_SAVINGS_TRANSFERS_PER_WINDOW,
  redeemSavingsInterest,
} from '../../../src/worker/repositories/savings';
import {
  computeWeeklySavingsInterestCents,
  evaluateSavingsInterest,
  nyMidnightEpoch,
  SAVINGS_INTEREST_CAP_CENTS,
  SAVINGS_REF_INTEREST_WEEK,
  SAVINGS_REF_TRANSFER,
  type SavingsLedgerEvent,
} from '../../../src/worker/domain/savings';
import { call, resetAuthTables, signedIn, type Caller } from '../../helpers';

let parent: Caller;
let ava: Caller;
let ben: Caller;
let fundSeq = 0;

/** Credits a kid's Spendable balance via parent adjustment so ledger invariant I1 holds. */
async function fundKid(kidId: number, amountCents: number, reason = 'Allowance'): Promise<void> {
  fundSeq += 1;
  await adjustKidMoney(env.DB, {
    kidId,
    deltaCents: amountCents,
    reason,
    note: null,
    category: null,
    clientId: `sav-fund-${kidId}-${fundSeq}`,
    actorId: parent.id,
    now: new Date(),
  });
}

/** Verifies invariants I1 (Spendable ledger) and I7 (Savings ledger) simultaneously. */
async function expectDualLedgerInvariants(
  kidId: number,
  expectedReservedCents = 0,
): Promise<{ balanceCents: number; savingsCents: number }> {
  const user = await env.DB.prepare(
    'SELECT balance_cents, reserved_cents, savings_cents FROM users WHERE id = ?',
  )
    .bind(kidId)
    .first<{ balance_cents: number; reserved_cents: number; savings_cents: number }>();
  const pointSum = await env.DB.prepare(
    'SELECT COALESCE(SUM(delta_cents), 0) AS total FROM point_ledger WHERE kid_id = ?',
  )
    .bind(kidId)
    .first<{ total: number }>();
  const savingsSum = await env.DB.prepare(
    'SELECT COALESCE(SUM(delta_cents), 0) AS total FROM savings_ledger WHERE kid_id = ?',
  )
    .bind(kidId)
    .first<{ total: number }>();

  expect(user).not.toBeNull();
  expect(user!.balance_cents).toBe(pointSum!.total);
  expect(user!.savings_cents).toBe(savingsSum!.total);
  expect(user!.reserved_cents).toBe(expectedReservedCents);
  expect(user!.balance_cents).toBeGreaterThanOrEqual(0);
  expect(user!.savings_cents).toBeGreaterThanOrEqual(0);
  return { balanceCents: user!.balance_cents, savingsCents: user!.savings_cents };
}

/** Fast-forwards an investment so it is matured now. */
async function markInvestmentMatured(investmentId: number, secondsAgo = 60): Promise<void> {
  const past = Math.floor(Date.now() / 1000) - secondsAgo;
  await env.DB.prepare(
    'UPDATE investments SET created_at = ? - duration_days * 86400, matures_at = ? WHERE id = ?',
  )
    .bind(past, past, investmentId)
    .run();
}

beforeEach(async () => {
  await resetAuthTables();
  parent = await signedIn('parent', 'Pat');
  ava = await signedIn('kid', 'Ava');
  ben = await signedIn('kid', 'Ben');
});

describe('pure weekly Savings interest math (ADR 0035)', () => {
  it('computes exact floor(min(balance, $500) / 100) cents with the $500 interest cap', () => {
    expect(computeWeeklySavingsInterestCents(0)).toEqual({ qualifyingCents: 0, interestCents: 0 });
    expect(computeWeeklySavingsInterestCents(99)).toEqual({
      qualifyingCents: 99,
      interestCents: 0,
    });
    expect(computeWeeklySavingsInterestCents(100)).toEqual({
      qualifyingCents: 100,
      interestCents: 1,
    });
    expect(computeWeeklySavingsInterestCents(2550)).toEqual({
      qualifyingCents: 2550,
      interestCents: 25,
    });
    expect(computeWeeklySavingsInterestCents(10_000)).toEqual({
      qualifyingCents: 10_000,
      interestCents: 100,
    });
    expect(computeWeeklySavingsInterestCents(SAVINGS_INTEREST_CAP_CENTS)).toEqual({
      qualifyingCents: 50_000,
      interestCents: 500,
    });
    expect(computeWeeklySavingsInterestCents(60_000)).toEqual({
      qualifyingCents: 50_000,
      interestCents: 500,
    });
    expect(computeWeeklySavingsInterestCents(999_999)).toEqual({
      qualifyingCents: 50_000,
      interestCents: 500,
    });
    expect(computeWeeklySavingsInterestCents(-500)).toEqual({
      qualifyingCents: 0,
      interestCents: 0,
    });
  });

  it('pro-rates first-week deposits and mid-week moves by exact time-weighted Mon–Sun average', () => {
    // Deposit $20 on Wed 2026-01-07 12:00 ET (4.5/7 of week 2026-01-05 -> avg $12.85 -> 12¢).
    // Withdraw $10 on Tue 2026-01-13 10:00 ET and re-deposit $10 on Thu 2026-01-15 10:00 ET
    // (5 days at $20 + 2 days at $10 -> avg $17.14 -> 17¢).
    // Hold $20 untouched through week of 2026-01-19 (-> avg $20.00 -> 20¢).
    // Evaluate on Mon 2026-01-26 09:00 ET.
    const events: SavingsLedgerEvent[] = [
      {
        id: 1,
        deltaCents: 2000,
        type: 'deposit',
        refType: SAVINGS_REF_TRANSFER,
        refId: 'd1',
        createdAt: nyMidnightEpoch('2026-01-07') + 12 * 3600,
      },
      {
        id: 2,
        deltaCents: -1000,
        type: 'withdraw',
        refType: SAVINGS_REF_TRANSFER,
        refId: 'w1',
        createdAt: nyMidnightEpoch('2026-01-13') + 10 * 3600,
      },
      {
        id: 3,
        deltaCents: 1000,
        type: 'deposit',
        refType: SAVINGS_REF_TRANSFER,
        refId: 'd2',
        createdAt: nyMidnightEpoch('2026-01-15') + 10 * 3600,
      },
    ];

    const now = new Date((nyMidnightEpoch('2026-01-26') + 9 * 3600) * 1000);
    const result = evaluateSavingsInterest(events, now);

    expect(result.savingsCents).toBe(2000);
    expect(result.currentWeekKey).toBe('2026-01-26');
    expect(result.currentWeekAvgCents).toBe(2000);
    expect(result.projectedInterestCents).toBe(20);
    expect(result.claimableWeeks).toEqual([
      {
        weekKey: '2026-01-05',
        weekEndDate: '2026-01-11',
        averageBalanceCents: 1285,
        qualifyingCents: 1285,
        interestCents: 12,
      },
      {
        weekKey: '2026-01-12',
        weekEndDate: '2026-01-18',
        averageBalanceCents: 1714,
        qualifyingCents: 1714,
        interestCents: 17,
      },
      {
        weekKey: '2026-01-19',
        weekEndDate: '2026-01-25',
        averageBalanceCents: 2000,
        qualifyingCents: 2000,
        interestCents: 20,
      },
    ]);
    expect(result.unclaimedInterestCents).toBe(49);
    expect(result.lifetimeInterestCents).toBe(0);
  });

  it('caps every moment at $500 and prevents Sunday-night gaming', () => {
    // Deposit $1,000 on Thu 2026-01-08 12:00 ET (exact half-week remaining in 2026-01-05).
    // Raw avg = $500.00, but per-second cap at $500.00 yields qualifying avg = $250.00 -> $2.50.
    const halfWeekCap = evaluateSavingsInterest(
      [
        {
          id: 1,
          deltaCents: 100_000,
          type: 'deposit',
          refType: SAVINGS_REF_TRANSFER,
          refId: 'cap-half',
          createdAt: nyMidnightEpoch('2026-01-08') + 12 * 3600,
        },
      ],
      new Date((nyMidnightEpoch('2026-01-12') + 3600) * 1000),
    );
    expect(halfWeekCap.claimableWeeks).toEqual([
      {
        weekKey: '2026-01-05',
        weekEndDate: '2026-01-11',
        averageBalanceCents: 50_000,
        qualifyingCents: 25_000,
        interestCents: 250,
      },
    ]);

    // Deposit $100 at Sun 2026-01-11 23:55 ET (5 minutes before Monday) -> $0.00 for that week.
    const sundayGaming = evaluateSavingsInterest(
      [
        {
          id: 1,
          deltaCents: 10_000,
          type: 'deposit',
          refType: SAVINGS_REF_TRANSFER,
          refId: 'sun-gaming',
          createdAt: nyMidnightEpoch('2026-01-12') - 300,
        },
      ],
      new Date((nyMidnightEpoch('2026-01-12') + 3600) * 1000),
    );
    expect(sundayGaming.claimableWeeks).toEqual([]);
    expect(sundayGaming.unclaimedInterestCents).toBe(0);
    // And for the new week starting Mon 2026-01-12, holding $100 projects $1.00.
    expect(sundayGaming.projectedInterestCents).toBe(100);
  });

  it('compounds redeemed interest and handles DST spring-forward weeks cleanly', () => {
    // 2026-03-08 is US spring-forward Sunday (America/New_York shifts EST -> EDT; 167-hour week).
    // Deposit $100 on Sun 2026-03-01 18:00 ET (6h left in week 2026-02-23 -> 3¢).
    // Week 2026-03-02..2026-03-08 spans DST spring-forward -> full week at $100 -> $1.00 (claimed).
    // Kid redeems that $1.00 on Mon 2026-03-09 at 12:00 ET (12h at $100 + 156h at $101 -> avg $100.92 -> $1.00).
    // Week 2026-03-16 held $101.00 all week -> earns $1.01 (compounded!).
    const events: SavingsLedgerEvent[] = [
      {
        id: 1,
        deltaCents: 10_000,
        type: 'deposit',
        refType: SAVINGS_REF_TRANSFER,
        refId: 'd-dst-1',
        createdAt: nyMidnightEpoch('2026-03-01') + 18 * 3600,
      },
      {
        id: 2,
        deltaCents: 100,
        type: 'interest',
        refType: SAVINGS_REF_INTEREST_WEEK,
        refId: '2026-03-02',
        createdAt: nyMidnightEpoch('2026-03-09') + 12 * 3600,
      },
    ];

    // Evaluate on Mon 2026-03-23 08:00 ET.
    const now = new Date((nyMidnightEpoch('2026-03-23') + 8 * 3600) * 1000);
    const result = evaluateSavingsInterest(events, now);

    expect(result.savingsCents).toBe(10_100);
    expect(result.lifetimeInterestCents).toBe(100);
    // 2026-03-02 already claimed; 2026-02-23 (3¢), 2026-03-09 ($1.00), and 2026-03-16 ($1.01) are unclaimed.
    expect(result.claimableWeeks.map((w) => [w.weekKey, w.interestCents])).toEqual([
      ['2026-02-23', 3],
      ['2026-03-09', 100],
      ['2026-03-16', 101],
    ]);
    expect(result.unclaimedInterestCents).toBe(204);
    expect(result.projectedInterestCents).toBe(101);
  });
});

describe('Savings API routes, idempotency, invariants, and access control', () => {
  it('supports deposit & withdraw round-trip with idempotency, conflict guard, and shop_open=0', async () => {
    await fundKid(ava.id, 3000);
    await env.DB.prepare('UPDATE users SET shop_open = 0 WHERE id = ?').bind(ava.id).run();

    // Deposit $15.00 from Spendable -> Savings
    const dep1 = await call('POST', '/api/me/savings/deposit', {
      as: ava,
      body: { amountCents: 1500, clientId: 'sav-dep-0001' },
    });
    expect(dep1.status).toBe(201);
    const depBody = (await dep1.json()) as {
      replay: boolean;
      amountCents: number;
      balanceCents: number;
      savingsCents: number;
    };
    expect(depBody).toMatchObject({
      replay: false,
      amountCents: 1500,
      balanceCents: 1500,
      savingsCents: 1500,
    });
    await expectDualLedgerInvariants(ava.id);

    // Exact replay returns 200 and does NOT double-deposit
    const depReplay = await call('POST', '/api/me/savings/deposit', {
      as: ava,
      body: { amountCents: 1500, clientId: 'sav-dep-0001' },
    });
    expect(depReplay.status).toBe(200);
    expect(((await depReplay.json()) as { replay: boolean }).replay).toBe(true);
    await expectDualLedgerInvariants(ava.id);

    // Reusing same clientId with a different amount returns 409 client_id_conflict
    const depConflict = await call('POST', '/api/me/savings/deposit', {
      as: ava,
      body: { amountCents: 500, clientId: 'sav-dep-0001' },
    });
    expect(depConflict.status).toBe(409);
    expect(await depConflict.json()).toEqual({ error: 'client_id_conflict' });

    // Withdraw $4.25 from Savings -> Spendable
    const wd1 = await call('POST', '/api/me/savings/withdraw', {
      as: ava,
      body: { amountCents: 425, clientId: 'sav-wd-0001' },
    });
    expect(wd1.status).toBe(201);
    expect(await wd1.json()).toMatchObject({
      replay: false,
      amountCents: 425,
      balanceCents: 1925,
      savingsCents: 1075,
    });
    await expectDualLedgerInvariants(ava.id);

    // Withdraw more than Savings balance -> 409 insufficient
    const wdOver = await call('POST', '/api/me/savings/withdraw', {
      as: ava,
      body: { amountCents: 1076, clientId: 'sav-wd-0002' },
    });
    expect(wdOver.status).toBe(409);
    expect(await wdOver.json()).toEqual({ error: 'insufficient' });
  });

  it('respects reserved Spendable funds and isolates siblings', async () => {
    await fundKid(ava.id, 1000);
    await fundKid(ben.id, 2000);
    const rewardId = await createReward(env.DB, {
      title: 'Ice cream',
      description: '',
      priceCents: 700,
      dailyLimit: 5,
      icon: null,
      sound: null,
      kidIds: [ava.id],
      now: Math.floor(Date.now() / 1000),
    });
    await requestRedemption(env.DB, {
      kidId: ava.id,
      rewardId,
      clientId: 'sav-res-red-1',
      comment: null,
      requestedBy: ava.id,
      now: new Date(),
    });

    // Ava has $10.00 balance, $7.00 reserved -> only $3.00 available to deposit
    const tooBig = await call('POST', '/api/me/savings/deposit', {
      as: ava,
      body: { amountCents: 400, clientId: 'sav-res-dep-1' },
    });
    expect(tooBig.status).toBe(409);

    const ok = await call('POST', '/api/me/savings/deposit', {
      as: ava,
      body: { amountCents: 300, clientId: 'sav-res-dep-2' },
    });
    expect(ok.status).toBe(201);
    await expectDualLedgerInvariants(ava.id, 700);

    // Sibling Ben cannot call parent preview routes for Ava
    const forbidden = await call('GET', `/api/admin/kids/${ava.id}/savings`, { as: ben });
    expect(forbidden.status).toBe(403);

    // Parent preview deposit records actor_id = parent.id
    const previewDep = await call('POST', `/api/admin/kids/${ben.id}/savings/deposit`, {
      as: parent,
      body: { amountCents: 500, clientId: 'sav-preview-dep-1' },
    });
    expect(previewDep.status).toBe(201);
    const savRow = await env.DB.prepare(
      `SELECT actor_id FROM savings_ledger WHERE kid_id = ? AND ref_id = 'sav-preview-dep-1'`,
    )
      .bind(ben.id)
      .first<{ actor_id: number }>();
    expect(savRow?.actor_id).toBe(parent.id);
    await expectDualLedgerInvariants(ben.id);
  });

  it('claims completed unclaimed weekly interest straight into Savings and prevents double-claim', async () => {
    await fundKid(ava.id, 2500);
    // Deposit $20.00 now, then backdate the deposit 15 days so at least 1 full Mon–Sun week completed.
    const dep = await call('POST', '/api/me/savings/deposit', {
      as: ava,
      body: { amountCents: 2000, clientId: 'sav-old-dep-1' },
    });
    expect(dep.status).toBe(201);
    const fifteenDaysAgo = Math.floor(Date.now() / 1000) - 15 * 86_400;
    await env.DB.prepare('UPDATE savings_ledger SET created_at = ? WHERE kid_id = ?')
      .bind(fifteenDaysAgo, ava.id)
      .run();

    // GET /api/me/balance surfaces ready interest count & cents
    const balRes = await call('GET', '/api/me/balance', { as: ava });
    expect(balRes.status).toBe(200);
    const bal = (await balRes.json()) as {
      balanceCents: number;
      savingsCents: number;
      savingsInterestReadyCents: number;
      savingsInterestReadyWeeks: number;
    };
    expect(bal.balanceCents).toBe(500);
    expect(bal.savingsCents).toBe(2000);
    expect(bal.savingsInterestReadyWeeks).toBeGreaterThanOrEqual(2);
    expect(bal.savingsInterestReadyCents).toBeGreaterThanOrEqual(20);
    expect(bal.savingsInterestReadyCents).toBeLessThanOrEqual(bal.savingsInterestReadyWeeks * 20);

    // Redeem interest -> credits Savings directly, Spendable unchanged
    const claim1 = await call('POST', '/api/me/savings/redeem-interest', { as: ava });
    expect(claim1.status).toBe(200);
    const claimed = (await claim1.json()) as {
      ok: true;
      redeemedCents: number;
      weeksCount: number;
      savingsCents: number;
    };
    expect(claimed.redeemedCents).toBe(bal.savingsInterestReadyCents);
    expect(claimed.savingsCents).toBe(2000 + bal.savingsInterestReadyCents);

    const dual = await expectDualLedgerInvariants(ava.id);
    expect(dual.balanceCents).toBe(500);
    expect(dual.savingsCents).toBe(2000 + bal.savingsInterestReadyCents);

    // Second tap returns 409 nothing_to_redeem
    const claim2 = await call('POST', '/api/me/savings/redeem-interest', { as: ava });
    expect(claim2.status).toBe(409);
    expect(await claim2.json()).toEqual({ error: 'nothing_to_redeem' });
  });
});

describe('Time Vault interoperability, Insights, History, and Chat', () => {
  it('opens a Time Vault from Savings, redeems to Savings, and keeps Insights/Activity/Chat accurate', async () => {
    await fundKid(ava.id, 3000);

    // Move $20.00 into Savings
    const dep = await call('POST', '/api/me/savings/deposit', {
      as: ava,
      body: { amountCents: 2000, clientId: 'interop-dep-1' },
    });
    expect(dep.status).toBe(201);

    // Open a $10.00 30-day Time Vault (+10% = $1.00 bonus) funded from Savings
    const buyRes = await call('POST', '/api/me/investments', {
      as: ava,
      body: {
        principalCents: 1000,
        durationDays: 30,
        clientId: 'interop-cd-buy-1',
        source: 'savings',
      },
    });
    expect(buyRes.status).toBe(201);
    const bought = (await buyRes.json()) as {
      id: number;
      source: string;
      balanceCents: number;
      savingsCents: number;
      investingCents: number;
    };
    expect(bought).toMatchObject({
      source: 'savings',
      balanceCents: 1000,
      savingsCents: 1000,
      investingCents: 1000,
    });
    await expectDualLedgerInvariants(ava.id);

    // Fast-forward maturity and redeem straight into Savings!
    await markInvestmentMatured(bought.id);
    const redeemRes = await call('POST', `/api/me/investments/${bought.id}/redeem`, {
      as: ava,
      body: { destination: 'savings' },
    });
    expect(redeemRes.status).toBe(200);
    const redeemed = (await redeemRes.json()) as {
      destination: string;
      balanceCents: number;
      savingsCents: number;
      investingCents: number;
      bonusCents: number;
    };
    expect(redeemed).toMatchObject({
      destination: 'savings',
      balanceCents: 1000,
      savingsCents: 2100,
      investingCents: 0,
      bonusCents: 100,
    });
    await expectDualLedgerInvariants(ava.id);

    // Insights overview: $30 allowance + $1 CD bonus = $31 earned, $0 spent, net worth = $31.
    const overviewRes = await call('GET', `/api/admin/insights/overview?days=30&kidId=${ava.id}`, {
      as: parent,
    });
    expect(overviewRes.status).toBe(200);
    const overview = (await overviewRes.json()) as {
      totals: {
        earnedCents: number;
        spentCents: number;
        currentBalanceCents: number;
        savingsCents: number;
        investingCents: number;
      };
      balanceSeries: { balancesCents: number[] }[];
    };
    expect(overview.totals).toMatchObject({
      earnedCents: 3100,
      spentCents: 0,
      currentBalanceCents: 1000,
      savingsCents: 2100,
      investingCents: 0,
    });
    const lastNetWorth = overview.balanceSeries[0]?.balancesCents.at(-1);
    expect(lastNetWorth).toBe(3100);

    // Parent Activity (kind=investment) includes Savings transfer and Savings-redeemed Time Vault
    const actRes = await call(
      'GET',
      `/api/admin/activity?days=30&kind=investment&kidId=${ava.id}`,
      {
        as: parent,
      },
    );
    expect(actRes.status).toBe(200);
    const activity = (await actRes.json()) as {
      items: { title: string; reviewComment: string | null }[];
    };
    expect(activity.items.some((i) => i.title === 'Moved to Savings')).toBe(true);
    expect(
      activity.items.some(
        (i) => i.title.includes('Time Vault redeemed') && i.reviewComment?.includes('to Savings'),
      ),
    ).toBe(true);

    // Chat context summary and queryInvestments include Savings details & enforce sibling isolation
    const avaActor = { id: ava.id, role: 'kid' as const, displayName: 'Ava' };
    const ctx = await getChatContextSummary(env.DB, avaActor);
    expect(ctx).toHaveLength(1);
    expect(ctx[0]?.savingsCents).toBe(2100);

    const invQuery = await queryInvestments(env.DB, avaActor, { kidId: ben.id });
    expect(invQuery.savings).toHaveLength(1);
    expect(invQuery.savings[0]?.kidName).toBe('Ava');
    expect(invQuery.savings[0]?.savingsCents).toBe(2100);
    expect(invQuery.items[0]?.fundingSource).toBe('savings');
    expect(invQuery.items[0]?.payoutDestination).toBe('savings');
  });

  it('returns principal to Spendable when cancelling a Savings-funded Time Vault early', async () => {
    await fundKid(ava.id, 1500);
    await call('POST', '/api/me/savings/deposit', {
      as: ava,
      body: { amountCents: 1000, clientId: 'cancel-sav-dep-1' },
    });
    const buy = await call('POST', '/api/me/investments', {
      as: ava,
      body: {
        principalCents: 500,
        durationDays: 14,
        clientId: 'cancel-sav-buy-1',
        source: 'savings',
      },
    });
    const { id } = (await buy.json()) as { id: number };

    const cancel = await call('POST', `/api/me/investments/${id}/cancel`, { as: ava });
    expect(cancel.status).toBe(200);
    expect(await cancel.json()).toMatchObject({
      ok: true,
      principalCents: 500,
      balanceCents: 1000,
      savingsCents: 500,
      investingCents: 0,
    });
    await expectDualLedgerInvariants(ava.id);
  });

  it('does not pay fabricated interest when savings_ledger exceeds 2,000 rows and withdraws to $0', async () => {
    // Seed Week 1 (2026-11-30): deposit $100, plus 1,999 tiny +1c/-1c moves so row #2,000 ends at
    // $100, then withdraw the entire $100 on row #2,001 in Week 1 so Week 2 has a $0 balance.
    const week1Start = nyMidnightEpoch('2026-11-30');
    const stmts: D1PreparedStatement[] = [];
    stmts.push(
      env.DB.prepare(
        `INSERT INTO savings_ledger (kid_id, delta_cents, type, ref_type, ref_id, actor_id, created_at)
         VALUES (?, 10000, 'deposit', ?, 'overflow-init', ?, ?)`,
      ).bind(ava.id, SAVINGS_REF_TRANSFER, ava.id, week1Start + 10),
    );
    for (let i = 0; i < 1998; i += 1) {
      const delta = i % 2 === 0 ? 1 : -1;
      const type = delta > 0 ? 'deposit' : 'withdraw';
      stmts.push(
        env.DB.prepare(
          `INSERT INTO savings_ledger (kid_id, delta_cents, type, ref_type, ref_id, actor_id, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        ).bind(
          ava.id,
          delta,
          type,
          SAVINGS_REF_TRANSFER,
          `overflow-noise-${i}`,
          ava.id,
          week1Start + 20 + i,
        ),
      );
    }
    // Row #2,000 is the interest claim for Week 1; row #2,001 withdraws the entire balance to $0.
    stmts.push(
      env.DB.prepare(
        `INSERT INTO savings_ledger (kid_id, delta_cents, type, ref_type, ref_id, actor_id, created_at)
         VALUES (?, 100, 'interest', ?, '2026-11-30', ?, ?)`,
      ).bind(ava.id, SAVINGS_REF_INTEREST_WEEK, ava.id, week1Start + 2500),
      env.DB.prepare(
        `INSERT INTO savings_ledger (kid_id, delta_cents, type, ref_type, ref_id, actor_id, created_at)
         VALUES (?, -10100, 'withdraw', ?, 'overflow-drain', ?, ?)`,
      ).bind(ava.id, SAVINGS_REF_TRANSFER, ava.id, week1Start + 3000),
      env.DB.prepare(
        `UPDATE users SET savings_cents = (SELECT COALESCE(SUM(delta_cents), 0) FROM savings_ledger WHERE kid_id = ?) WHERE id = ?`,
      ).bind(ava.id, ava.id),
    );
    // Execute in chunks of 200 statements to stay comfortably within D1 batch sizes.
    for (let i = 0; i < stmts.length; i += 200) {
      await env.DB.batch(stmts.slice(i, i + 200));
    }

    // Evaluate two weeks later (Monday 2026-12-14): Week 2 (2026-12-07) had a $0 balance all week!
    const evalNow = new Date('2026-12-14T15:00:00Z');
    const { evaluated, recentActivity, truncated } = await evaluateKidSavings(
      env.DB,
      ava.id,
      evalNow,
    );
    expect(truncated).toBe(false);
    expect(evaluated.savingsCents).toBe(0);
    expect(evaluated.claimableWeeks).toEqual([]);
    expect(evaluated.unclaimedInterestCents).toBe(0);
    expect(evaluated.lifetimeInterestCents).toBe(100);
    expect(recentActivity[0]?.refId).toBe('overflow-drain');

    const redeem = await redeemSavingsInterest(env.DB, {
      kidId: ava.id,
      actorId: ava.id,
      now: evalNow,
    });
    expect(redeem).toEqual({ ok: false, reason: 'nothing_to_redeem' });
  });

  it('rate-limits rapid Savings deposits/withdrawals with 429 while allowing idempotent replays', async () => {
    await fundKid(ava.id, 10_000);
    for (let i = 0; i < MAX_SAVINGS_TRANSFERS_PER_WINDOW; i += 1) {
      const res = await call('POST', '/api/me/savings/deposit', {
        as: ava,
        body: { amountCents: 1, clientId: `rl-savings-dep-${String(i).padStart(3, '0')}` },
      });
      expect(res.status).toBe(201);
    }

    // Next fresh transfer in the same 15-minute window is rejected with 429.
    const blocked = await call('POST', '/api/me/savings/deposit', {
      as: ava,
      body: { amountCents: 1, clientId: 'rl-savings-dep-over-limit' },
    });
    expect(blocked.status).toBe(429);
    expect(await blocked.json()).toEqual({ error: 'too_many_requests' });

    // Replaying an earlier committed clientId still returns 200 cleanly.
    const replay = await call('POST', '/api/me/savings/deposit', {
      as: ava,
      body: { amountCents: 1, clientId: 'rl-savings-dep-000' },
    });
    expect(replay.status).toBe(200);
  });

  it('supports per-kid Auto-Save rules (percent and keep_spendable) atomically on approval (#28)', async () => {
    // 1. Validation & role enforcement on PUT /api/me/savings/auto-save
    for (const bad of [
      {},
      { mode: 'bogus', value: 10 },
      { mode: 'percent', value: 0 },
      { mode: 'percent', value: 101 },
      { mode: 'keep_spendable', value: -1 },
      { mode: 'keep_spendable', value: 100_001 },
    ]) {
      const r = await call('PUT', '/api/me/savings/auto-save', { as: ava, body: bad });
      expect(r.status).toBe(400);
    }
    expect(
      (
        await call('PUT', '/api/me/savings/auto-save', {
          as: parent,
          body: { mode: 'percent', value: 50 },
        })
      ).status,
    ).toBe(404);

    // 2. Ava enables 50% Auto-Save; Ben stays off (sibling isolation).
    const setPct = await call('PUT', '/api/me/savings/auto-save', {
      as: ava,
      body: { mode: 'percent', value: 50 },
    });
    expect(setPct.status).toBe(200);
    expect(await setPct.json()).toEqual({ ok: true, autoSave: { mode: 'percent', value: 50 } });

    const savSummary = (await (await call('GET', '/api/me/savings', { as: ava })).json()) as {
      autoSave: { mode: string; value: number };
    };
    expect(savSummary.autoSave).toEqual({ mode: 'percent', value: 50 });

    // Create a $1.00 chore assigned to Ava and Ben.
    const createRes = await call('POST', '/api/admin/chores', {
      as: parent,
      body: {
        title: 'Auto-save chore',
        valueCents: 100,
        maxPerPeriod: 5,
        kind: 'recurring',
        cadence: { type: 'daily' },
        kidIds: [ava.id, ben.id],
      },
    });
    expect(createRes.status).toBe(201);

    const avaChores = (await (await call('GET', '/api/me/chores', { as: ava })).json()) as {
      chores: { id: number }[];
    };
    const benChores = (await (await call('GET', '/api/me/chores', { as: ben })).json()) as {
      chores: { id: number }[];
    };
    const subAva = (await (
      await call('POST', `/api/me/chores/${avaChores.chores[0]!.id}/submit`, {
        as: ava,
        body: { clientId: 'autosave-chore-ava-1' },
      })
    ).json()) as { id: number };
    const subBen = (await (
      await call('POST', `/api/me/chores/${benChores.chores[0]!.id}/submit`, {
        as: ben,
        body: { clientId: 'autosave-chore-ben-1' },
      })
    ).json()) as { id: number };

    // Approve Ava's $1.00 chore -> $0.50 stays Spendable, $0.50 moves atomically to Savings!
    const appAva = await call('POST', `/api/admin/submissions/${subAva.id}/approve`, {
      as: parent,
      body: {},
    });
    expect(appAva.status).toBe(200);
    expect(await appAva.json()).toEqual({ ok: true, centsAwarded: 100, autoSavedCents: 50 });

    // Approve Ben's $1.00 chore -> $1.00 stays Spendable, $0.00 in Savings.
    const appBen = await call('POST', `/api/admin/submissions/${subBen.id}/approve`, {
      as: parent,
      body: {},
    });
    expect(appBen.status).toBe(200);
    expect(await appBen.json()).toEqual({ ok: true, centsAwarded: 100, autoSavedCents: 0 });

    const avaAfter = await expectDualLedgerInvariants(ava.id);
    expect(avaAfter).toEqual({ balanceCents: 50, savingsCents: 50 });
    const benAfter = await expectDualLedgerInvariants(ben.id);
    expect(benAfter).toEqual({ balanceCents: 100, savingsCents: 0 });

    // 3. Parent switches Ava via View-as-kid twin to keep_spendable = $1.00 (100 cents).
    const setKeep = await call('PUT', `/api/admin/kids/${ava.id}/savings/auto-save`, {
      as: parent,
      body: { mode: 'keep_spendable', value: 100 },
    });
    expect(setKeep.status).toBe(200);
    expect(await setKeep.json()).toEqual({
      ok: true,
      autoSave: { mode: 'keep_spendable', value: 100 },
    });

    // Ava requests a $2.00 bonus -> post-credit Spendable is $2.50 -> keeps $1.00, sweeps $1.50!
    const bonReq = (await (
      await call('POST', '/api/me/bonus-requests', {
        as: ava,
        body: { clientId: 'autosave-bonus-ava-1', amountCents: 200, comment: 'Helped clean' },
      })
    ).json()) as { id: number };
    const bonApp = await call('POST', `/api/admin/bonus-requests/${bonReq.id}/approve`, {
      as: parent,
      body: {},
    });
    expect(bonApp.status).toBe(200);
    expect(await bonApp.json()).toEqual({ ok: true, amountCents: 200, autoSavedCents: 150 });

    const avaFinal = await expectDualLedgerInvariants(ava.id);
    expect(avaFinal).toEqual({ balanceCents: 100, savingsCents: 200 });

    // Insights excludes internal auto-save deposits from earned/spent totals (earned = $3.00, spent = $0).
    const overview = (await (
      await call('GET', `/api/admin/insights/overview?days=30&kidId=${ava.id}`, { as: parent })
    ).json()) as {
      totals: {
        earnedCents: number;
        spentCents: number;
        currentBalanceCents: number;
        savingsCents: number;
      };
    };
    expect(overview.totals).toMatchObject({
      earnedCents: 300,
      spentCents: 0,
      currentBalanceCents: 100,
      savingsCents: 200,
    });
  });

  it('handles concurrent double-deposit, double-withdraw, and double-interest-claim safely', async () => {
    await fundKid(ava.id, 1500);

    // 1. Concurrent identical double-submit (same clientId) deposits once and returns 201/200.
    const [depA, depB] = await Promise.all([
      call('POST', '/api/me/savings/deposit', {
        as: ava,
        body: { amountCents: 500, clientId: 'conc-dep-idem-1' },
      }),
      call('POST', '/api/me/savings/deposit', {
        as: ava,
        body: { amountCents: 500, clientId: 'conc-dep-idem-1' },
      }),
    ]);
    expect([depA.status, depB.status].sort()).toEqual([200, 201]);
    const postDepIdem = await expectDualLedgerInvariants(ava.id);
    expect(postDepIdem).toEqual({ balanceCents: 1000, savingsCents: 500 });

    // 2. Competing concurrent deposits with different clientIds when balance only covers one.
    // Ava has $10.00 balance; two requests try to deposit $7.00 each.
    const [compA, compB] = await Promise.all([
      call('POST', '/api/me/savings/deposit', {
        as: ava,
        body: { amountCents: 700, clientId: 'conc-dep-comp-A' },
      }),
      call('POST', '/api/me/savings/deposit', {
        as: ava,
        body: { amountCents: 700, clientId: 'conc-dep-comp-B' },
      }),
    ]);
    expect([compA.status, compB.status].sort()).toEqual([201, 409]);
    const postComp = await expectDualLedgerInvariants(ava.id);
    expect(postComp).toEqual({ balanceCents: 300, savingsCents: 1200 });

    // 3. Competing concurrent withdrawals when savings balance only covers one.
    // Ava has $12.00 savings; two requests try to withdraw $8.00 each.
    const [wdA, wdB] = await Promise.all([
      call('POST', '/api/me/savings/withdraw', {
        as: ava,
        body: { amountCents: 800, clientId: 'conc-wd-comp-A' },
      }),
      call('POST', '/api/me/savings/withdraw', {
        as: ava,
        body: { amountCents: 800, clientId: 'conc-wd-comp-B' },
      }),
    ]);
    expect([wdA.status, wdB.status].sort()).toEqual([201, 409]);
    const postWd = await expectDualLedgerInvariants(ava.id);
    expect(postWd).toEqual({ balanceCents: 1100, savingsCents: 400 });

    // 4. Competing concurrent interest redemption: exactly one succeeds, other gets 409 nothing_to_redeem.
    const fifteenDaysAgo = Math.floor(Date.now() / 1000) - 15 * 86_400;
    await env.DB.prepare('UPDATE savings_ledger SET created_at = ? WHERE kid_id = ?')
      .bind(fifteenDaysAgo, ava.id)
      .run();

    const [claimA, claimB] = await Promise.all([
      call('POST', '/api/me/savings/redeem-interest', { as: ava }),
      call('POST', '/api/me/savings/redeem-interest', { as: ava }),
    ]);
    expect([claimA.status, claimB.status].sort()).toEqual([200, 409]);
    await expectDualLedgerInvariants(ava.id);
  });
});
