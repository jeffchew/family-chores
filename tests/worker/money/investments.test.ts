// End-to-end tests for Kid Investments / Time Vault CDs (ADR 0034). Permanent.
//
// Why this exists: proves preset validation & exact-cent math, atomic buy/cancel/redeem ledger
// invariants (I1/I2), idempotency, max-10 active cap, availability when shop_open = 0, sibling
// isolation (ADR 0003), parent "View as kid" audit attribution (ADR 0022, ADR 0005), principal-
// neutral Insights accounting & Investments tab payloads, History & Ledger filtering, and the
// read-only Gemini assistant `query_investments` tool.
import { env } from 'cloudflare:workers';
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../../src/worker';
import type { AppEnv } from '../../../src/worker/bindings';
import {
  computeInvestmentBonusCents,
  INVESTMENT_AMOUNT_PRESETS_CENTS,
  INVESTMENT_TERM_PRESETS,
  MAX_ACTIVE_INVESTMENTS,
} from '../../../src/worker/domain/investments';
import type { Mailer } from '../../../src/worker/services/mailer';
import { adjustKidMoney } from '../../../src/worker/repositories/adjustments';
import {
  getChatContextSummary,
  queryInvestments,
} from '../../../src/worker/repositories/chatQueries';
import { createReward } from '../../../src/worker/repositories/rewards';
import { requestRedemption } from '../../../src/worker/repositories/redemptions';
import type { Fetcher } from '../../../src/worker/routes/androidRelease';
import { call, resetAuthTables, signedIn, type Caller } from '../../helpers';

const silentMailer: Mailer = {
  async sendLoginCode() {},
  async sendAndroidRelease() {},
};

let parent: Caller;
let ava: Caller;
let ben: Caller;
let fundSeq = 0;

/** Credits a kid's balance cleanly via a parent adjustment so ledger invariant I1 holds. */
async function fundKid(kidId: number, amountCents: number, reason = 'Allowance'): Promise<void> {
  fundSeq += 1;
  await adjustKidMoney(env.DB, {
    kidId,
    deltaCents: amountCents,
    reason,
    note: null,
    category: null,
    clientId: `fund-${kidId}-${fundSeq}`,
    actorId: parent.id,
    now: new Date(),
  });
}

/** Verifies invariants I1 (balance_cents === SUM(point_ledger)) and I2 (reserved_cents >= 0). */
async function expectLedgerInvariants(kidId: number, expectedReservedCents = 0): Promise<void> {
  const user = await env.DB.prepare('SELECT balance_cents, reserved_cents FROM users WHERE id = ?')
    .bind(kidId)
    .first<{ balance_cents: number; reserved_cents: number }>();
  const sum = await env.DB.prepare(
    'SELECT COALESCE(SUM(delta_cents), 0) AS total FROM point_ledger WHERE kid_id = ?',
  )
    .bind(kidId)
    .first<{ total: number }>();
  expect(user).not.toBeNull();
  expect(user!.balance_cents).toBe(sum!.total);
  expect(user!.reserved_cents).toBe(expectedReservedCents);
}

/** Fast-forwards an investment's created_at and matures_at in the test DB so it is matured now. */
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

describe('preset math and validation', () => {
  it('produces exact integer cents for every v1 preset amount x duration combination', () => {
    const expected: Record<string, number> = {
      '500x14': 20,
      '500x30': 50,
      '500x90': 175,
      '1000x14': 40,
      '1000x30': 100,
      '1000x90': 350,
      '2000x14': 80,
      '2000x30': 200,
      '2000x90': 700,
      '5000x14': 200,
      '5000x30': 500,
      '5000x90': 1750,
    };
    for (const principal of INVESTMENT_AMOUNT_PRESETS_CENTS) {
      for (const term of INVESTMENT_TERM_PRESETS) {
        expect((principal * term.bonusBps) % 10_000).toBe(0);
        const bonus = computeInvestmentBonusCents(principal, term.bonusBps);
        expect(Number.isInteger(bonus)).toBe(true);
        expect(bonus).toBe(expected[`${principal}x${term.durationDays}`]);
      }
    }
  });

  it('rejects non-preset amounts, non-preset durations, and invalid clientIds with 400', async () => {
    await fundKid(ava.id, 10000);
    const badBodies = [
      { principalCents: 750, durationDays: 14, clientId: 'inv-bad-amt-1' },
      { principalCents: 100, durationDays: 30, clientId: 'inv-bad-amt-2' },
      { principalCents: 500, durationDays: 7, clientId: 'inv-bad-dur-1' },
      { principalCents: 500, durationDays: 60, clientId: 'inv-bad-dur-2' },
      { principalCents: 500, durationDays: 14, clientId: 'short' },
      { principalCents: 500.5, durationDays: 14, clientId: 'inv-bad-float' },
    ];
    for (const body of badBodies) {
      const res = await call('POST', '/api/me/investments', { as: ava, body });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'invalid_input' });
    }
  });
});

describe('buy, idempotency, caps, reserved funds, and shop_open independence', () => {
  it('buys a preset Time Vault even when shop_open = 0, updates balance & investing totals, and keeps I1/I2', async () => {
    await fundKid(ava.id, 2500);
    await env.DB.prepare('UPDATE users SET shop_open = 0 WHERE id = ?').bind(ava.id).run();

    const buyRes = await call('POST', '/api/me/investments', {
      as: ava,
      body: { principalCents: 1000, durationDays: 30, clientId: 'inv-buy-0001' },
    });
    expect(buyRes.status).toBe(201);
    const created = (await buyRes.json()) as {
      id: number;
      replay: boolean;
      principalCents: number;
      bonusCents: number;
      maturityCents: number;
      balanceCents: number;
      investingCents: number;
    };
    expect(created.replay).toBe(false);
    expect(created.principalCents).toBe(1000);
    expect(created.bonusCents).toBe(100);
    expect(created.maturityCents).toBe(1100);
    expect(created.balanceCents).toBe(1500);
    expect(created.investingCents).toBe(1000);

    await expectLedgerInvariants(ava.id, 0);

    // /api/me/balance reflects spendable balance and active investing principal.
    const bal = await (await call('GET', '/api/me/balance', { as: ava })).json();
    expect(bal).toEqual({
      balanceCents: 1500,
      investingCents: 1000,
      readyInvestmentsCount: 0,
      savingsCents: 0,
      savingsInterestReadyCents: 0,
      savingsInterestReadyWeeks: 0,
    });

    // Parent Home also shows currently investing for the kid.
    const home = (await (await call('GET', '/api/admin/home', { as: parent })).json()) as {
      kids: { id: number; balanceCents: number; investingCents: number }[];
    };
    const avaHome = home.kids.find((k) => k.id === ava.id);
    expect(avaHome?.balanceCents).toBe(1500);
    expect(avaHome?.investingCents).toBe(1000);
  });

  it('replays identical clientId as 200 without double-debiting, and rejects mismatched clientId reuse with 409', async () => {
    await fundKid(ava.id, 3000);

    const first = await call('POST', '/api/me/investments', {
      as: ava,
      body: { principalCents: 1000, durationDays: 14, clientId: 'inv-idem-0001' },
    });
    expect(first.status).toBe(201);
    const firstBody = (await first.json()) as { id: number; balanceCents: number };

    const replay = await call('POST', '/api/me/investments', {
      as: ava,
      body: { principalCents: 1000, durationDays: 14, clientId: 'inv-idem-0001' },
    });
    expect(replay.status).toBe(200);
    const replayBody = (await replay.json()) as {
      id: number;
      replay: boolean;
      balanceCents: number;
    };
    expect(replayBody.id).toBe(firstBody.id);
    expect(replayBody.replay).toBe(true);
    expect(replayBody.balanceCents).toBe(2000);

    const conflict = await call('POST', '/api/me/investments', {
      as: ava,
      body: { principalCents: 2000, durationDays: 14, clientId: 'inv-idem-0001' },
    });
    expect(conflict.status).toBe(409);
    expect(await conflict.json()).toEqual({ error: 'client_id_conflict' });

    await expectLedgerInvariants(ava.id, 0);
  });

  it('respects reserved_cents from pending rewards so reserved money cannot be invested', async () => {
    await fundKid(ava.id, 1000);
    const rewardId = await createReward(env.DB, {
      title: 'Ice cream',
      description: '',
      priceCents: 600,
      dailyLimit: 1,
      icon: null,
      kidIds: [ava.id],
      now: Math.floor(Date.now() / 1000),
    });
    const req = await requestRedemption(env.DB, {
      kidId: ava.id,
      rewardId,
      clientId: 'red-hold-0001',
      comment: null,
      now: new Date(),
    });
    expect(req.ok).toBe(true);

    // Balance is $10.00, reserved is $6.00 -> available is $4.00, so a $5 CD must fail.
    const res = await call('POST', '/api/me/investments', {
      as: ava,
      body: { principalCents: 500, durationDays: 14, clientId: 'inv-resv-0001' },
    });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'insufficient' });
    await expectLedgerInvariants(ava.id, 600);
  });

  it('enforces the max-10 active Time Vaults soft cap per kid', async () => {
    await fundKid(ava.id, 10_000);
    for (let i = 0; i < MAX_ACTIVE_INVESTMENTS; i += 1) {
      const res = await call('POST', '/api/me/investments', {
        as: ava,
        body: { principalCents: 500, durationDays: 14, clientId: `inv-cap-000${i}` },
      });
      expect(res.status).toBe(201);
    }

    const eleventh = await call('POST', '/api/me/investments', {
      as: ava,
      body: { principalCents: 500, durationDays: 14, clientId: 'inv-cap-0011' },
    });
    expect(eleventh.status).toBe(409);
    expect(await eleventh.json()).toEqual({ error: 'max_active_reached' });
    await expectLedgerInvariants(ava.id, 0);
  });
});

describe('early cancel, maturity redemption, double-redeem guard, and sibling isolation', () => {
  it('cancels an unmatured Time Vault returning 100% principal with no bonus, and blocks cancel once matured', async () => {
    await fundKid(ava.id, 2000);
    const buy = (await (
      await call('POST', '/api/me/investments', {
        as: ava,
        body: { principalCents: 1000, durationDays: 90, clientId: 'inv-can-0001' },
      })
    ).json()) as { id: number };

    // Redeem before maturity fails.
    const earlyRedeem = await call('POST', `/api/me/investments/${buy.id}/redeem`, { as: ava });
    expect(earlyRedeem.status).toBe(409);
    expect(await earlyRedeem.json()).toEqual({ error: 'not_matured' });

    // Cancel returns full $10.00 principal.
    const cancel = await call('POST', `/api/me/investments/${buy.id}/cancel`, { as: ava });
    expect(cancel.status).toBe(200);
    expect(await cancel.json()).toEqual({
      ok: true,
      id: buy.id,
      principalCents: 1000,
      balanceCents: 2000,
      savingsCents: 0,
      investingCents: 0,
    });
    await expectLedgerInvariants(ava.id, 0);

    // Second cancel fails.
    const cancelAgain = await call('POST', `/api/me/investments/${buy.id}/cancel`, { as: ava });
    expect(cancelAgain.status).toBe(409);
    expect(await cancelAgain.json()).toEqual({ error: 'not_active' });

    // Buy a second vault, mature it, and prove cancel is refused with already_matured.
    const buy2 = (await (
      await call('POST', '/api/me/investments', {
        as: ava,
        body: { principalCents: 500, durationDays: 14, clientId: 'inv-can-0002' },
      })
    ).json()) as { id: number };
    await markInvestmentMatured(buy2.id);

    const cancelMatured = await call('POST', `/api/me/investments/${buy2.id}/cancel`, { as: ava });
    expect(cancelMatured.status).toBe(409);
    expect(await cancelMatured.json()).toEqual({ error: 'already_matured' });
  });

  it('redeems a matured Time Vault crediting principal + bonus atomically and blocks double-redeem', async () => {
    await fundKid(ava.id, 2000);
    const buy = (await (
      await call('POST', '/api/me/investments', {
        as: ava,
        body: { principalCents: 2000, durationDays: 90, clientId: 'inv-red-0001' },
      })
    ).json()) as { id: number };

    await markInvestmentMatured(buy.id);

    // Balance endpoint now reports readyInvestmentsCount = 1.
    expect(await (await call('GET', '/api/me/balance', { as: ava })).json()).toEqual({
      balanceCents: 0,
      investingCents: 2000,
      readyInvestmentsCount: 1,
      savingsCents: 0,
      savingsInterestReadyCents: 0,
      savingsInterestReadyWeeks: 0,
    });

    const redeem = await call('POST', `/api/me/investments/${buy.id}/redeem`, { as: ava });
    expect(redeem.status).toBe(200);
    expect(await redeem.json()).toEqual({
      ok: true,
      id: buy.id,
      destination: 'spendable',
      principalCents: 2000,
      bonusCents: 700,
      maturityCents: 2700,
      durationDays: 90,
      balanceCents: 2700,
      savingsCents: 0,
      investingCents: 0,
    });
    await expectLedgerInvariants(ava.id, 0);

    // Active list is now empty and lifetimeBonusCents is 700.
    const list = (await (await call('GET', '/api/me/investments', { as: ava })).json()) as {
      active: unknown[];
      lifetimeBonusCents: number;
      balanceCents: number;
      investingCents: number;
    };
    expect(list.active).toHaveLength(0);
    expect(list.lifetimeBonusCents).toBe(700);
    expect(list.balanceCents).toBe(2700);
    expect(list.investingCents).toBe(0);

    // Double-redeem fails cleanly.
    const again = await call('POST', `/api/me/investments/${buy.id}/redeem`, { as: ava });
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ error: 'already_redeemed' });
    await expectLedgerInvariants(ava.id, 0);
  });

  it('enforces sibling isolation across investments and kid investment insights (ADR 0003)', async () => {
    await fundKid(ava.id, 1000);
    const buy = (await (
      await call('POST', '/api/me/investments', {
        as: ava,
        body: { principalCents: 1000, durationDays: 30, clientId: 'inv-iso-0001' },
      })
    ).json()) as { id: number };
    await markInvestmentMatured(buy.id);

    // Ben sees zero investments on list and insights, and gets 404 touching Ava's CD.
    const benList = (await (await call('GET', '/api/me/investments', { as: ben })).json()) as {
      active: unknown[];
      investingCents: number;
    };
    expect(benList.active).toHaveLength(0);
    expect(benList.investingCents).toBe(0);

    expect((await call('POST', `/api/me/investments/${buy.id}/redeem`, { as: ben })).status).toBe(
      404,
    );
    expect((await call('POST', `/api/me/investments/${buy.id}/cancel`, { as: ben })).status).toBe(
      404,
    );

    const benInsights = (await (
      await call('GET', '/api/me/insights/investments', { as: ben })
    ).json()) as {
      totals: { investingCents: number; activeCount: number };
      active: unknown[];
    };
    expect(benInsights.totals.investingCents).toBe(0);
    expect(benInsights.totals.activeCount).toBe(0);
    expect(benInsights.active).toHaveLength(0);
  });

  it('handles concurrent double-buy, double-redeem, and double-cancel with zero race conditions', async () => {
    await fundKid(ava.id, 1500);

    // 1. Competing concurrent Time Vault buys when balance covers only one ($10 out of $15).
    const [buyA, buyB] = await Promise.all([
      call('POST', '/api/me/investments', {
        as: ava,
        body: { principalCents: 1000, durationDays: 14, clientId: 'conc-inv-comp-A' },
      }),
      call('POST', '/api/me/investments', {
        as: ava,
        body: { principalCents: 1000, durationDays: 14, clientId: 'conc-inv-comp-B' },
      }),
    ]);
    expect([buyA.status, buyB.status].sort()).toEqual([201, 409]);
    await expectLedgerInvariants(ava.id, 0);

    const successfulBuy = buyA.status === 201 ? buyA : buyB;
    const { id: inv1Id } = (await successfulBuy.json()) as { id: number };

    // 2. Competing concurrent redemption of a matured Time Vault (e.g. kid double-tap or kid + parent).
    await markInvestmentMatured(inv1Id);
    const [redA, redB] = await Promise.all([
      call('POST', `/api/me/investments/${inv1Id}/redeem`, { as: ava }),
      call('POST', `/api/me/investments/${inv1Id}/redeem`, { as: ava }),
    ]);
    expect([redA.status, redB.status].sort()).toEqual([200, 409]);
    // Principal $10.00 + $0.40 bonus returned -> spendable is $15.40.
    await expectLedgerInvariants(ava.id, 0);

    // 3. Competing concurrent cancellation of an active Time Vault.
    const buy2 = await call('POST', '/api/me/investments', {
      as: ava,
      body: { principalCents: 500, durationDays: 30, clientId: 'conc-inv-can-1' },
    });
    expect(buy2.status).toBe(201);
    const { id: inv2Id } = (await buy2.json()) as { id: number };

    const [canA, canB] = await Promise.all([
      call('POST', `/api/me/investments/${inv2Id}/cancel`, { as: ava }),
      call('POST', `/api/me/investments/${inv2Id}/cancel`, { as: ava }),
    ]);
    expect([canA.status, canB.status].sort()).toEqual([200, 409]);
    await expectLedgerInvariants(ava.id, 0);
  });
});

describe('parent View-as-kid parity and audit attribution (ADR 0022, ADR 0005)', () => {
  it('stamps the parent user id on created_by, resolved_by, and point_ledger.actor_id', async () => {
    await fundKid(ava.id, 2000);

    // Parent opens a Time Vault on Ava's behalf while previewing as Ava.
    const buyRes = await call('POST', `/api/admin/kids/${ava.id}/investments`, {
      as: parent,
      body: { principalCents: 500, durationDays: 14, clientId: 'inv-par-0001' },
    });
    expect(buyRes.status).toBe(201);
    const inv1 = (await buyRes.json()) as { id: number };

    await markInvestmentMatured(inv1.id);
    const redeemRes = await call(
      'POST',
      `/api/admin/kids/${ava.id}/investments/${inv1.id}/redeem`,
      {
        as: parent,
      },
    );
    expect(redeemRes.status).toBe(200);

    const row1 = await env.DB.prepare(
      'SELECT created_by, resolved_by, status FROM investments WHERE id = ?',
    )
      .bind(inv1.id)
      .first<{ created_by: number; resolved_by: number; status: string }>();
    expect(row1).toEqual({ created_by: parent.id, resolved_by: parent.id, status: 'redeemed' });

    const ledger1 = await env.DB.prepare(
      `SELECT ref_type, actor_id, delta_cents FROM point_ledger
       WHERE ref_id = ? AND ref_type LIKE 'investment_%'
       ORDER BY id ASC`,
    )
      .bind(inv1.id)
      .all<{ ref_type: string; actor_id: number; delta_cents: number }>();
    expect(ledger1.results).toEqual([
      { ref_type: 'investment_buy', actor_id: parent.id, delta_cents: -500 },
      { ref_type: 'investment_principal', actor_id: parent.id, delta_cents: 500 },
      { ref_type: 'investment_bonus', actor_id: parent.id, delta_cents: 20 },
    ]);

    // Also verify cancel stamps parent.id in resolved_by and ledger actor_id.
    const buy2Res = await call('POST', `/api/admin/kids/${ava.id}/investments`, {
      as: parent,
      body: { principalCents: 1000, durationDays: 30, clientId: 'inv-par-0002' },
    });
    const inv2 = (await buy2Res.json()) as { id: number };
    const cancelRes = await call(
      'POST',
      `/api/admin/kids/${ava.id}/investments/${inv2.id}/cancel`,
      {
        as: parent,
      },
    );
    expect(cancelRes.status).toBe(200);

    const row2 = await env.DB.prepare('SELECT resolved_by, status FROM investments WHERE id = ?')
      .bind(inv2.id)
      .first<{ resolved_by: number; status: string }>();
    expect(row2).toEqual({ resolved_by: parent.id, status: 'cancelled' });

    const cancelLedger = await env.DB.prepare(
      `SELECT actor_id, delta_cents FROM point_ledger
       WHERE ref_id = ? AND ref_type = 'investment_cancel'`,
    )
      .bind(inv2.id)
      .first<{ actor_id: number; delta_cents: number }>();
    expect(cancelLedger).toEqual({ actor_id: parent.id, delta_cents: 1000 });
    await expectLedgerInvariants(ava.id, 0);
  });
});

describe('Insights accounting, Investments insights tab, and Parent History & Ledger filters', () => {
  it('excludes investment principal moves from earned/spent/spendingBreakdown while counting bonuses as earned and preserving total value', async () => {
    // Seed Ava with $30.00 earned.
    await fundKid(ava.id, 3000, 'Allowance');

    // Buy 3 Time Vaults:
    // 1. $10 for 30d -> redeemed (+$1.00 bonus)
    // 2. $5 for 14d -> cancelled (no bonus)
    // 3. $10 for 90d -> stays active (+$3.50 pending bonus)
    const b1 = (await (
      await call('POST', '/api/me/investments', {
        as: ava,
        body: { principalCents: 1000, durationDays: 30, clientId: 'inv-ins-0001' },
      })
    ).json()) as { id: number };
    await markInvestmentMatured(b1.id);
    await call('POST', `/api/me/investments/${b1.id}/redeem`, { as: ava });

    const b2 = (await (
      await call('POST', '/api/me/investments', {
        as: ava,
        body: { principalCents: 500, durationDays: 14, clientId: 'inv-ins-0002' },
      })
    ).json()) as { id: number };
    await call('POST', `/api/me/investments/${b2.id}/cancel`, { as: ava });

    await call('POST', '/api/me/investments', {
      as: ava,
      body: { principalCents: 1000, durationDays: 90, clientId: 'inv-ins-0003' },
    });

    // Spendable = $30 + $1 bonus - $10 active = $21.00; Total value = $31.00.
    // Earned = $30.00 + $1.00 bonus = $31.00; Spent = $0 (principal moves are NOT spending!).
    const kidOverview = (await (
      await call('GET', '/api/me/insights?days=30', { as: ava })
    ).json()) as {
      motivation: { earnedCents: number; spentCents: number };
      balanceHistory: { balancesCents: number[] };
      spendingBreakdown: unknown[];
    };
    expect(kidOverview.motivation.earnedCents).toBe(3100);
    expect(kidOverview.motivation.spentCents).toBe(0);
    expect(kidOverview.spendingBreakdown).toHaveLength(0);
    const lastBalance =
      kidOverview.balanceHistory.balancesCents[kidOverview.balanceHistory.balancesCents.length - 1];
    expect(lastBalance).toBe(3100);

    const parentOverview = (await (
      await call('GET', `/api/admin/insights/overview?days=30&kidId=${ava.id}`, { as: parent })
    ).json()) as {
      totals: { earnedCents: number; spentCents: number; investingCents: number };
      spendingBreakdown: unknown[];
    };
    expect(parentOverview.totals.earnedCents).toBe(3100);
    expect(parentOverview.totals.spentCents).toBe(0);
    expect(parentOverview.totals.investingCents).toBe(1000);
    expect(parentOverview.spendingBreakdown).toHaveLength(0);

    // Parent & Kid Investments Insights endpoints.
    const parentInvInsights = (await (
      await call('GET', '/api/admin/insights/investments', { as: parent })
    ).json()) as {
      totals: {
        investingCents: number;
        activeCount: number;
        pendingBonusCents: number;
        totalBonusPaidCents: number;
        redeemedCount: number;
        cancelledCount: number;
        followThroughPct: number | null;
      };
      byDuration: {
        durationDays: number;
        activeCount: number;
        redeemedCount: number;
        cancelledCount: number;
      }[];
      active: unknown[];
      recentResolved: unknown[];
    };
    expect(parentInvInsights.totals).toMatchObject({
      investingCents: 1000,
      activeCount: 1,
      pendingBonusCents: 350,
      totalBonusPaidCents: 100,
      redeemedCount: 1,
      cancelledCount: 1,
      followThroughPct: 50,
    });
    expect(parentInvInsights.active).toHaveLength(1);
    expect(parentInvInsights.recentResolved).toHaveLength(2);
    expect(parentInvInsights.byDuration).toHaveLength(3);

    const kidInvInsights = (await (
      await call('GET', '/api/me/insights/investments', { as: ava })
    ).json()) as {
      totals: {
        investingCents: number;
        totalBonusEarnedCents: number;
        redeemedCount: number;
        cancelledCount: number;
      };
      active: unknown[];
      past: unknown[];
    };
    expect(kidInvInsights.totals.investingCents).toBe(1000);
    expect(kidInvInsights.totals.totalBonusEarnedCents).toBe(100);
    expect(kidInvInsights.totals.redeemedCount).toBe(1);
    expect(kidInvInsights.totals.cancelledCount).toBe(1);
    expect(kidInvInsights.active).toHaveLength(1);
    expect(kidInvInsights.past).toHaveLength(2);

    // Parent preview of kid investment insights matches.
    const previewInvInsights = await call('GET', `/api/admin/kids/${ava.id}/insights/investments`, {
      as: parent,
    });
    expect(previewInvInsights.status).toBe(200);

    // Parent History & Ledger filter kind=investment returns ONLY investment rows.
    const actRes = (await (
      await call('GET', '/api/admin/activity?kind=investment', { as: parent })
    ).json()) as { items: { kind: string; title: string }[] };
    expect(actRes.items).toHaveLength(3);
    expect(actRes.items.every((item) => item.kind === 'investment')).toBe(true);

    const ledRes = (await (
      await call('GET', '/api/admin/ledger?kind=investment', { as: parent })
    ).json()) as { entries: { kind: string; refType: string }[] };
    // 3 buys + 1 cancel + 1 principal + 1 bonus = 6 investment ledger rows (excludes initial Allowance).
    expect(ledRes.entries).toHaveLength(6);
    expect(ledRes.entries.every((item) => item.kind === 'investment')).toBe(true);
    expect(ledRes.entries.every((item) => item.refType.startsWith('investment_'))).toBe(true);
  });
});

describe('Gemini assistant investment support and sibling isolation', () => {
  it('exposes investingCents in chat context summary and enforces sibling isolation in queryInvestments', async () => {
    await fundKid(ava.id, 1500);
    await fundKid(ben.id, 2000);
    await call('POST', '/api/me/investments', {
      as: ava,
      body: { principalCents: 1000, durationDays: 30, clientId: 'inv-chat-0001' },
    });
    await call('POST', '/api/me/investments', {
      as: ben,
      body: { principalCents: 2000, durationDays: 90, clientId: 'inv-chat-0002' },
    });

    const parentActor = { id: parent.id, role: 'parent' as const, displayName: 'Pat' };
    const avaActor = { id: ava.id, role: 'kid' as const, displayName: 'Ava' };

    const summary = await getChatContextSummary(env.DB, parentActor);
    const avaSummary = summary.find((m) => m.id === ava.id);
    const benSummary = summary.find((m) => m.id === ben.id);
    expect(avaSummary?.investingCents).toBe(1000);
    expect(benSummary?.investingCents).toBe(2000);

    // Kid passing Ben's kidId is still strictly scoped to Ava's own Time Vaults.
    const kidScoped = await queryInvestments(env.DB, avaActor, { kidId: ben.id });
    expect(kidScoped.totalCount).toBe(1);
    expect(kidScoped.currentlyInvestingCents).toBe(1000);
    expect(kidScoped.items[0]?.kidName).toBe('Ava');

    // Parent sees both kids across household.
    const parentAll = await queryInvestments(env.DB, parentActor, {});
    expect(parentAll.totalCount).toBe(2);
    expect(parentAll.currentlyInvestingCents).toBe(3000);
  });

  it('dispatches query_investments through POST /api/me/chat and includes Time Vault rules in system instructions', async () => {
    await fundKid(ava.id, 1000);
    await call('POST', '/api/me/investments', {
      as: ava,
      body: { principalCents: 500, durationDays: 14, clientId: 'inv-chat-0003' },
    });

    const recordedBodies: Record<string, unknown>[] = [];
    const replies = [
      {
        candidates: [
          {
            content: {
              role: 'model',
              parts: [{ functionCall: { name: 'query_investments', args: { status: 'active' } } }],
            },
          },
        ],
      },
      {
        candidates: [
          {
            content: {
              role: 'model',
              parts: [{ text: 'You currently have $5.00 in a 14-day Time Vault earning +$0.20!' }],
            },
          },
        ],
      },
    ];
    let idx = 0;
    const fetcher: Fetcher = async (_url, init) => {
      recordedBodies.push(JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>);
      return new Response(JSON.stringify(replies[idx++]), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    };

    const testApp = createApp(silentMailer, undefined, fetcher);
    const testEnv: AppEnv = { ...env, GEMINI_API_KEY: 'test-key' };
    const ctx = createExecutionContext();
    const res = await testApp.fetch(
      new Request('http://localhost/api/me/chat', {
        method: 'POST',
        headers: {
          Cookie: ava.cookie,
          Origin: 'http://localhost',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          messages: [{ role: 'user', text: 'How do Time Vaults and investing work?' }],
        }),
      }),
      testEnv,
      ctx,
    );
    await waitOnExecutionContext(ctx);
    expect(res.status).toBe(200);
    const data = (await res.json()) as { reply: string };
    expect(data.reply).toContain('Time Vault');

    // System instruction mentions Time Vaults and allows investment explainers.
    const firstCall = recordedBodies[0] as {
      systemInstruction?: { parts?: { text?: string }[] };
    };
    const systemPrompt = firstCall.systemInstruction?.parts?.[0]?.text ?? '';
    expect(systemPrompt).toContain('Time Vault');
    expect(systemPrompt).toContain('currently investing $5.00');
  });
});
