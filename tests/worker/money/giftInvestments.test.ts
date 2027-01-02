// End-to-end tests for parent-gifted Time Vaults (ADR 0045, Issue #36). Permanent.
//
// Why this exists: proves a parent can gift a Time Vault without debiting the kid, that the gift is
// locked until maturity, that redeeming it writes only append-only ledger rows so I1
// (users.balance_cents = SUM(point_ledger)) and I7 (users.savings_cents = SUM(savings_ledger))
// stay exact, that `clientId` makes the gift idempotent, that the kid gets exactly one push, that
// Insights count the gift honestly as earned, and that siblings never see each other's gifts
// (ADR 0003).
import { env } from 'cloudflare:workers';
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../../src/worker';
import { MAX_ACTIVE_INVESTMENTS } from '../../../src/worker/domain/investments';
import type { Mailer } from '../../../src/worker/services/mailer';
import type { PushMessage, PushSender } from '../../../src/worker/services/push';
import { call, resetAuthTables, signedIn, type Caller } from '../../helpers';

let parent: Caller;
let ava: Caller;
let ben: Caller;

/** Verifies I1 and I7 for a kid: both cached totals equal the sum of their append-only ledgers. */
async function expectLedgerInvariants(kidId: number): Promise<void> {
  const user = await env.DB.prepare('SELECT balance_cents, savings_cents FROM users WHERE id = ?')
    .bind(kidId)
    .first<{ balance_cents: number; savings_cents: number }>();
  const points = await env.DB.prepare(
    'SELECT COALESCE(SUM(delta_cents), 0) AS total FROM point_ledger WHERE kid_id = ?',
  )
    .bind(kidId)
    .first<{ total: number }>();
  const savings = await env.DB.prepare(
    'SELECT COALESCE(SUM(delta_cents), 0) AS total FROM savings_ledger WHERE kid_id = ?',
  )
    .bind(kidId)
    .first<{ total: number }>();
  expect(user!.balance_cents).toBe(points!.total);
  expect(user!.savings_cents).toBe(savings!.total);
}

async function ledgerRowCount(kidId: number): Promise<number> {
  const point = await env.DB.prepare('SELECT COUNT(*) AS n FROM point_ledger WHERE kid_id = ?')
    .bind(kidId)
    .first<{ n: number }>();
  const savings = await env.DB.prepare('SELECT COUNT(*) AS n FROM savings_ledger WHERE kid_id = ?')
    .bind(kidId)
    .first<{ n: number }>();
  return point!.n + savings!.n;
}

/** Fast-forwards a vault so it is matured now. */
async function markMatured(investmentId: number): Promise<void> {
  const past = Math.floor(Date.now() / 1000) - 60;
  await env.DB.prepare(
    'UPDATE investments SET created_at = ? - duration_days * 86400, matures_at = ? WHERE id = ?',
  )
    .bind(past, past, investmentId)
    .run();
}

let giftSeq = 0;
function giftBody(over: Record<string, unknown> = {}): Record<string, unknown> {
  giftSeq += 1;
  return {
    principalCents: 1000,
    durationDays: 30,
    clientId: `gift-test-${giftSeq.toString().padStart(4, '0')}`,
    ...over,
  };
}

async function gift(
  kid: Caller,
  body: Record<string, unknown> = giftBody(),
  as: Caller = parent,
): Promise<Response> {
  return call('POST', `/api/admin/kids/${kid.id}/investments/gift`, { as, body });
}

async function giftId(kid: Caller, over: Record<string, unknown> = {}): Promise<number> {
  const res = await gift(kid, giftBody(over));
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: number }).id;
}

beforeEach(async () => {
  await resetAuthTables();
  parent = await signedIn('parent', 'Pat');
  ava = await signedIn('kid', 'Ava');
  ben = await signedIn('kid', 'Ben');
});

describe('gifting a Time Vault', () => {
  it('creates a locked vault without debiting the kid or writing any ledger row', async () => {
    const res = await gift(ava, giftBody({ giftNote: '  Great week of chores!  ' }));
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({
      id: expect.any(Number),
      replay: false,
      principalCents: 1000,
      durationDays: 30,
      bonusCents: 100,
      maturityCents: 1100,
      maturesAt: expect.any(Number),
      giftNote: 'Great week of chores!',
    });

    const user = await env.DB.prepare('SELECT balance_cents, savings_cents FROM users WHERE id = ?')
      .bind(ava.id)
      .first<{ balance_cents: number; savings_cents: number }>();
    expect(user).toEqual({ balance_cents: 0, savings_cents: 0 });
    expect(await ledgerRowCount(ava.id)).toBe(0);
    await expectLedgerInvariants(ava.id);

    const row = await env.DB.prepare(
      'SELECT is_gift, gift_note, created_by, status, funding_source FROM investments WHERE kid_id = ?',
    )
      .bind(ava.id)
      .first<Record<string, unknown>>();
    expect(row).toEqual({
      is_gift: 1,
      gift_note: 'Great week of chores!',
      created_by: parent.id,
      status: 'active',
      funding_source: 'spendable',
    });
  });

  it('shows the gift to the kid with its note and counts it in investing', async () => {
    await gift(ava, giftBody({ principalCents: 2500, giftNote: 'Happy birthday' }));
    const list = (await (await call('GET', '/api/me/investments', { as: ava })).json()) as {
      balanceCents: number;
      investingCents: number;
      active: { isGift: boolean; giftNote: string | null; principalCents: number }[];
    };
    expect(list.balanceCents).toBe(0);
    expect(list.investingCents).toBe(2500);
    expect(list.active).toHaveLength(1);
    expect(list.active[0]).toMatchObject({
      isGift: true,
      giftNote: 'Happy birthday',
      principalCents: 2500,
    });
    const balance = await (await call('GET', '/api/me/balance', { as: ava })).json();
    expect(balance).toMatchObject({ balanceCents: 0, investingCents: 2500 });
  });

  it('prices a custom amount in exact integer cents for every term', async () => {
    const cases: [number, number, number][] = [
      [100, 14, 4],
      [1234, 14, 49],
      [1234, 30, 123],
      [99_999, 90, 35_000],
      [100_000, 90, 35_000],
    ];
    for (const [principalCents, durationDays, bonusCents] of cases) {
      await env.DB.prepare('DELETE FROM investments').run();
      const res = await gift(ava, giftBody({ principalCents, durationDays }));
      expect(res.status).toBe(201);
      const body = (await res.json()) as { bonusCents: number; maturityCents: number };
      expect(Number.isInteger(body.bonusCents)).toBe(true);
      expect(body.bonusCents).toBe(bonusCents);
      expect(body.maturityCents).toBe(principalCents + bonusCents);
    }
  });

  it('leaves a blank or explicit null message as null', async () => {
    await gift(ava, giftBody({ giftNote: '   ' }));
    const explicitNull = await gift(ava, giftBody({ giftNote: null }));
    expect(explicitNull.status).toBe(201);
    const { results } = await env.DB.prepare(
      'SELECT gift_note FROM investments WHERE kid_id = ? ORDER BY id',
    )
      .bind(ava.id)
      .all<{ gift_note: string | null }>();
    expect(results).toEqual([{ gift_note: null }, { gift_note: null }]);
  });

  it('rejects bad amounts, terms, messages and clientIds with 400 and writes nothing', async () => {
    const bad = [
      { principalCents: 99 },
      { principalCents: 100_001 },
      { principalCents: 0 },
      { principalCents: -500 },
      { principalCents: 1000.5 },
      { principalCents: '1000' },
      { durationDays: 7 },
      { durationDays: 30.5 },
      { giftNote: 'x'.repeat(141) },
      { giftNote: 42 },
      { clientId: 'short' },
      { clientId: 'x'.repeat(65) },
    ];
    for (const over of bad) {
      const res = await gift(ava, giftBody(over));
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'invalid_input' });
    }
    const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM investments').first<{ n: number }>();
    expect(n!.n).toBe(0);
  });

  it('accepts the largest allowed message', async () => {
    const res = await gift(ava, giftBody({ giftNote: 'x'.repeat(140) }));
    expect(res.status).toBe(201);
  });

  it('is parent-only: a kid, a signed-out caller and a mismatched origin are refused', async () => {
    const path = `/api/admin/kids/${ava.id}/investments/gift`;
    expect((await call('POST', path, { as: ava, body: giftBody() })).status).toBe(403);
    expect((await call('POST', path, { body: giftBody() })).status).toBe(401);
    expect(
      (await call('POST', path, { as: parent, body: giftBody(), origin: 'http://evil.test' }))
        .status,
    ).toBe(403);
    const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM investments').first<{ n: number }>();
    expect(n!.n).toBe(0);
  });

  it('returns 404 for a parent, a missing kid, or an inactive kid', async () => {
    expect((await gift({ ...parent })).status).toBe(404);
    const missing = await call('POST', '/api/admin/kids/99999/investments/gift', {
      as: parent,
      body: giftBody(),
    });
    expect(missing.status).toBe(404);
    await env.DB.prepare('UPDATE users SET active = 0 WHERE id = ?').bind(ben.id).run();
    expect((await gift(ben)).status).toBe(404);
  });

  it('replays the same clientId as 200 without a second vault, and rejects reuse with another body', async () => {
    const body = giftBody({ giftNote: 'Once' });
    const first = await gift(ava, body);
    expect(first.status).toBe(201);
    const firstBody = (await first.json()) as { id: number };

    const again = await gift(ava, body);
    expect(again.status).toBe(200);
    expect(await again.json()).toMatchObject({ id: firstBody.id, replay: true, giftNote: 'Once' });

    for (const over of [
      { principalCents: 2000 },
      { durationDays: 90 },
      { giftNote: 'Changed' },
      { giftNote: null },
    ]) {
      const conflict = await gift(ava, { ...body, ...over });
      expect(conflict.status).toBe(409);
      expect(await conflict.json()).toEqual({ error: 'client_id_conflict' });
    }
    // The same clientId for the other kid is a conflict too, never a second vault.
    const otherKid = await gift(ben, body);
    expect(otherKid.status).toBe(409);

    const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM investments').first<{ n: number }>();
    expect(n!.n).toBe(1);
  });

  it('collides with a self-funded vault using the same clientId instead of creating a second one', async () => {
    await env.DB.prepare('UPDATE users SET balance_cents = 1000 WHERE id = ?').bind(ava.id).run();
    const buy = await call('POST', '/api/me/investments', {
      as: ava,
      body: { principalCents: 500, durationDays: 14, clientId: 'shared-client-id' },
    });
    expect(buy.status).toBe(201);
    const res = await gift(
      ava,
      giftBody({ clientId: 'shared-client-id', principalCents: 500, durationDays: 14 }),
    );
    expect(res.status).toBe(409);
  });

  it('collapses concurrent identical gifts into one vault', async () => {
    const body = giftBody();
    const results = await Promise.all([gift(ava, body), gift(ava, body), gift(ava, body)]);
    const statuses = results.map((r) => r.status).sort();
    expect(statuses.filter((s) => s === 201)).toHaveLength(1);
    expect(statuses.every((s) => s === 201 || s === 200)).toBe(true);
    const n = await env.DB.prepare('SELECT COUNT(*) AS n FROM investments').first<{ n: number }>();
    expect(n!.n).toBe(1);
  });

  it(`counts gifts toward the ${MAX_ACTIVE_INVESTMENTS}-active cap and still replays the 10th gift idempotently`, async () => {
    let tenthBody: Record<string, unknown> = {};
    let tenthId = 0;
    for (let i = 0; i < MAX_ACTIVE_INVESTMENTS; i += 1) {
      const body = giftBody();
      const res = await gift(ava, body);
      expect(res.status).toBe(201);
      if (i === MAX_ACTIVE_INVESTMENTS - 1) {
        tenthBody = body;
        tenthId = ((await res.json()) as { id: number }).id;
      }
    }
    // Retrying the 10th gift with the same clientId must still replay as 200 even at the cap.
    const replayAtCap = await gift(ava, tenthBody);
    expect(replayAtCap.status).toBe(200);
    expect(await replayAtCap.json()).toMatchObject({ id: tenthId, replay: true });

    const over = await gift(ava);
    expect(over.status).toBe(409);
    expect(await over.json()).toEqual({ error: 'max_active_reached' });
    // The cap is per kid.
    expect((await gift(ben)).status).toBe(201);
    // A self-funded vault is capped by gifts too.
    await env.DB.prepare('UPDATE users SET balance_cents = 1000 WHERE id = ?').bind(ava.id).run();
    const buy = await call('POST', '/api/me/investments', {
      as: ava,
      body: { principalCents: 500, durationDays: 14, clientId: 'cap-buy-0001' },
    });
    expect(buy.status).toBe(409);
    expect(await buy.json()).toEqual({ error: 'max_active_reached' });
  });
});

describe('a gifted vault is locked until maturity', () => {
  it('refuses early cancel for the kid and for a parent previewing the kid', async () => {
    const id = await giftId(ava);
    for (const res of [
      await call('POST', `/api/me/investments/${id}/cancel`, { as: ava }),
      await call('POST', `/api/admin/kids/${ava.id}/investments/${id}/cancel`, { as: parent }),
    ]) {
      expect(res.status).toBe(409);
      expect(await res.json()).toEqual({ error: 'gift_locked' });
    }
    const row = await env.DB.prepare('SELECT status FROM investments WHERE id = ?')
      .bind(id)
      .first<{ status: string }>();
    expect(row!.status).toBe('active');
    expect(await ledgerRowCount(ava.id)).toBe(0);
  });

  it('refuses redeem before maturity', async () => {
    const id = await giftId(ava);
    const res = await call('POST', `/api/me/investments/${id}/redeem`, { as: ava });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'not_matured' });
    expect(await ledgerRowCount(ava.id)).toBe(0);
  });

  it('still reports already_matured, not gift_locked, once the gift has matured', async () => {
    const id = await giftId(ava);
    await markMatured(id);
    const res = await call('POST', `/api/me/investments/${id}/cancel`, { as: ava });
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: 'already_matured' });
  });
});

describe('redeeming a gifted vault', () => {
  it('pays principal plus bonus to Spendable through append-only rows and keeps I1 and I7', async () => {
    const id = await giftId(ava, { principalCents: 2000, durationDays: 90 });
    await markMatured(id);

    const res = await call('POST', `/api/me/investments/${id}/redeem`, { as: ava });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      id,
      destination: 'spendable',
      principalCents: 2000,
      bonusCents: 700,
      maturityCents: 2700,
      durationDays: 90,
      balanceCents: 2700,
      savingsCents: 0,
      investingCents: 0,
    });
    await expectLedgerInvariants(ava.id);

    const rows = (
      await env.DB.prepare(
        'SELECT type, ref_type, delta_cents FROM point_ledger WHERE kid_id = ? ORDER BY id',
      )
        .bind(ava.id)
        .all<{ type: string; ref_type: string; delta_cents: number }>()
    ).results;
    expect(rows).toEqual([
      { type: 'refund', ref_type: 'investment_principal', delta_cents: 2000 },
      { type: 'adjustment', ref_type: 'investment_bonus', delta_cents: 700 },
    ]);

    const again = await call('POST', `/api/me/investments/${id}/redeem`, { as: ava });
    expect(again.status).toBe(409);
    expect(await again.json()).toEqual({ error: 'already_redeemed' });
    await expectLedgerInvariants(ava.id);
  });

  it('pays into Savings when chosen and preserves existing Spendable and Savings balances (I1 and I7)', async () => {
    // Seed existing Spendable ($15.00) and Savings ($5.00) balances through real endpoints.
    expect(
      (
        await call('POST', `/api/admin/kids/${ava.id}/adjustments`, {
          as: parent,
          body: {
            clientId: 'seed-bal-0001',
            direction: 'add',
            amountCents: 2000,
            category: 'bonus',
            reason: 'Starting balance',
          },
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await call('POST', '/api/me/savings/deposit', {
          as: ava,
          body: { clientId: 'seed-sav-0001', amountCents: 500 },
        })
      ).status,
    ).toBe(201);

    const id = await giftId(ava, { principalCents: 1000, durationDays: 30 });
    await markMatured(id);
    const res = await call('POST', `/api/me/investments/${id}/redeem`, {
      as: ava,
      body: { destination: 'savings' },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      destination: 'savings',
      balanceCents: 1500,
      savingsCents: 1600,
      investingCents: 0,
    });
    await expectLedgerInvariants(ava.id);
  });

  it('lets a parent redeem for the kid in a preview, recording the parent as the actor', async () => {
    const id = await giftId(ava);
    await markMatured(id);
    const res = await call('POST', `/api/admin/kids/${ava.id}/investments/${id}/redeem`, {
      as: parent,
    });
    expect(res.status).toBe(200);
    const row = await env.DB.prepare('SELECT resolved_by FROM investments WHERE id = ?')
      .bind(id)
      .first<{ resolved_by: number }>();
    expect(row!.resolved_by).toBe(parent.id);
    await expectLedgerInvariants(ava.id);
  });

  it('keeps other kids and their ledgers untouched (ADR 0003)', async () => {
    const id = await giftId(ava);
    await markMatured(id);
    await call('POST', `/api/me/investments/${id}/redeem`, { as: ava });
    expect(await ledgerRowCount(ben.id)).toBe(0);
    const benRow = await env.DB.prepare('SELECT balance_cents FROM users WHERE id = ?')
      .bind(ben.id)
      .first<{ balance_cents: number }>();
    expect(benRow!.balance_cents).toBe(0);
  });
});

describe('sibling isolation (ADR 0003)', () => {
  it('hides a gift from the sibling and refuses the sibling every action on it', async () => {
    const id = await giftId(ava);
    await markMatured(id);

    const benList = (await (await call('GET', '/api/me/investments', { as: ben })).json()) as {
      active: unknown[];
      investingCents: number;
    };
    expect(benList.active).toHaveLength(0);
    expect(benList.investingCents).toBe(0);

    expect((await call('POST', `/api/me/investments/${id}/redeem`, { as: ben })).status).toBe(404);
    expect((await call('POST', `/api/me/investments/${id}/cancel`, { as: ben })).status).toBe(404);
    // A parent-preview route for the wrong kid cannot reach it either.
    expect(
      (await call('POST', `/api/admin/kids/${ben.id}/investments/${id}/redeem`, { as: parent }))
        .status,
    ).toBe(404);

    const benInsights = (await (
      await call('GET', '/api/me/insights/investments', { as: ben })
    ).json()) as { totals: { investingCents: number; activeCount: number }; active: unknown[] };
    expect(benInsights.totals).toMatchObject({ investingCents: 0, activeCount: 0 });
    expect(benInsights.active).toHaveLength(0);

    const row = await env.DB.prepare('SELECT status FROM investments WHERE id = ?')
      .bind(id)
      .first<{ status: string }>();
    expect(row!.status).toBe('active');
  });

  it('gifts to one kid never change the sibling’s earned money in Insights', async () => {
    await gift(ava, giftBody({ principalCents: 5000 }));
    const benOverview = (await (
      await call('GET', '/api/me/insights?days=30', { as: ben })
    ).json()) as { motivation: { earnedCents: number } };
    expect(benOverview.motivation.earnedCents).toBe(0);
    const parentBen = (await (
      await call('GET', `/api/admin/insights/overview?days=30&kidId=${ben.id}`, { as: parent })
    ).json()) as { totals: { earnedCents: number; investingCents: number } };
    expect(parentBen.totals).toMatchObject({ earnedCents: 0, investingCents: 0 });
  });
});

describe('Insights, History and Net Worth', () => {
  it('counts the gift principal as earned once, and the bonus when redeemed, never as spent', async () => {
    const id = await giftId(ava, { principalCents: 1000, durationDays: 30 });

    const lastBalance = (kid: { balanceHistory: { balancesCents: number[] } }) =>
      kid.balanceHistory.balancesCents[kid.balanceHistory.balancesCents.length - 1];

    type KidOverview = {
      motivation: { earnedCents: number; spentCents: number };
      balanceHistory: { balancesCents: number[] };
    };
    const before = (await (
      await call('GET', '/api/me/insights?days=30', { as: ava })
    ).json()) as KidOverview;
    expect(before.motivation).toMatchObject({ earnedCents: 1000, spentCents: 0 });
    // Net worth = spendable $0 + savings $0 + vault principal $10.
    expect(lastBalance(before)).toBe(1000);

    const parentBefore = (await (
      await call('GET', `/api/admin/insights/overview?days=30&kidId=${ava.id}`, { as: parent })
    ).json()) as { totals: { earnedCents: number; spentCents: number; investingCents: number } };
    expect(parentBefore.totals).toMatchObject({
      earnedCents: 1000,
      spentCents: 0,
      investingCents: 1000,
    });

    await markMatured(id);
    await call('POST', `/api/me/investments/${id}/redeem`, { as: ava });

    const after = (await (
      await call('GET', '/api/me/insights?days=90', { as: ava })
    ).json()) as KidOverview;
    // $10.00 gift + $1.00 bonus. The principal move into Spendable is not counted a second time.
    expect(after.motivation).toMatchObject({ earnedCents: 1100, spentCents: 0 });
    expect(lastBalance(after)).toBe(1100);

    const parentAfter = (await (
      await call('GET', `/api/admin/insights/overview?days=90&kidId=${ava.id}`, { as: parent })
    ).json()) as { totals: { earnedCents: number; spentCents: number; investingCents: number } };
    expect(parentAfter.totals).toMatchObject({
      earnedCents: 1100,
      spentCents: 0,
      investingCents: 0,
    });

    const allKids = (await (
      await call('GET', '/api/admin/insights/overview?days=90', { as: parent })
    ).json()) as { totals: { earnedCents: number } };
    expect(allKids.totals.earnedCents).toBe(1100);
  });

  it('accounts accurately across Savings redemption and narrow/past Insights windows', async () => {
    // 1. Gift created today must not inflate Yesterday's earned total or net worth.
    const todayGiftId = await giftId(ava, { principalCents: 1000, durationDays: 30 });
    const yesterday = (await (
      await call('GET', `/api/admin/insights/overview?days=yesterday&kidId=${ava.id}`, {
        as: parent,
      })
    ).json()) as {
      totals: { earnedCents: number; spentCents: number };
      balanceSeries: { balancesCents: number[] }[];
    };
    expect(yesterday.totals).toMatchObject({ earnedCents: 0, spentCents: 0 });
    expect(yesterday.balanceSeries[0]!.balancesCents.every((b) => b === 0)).toBe(true);

    // 2. Backdate the gift 30 days (outside a 7-day window) and redeem it today into Savings.
    await markMatured(todayGiftId);
    const redeemRes = await call('POST', `/api/me/investments/${todayGiftId}/redeem`, {
      as: ava,
      body: { destination: 'savings' },
    });
    expect(redeemRes.status).toBe(200);

    // In a 7-day window, only the $1.00 bonus was earned this week; net worth steps from $10 to $11.
    const week = (await (await call('GET', '/api/me/insights?days=7', { as: ava })).json()) as {
      motivation: { earnedCents: number; spentCents: number };
      balanceHistory: { balancesCents: number[] };
    };
    expect(week.motivation).toMatchObject({ earnedCents: 100, spentCents: 0 });
    expect(week.balanceHistory.balancesCents[0]).toBe(1000);
    expect(week.balanceHistory.balancesCents[week.balanceHistory.balancesCents.length - 1]).toBe(
      1100,
    );

    // In a 90-day window covering both gift creation and Savings redemption, earned is $11 once.
    const quarter = (await (
      await call('GET', `/api/admin/insights/overview?days=90&kidId=${ava.id}`, { as: parent })
    ).json()) as { totals: { earnedCents: number; spentCents: number; savingsCents: number } };
    expect(quarter.totals).toMatchObject({
      earnedCents: 1100,
      spentCents: 0,
      savingsCents: 1100,
    });
  });

  it('counts active gifted vaults toward goal progress but excludes gifts from the weekly vault habit', async () => {
    const future = new Date(Date.now() + 120 * 86_400_000).toISOString().slice(0, 10);
    expect(
      (
        await call('POST', '/api/me/goal', {
          as: ava,
          body: {
            kind: 'amount',
            title: 'New bike',
            targetCents: 10_000,
            targetDate: future,
            clientId: 'gift-goal-0001',
          },
        })
      ).status,
    ).toBe(201);

    // Gift a 90-day $50 vault and backdate it into a completed week (21 days ago, still active).
    const giftedVaultId = await giftId(ava, { principalCents: 5000, durationDays: 90 });
    const threeWeeksAgo = Math.floor(Date.now() / 1000) - 21 * 86_400;
    await env.DB.prepare(
      'UPDATE investments SET created_at = ?, matures_at = ? + 90 * 86400 WHERE id = ?',
    )
      .bind(threeWeeksAgo, threeWeeksAgo, giftedVaultId)
      .run();

    type GoalResponse = {
      countedCents: number;
      vaultsCents: number;
      plannerInputs: {
        baselinePlan: { vaultCents: number; vaultTermDays: number };
      };
    };
    const withGiftOnly = (await (
      await call('GET', '/api/me/goal', { as: ava })
    ).json()) as GoalResponse;
    // Active gift counts toward the kid's goal progress...
    expect(withGiftOnly.vaultsCents).toBe(5000);
    expect(withGiftOnly.countedCents).toBe(5000);
    // ...but is excluded from the kid's own typical weekly vault-buying habit.
    expect(withGiftOnly.plannerInputs.baselinePlan.vaultCents).toBe(0);
    expect(withGiftOnly.plannerInputs.baselinePlan.vaultTermDays).toBe(14);

    // Now add a real self-funded 30-day $10 vault in a completed week and confirm it DOES count.
    expect(
      (
        await call('POST', `/api/admin/kids/${ava.id}/adjustments`, {
          as: parent,
          body: {
            clientId: 'gift-goal-adj-0001',
            direction: 'add',
            amountCents: 1000,
            category: 'bonus',
            reason: 'Chore pay',
          },
        })
      ).status,
    ).toBe(201);
    const selfBuy = await call('POST', '/api/me/investments', {
      as: ava,
      body: { principalCents: 1000, durationDays: 30, clientId: 'gift-goal-self-0001' },
    });
    expect(selfBuy.status).toBe(201);
    const selfId = ((await selfBuy.json()) as { id: number }).id;
    await env.DB.prepare(
      'UPDATE investments SET created_at = ?, matures_at = ? + 30 * 86400 WHERE id = ?',
    )
      .bind(threeWeeksAgo, threeWeeksAgo, selfId)
      .run();

    const withSelfVault = (await (
      await call('GET', '/api/me/goal', { as: ava })
    ).json()) as GoalResponse;
    expect(withSelfVault.vaultsCents).toBe(6000);
    expect(withSelfVault.plannerInputs.baselinePlan.vaultCents).toBe(1000);
    expect(withSelfVault.plannerInputs.baselinePlan.vaultTermDays).toBe(30);
  });

  it('flags the gift and its note in the parent and kid Investments insights', async () => {
    await gift(ava, giftBody({ giftNote: 'Well done' }));
    const parentView = (await (
      await call('GET', '/api/admin/insights/investments', { as: parent })
    ).json()) as {
      totals: { investingCents: number; activeCount: number; pendingBonusCents: number };
      active: { isGift: boolean; giftNote: string | null; kidId: number }[];
    };
    expect(parentView.totals).toMatchObject({
      investingCents: 1000,
      activeCount: 1,
      pendingBonusCents: 100,
    });
    expect(parentView.active[0]).toMatchObject({
      isGift: true,
      giftNote: 'Well done',
      kidId: ava.id,
    });

    const kidView = (await (
      await call('GET', '/api/me/insights/investments', { as: ava })
    ).json()) as { active: { isGift: boolean; giftNote: string | null }[] };
    expect(kidView.active[0]).toMatchObject({ isGift: true, giftNote: 'Well done' });
  });

  it('shows the gift in History as money received, and in the ledger only once redeemed', async () => {
    const id = await giftId(ava, { principalCents: 1000, durationDays: 30, giftNote: 'Nice job' });

    type Activity = {
      items: {
        kind: string;
        title: string;
        amountCents: number;
        status: string;
        reviewComment: string | null;
        actedByName: string | null;
      }[];
    };
    const active = (await (
      await call('GET', '/api/admin/activity?kind=investment', { as: parent })
    ).json()) as Activity;
    expect(active.items).toHaveLength(1);
    expect(active.items[0]).toMatchObject({
      kind: 'investment',
      title: '30-day Time Vault gift',
      amountCents: 1000,
      status: 'pending',
      actedByName: 'Pat',
    });
    expect(active.items[0]!.reviewComment).toContain('Gifted $10.00 by Pat');
    expect(active.items[0]!.reviewComment).toContain('Nice job');

    const ledgerBefore = (await (
      await call('GET', '/api/admin/ledger?kind=investment', { as: parent })
    ).json()) as { entries: unknown[] };
    expect(ledgerBefore.entries).toHaveLength(0);

    await markMatured(id);
    await call('POST', `/api/me/investments/${id}/redeem`, { as: ava });

    const done = (await (
      await call('GET', '/api/admin/activity?kind=investment', { as: parent })
    ).json()) as Activity;
    expect(done.items[0]).toMatchObject({
      title: '30-day Time Vault gift redeemed',
      amountCents: 100,
      status: 'approved',
    });
    expect(done.items[0]!.reviewComment).toContain('Redeemed $10.00 gift + $1.00 bonus');
    expect(done.items[0]!.reviewComment).toContain('Nice job');

    const ledgerAfter = (await (
      await call('GET', '/api/admin/ledger?kind=investment', { as: parent })
    ).json()) as { entries: { refType: string; deltaCents: number }[] };
    expect(ledgerAfter.entries.map((e) => [e.refType, e.deltaCents]).sort()).toEqual([
      ['investment_bonus', 100],
      ['investment_principal', 1000],
    ]);
  });
});

describe('push notification', () => {
  it('sends the kid exactly one push for a new gift, none for a replay or a refusal', async () => {
    const sent: { token: string; message: PushMessage }[] = [];
    const push: PushSender = {
      async send(token, message) {
        sent.push({ token, message });
        return 'sent';
      },
    };
    const mailer: Mailer = { async sendLoginCode() {}, async sendAndroidRelease() {} };
    const pushApp = createApp(mailer, push);
    const pushCall = async (method: string, path: string, as: Caller, body?: unknown) => {
      const headers: Record<string, string> = { Cookie: as.cookie, Origin: 'http://localhost' };
      if (body !== undefined) headers['Content-Type'] = 'application/json';
      const ctx = createExecutionContext();
      const res = await pushApp.fetch(
        new Request(`http://localhost${path}`, {
          method,
          headers,
          body: body === undefined ? undefined : JSON.stringify(body),
        }),
        env,
        ctx,
      );
      await waitOnExecutionContext(ctx);
      return res;
    };

    await pushCall('PUT', '/api/me/push-token', ava, { token: 'token-kid-ava-00001' });
    await pushCall('PUT', '/api/me/push-token', ben, { token: 'token-kid-ben-00001' });
    await pushCall('PUT', '/api/me/push-token', parent, { token: 'token-parent-pat-001' });

    const body = giftBody({ principalCents: 2000, durationDays: 90, giftNote: 'Well done' });
    const path = `/api/admin/kids/${ava.id}/investments/gift`;
    expect((await pushCall('POST', path, parent, body)).status).toBe(201);
    expect(sent).toEqual([
      {
        token: 'token-kid-ava-00001',
        message: {
          title: 'You got a Time Vault!',
          body: '$20.00 gift · 90-day Time Vault · Grows to $27.00 · Well done',
          data: { type: 'time_vault_gifted', target: 'home' },
        },
      },
    ]);

    sent.length = 0;
    expect((await pushCall('POST', path, parent, body)).status).toBe(200);
    expect((await pushCall('POST', path, parent, { ...body, principalCents: 3000 })).status).toBe(
      409,
    );
    expect((await pushCall('POST', path, parent, giftBody({ principalCents: 5 }))).status).toBe(
      400,
    );
    expect(sent).toHaveLength(0);
  });
});

describe('Kid Home gift notification banner & dismiss', () => {
  type HomeWithGifts = {
    giftedVaults: {
      id: number;
      principalCents: number;
      durationDays: number;
      bonusCents: number;
      maturityCents: number;
      giftNote: string | null;
      giftedByName: string;
      createdAt: number;
      maturesAt: number;
    }[];
  };

  it('shows undismissed gifts on Kid Home and View-as-kid Home, never to siblings', async () => {
    const id = await giftId(ava, {
      principalCents: 2000,
      durationDays: 90,
      giftNote: 'Happy birthday!',
    });

    const avaHome = (await (
      await call('GET', '/api/me/home', { as: ava })
    ).json()) as HomeWithGifts;
    expect(avaHome.giftedVaults).toHaveLength(1);
    expect(avaHome.giftedVaults[0]).toMatchObject({
      id,
      principalCents: 2000,
      durationDays: 90,
      bonusCents: 700,
      maturityCents: 2700,
      giftNote: 'Happy birthday!',
      giftedByName: 'Pat',
    });

    const previewHome = (await (
      await call('GET', `/api/admin/kids/${ava.id}/home`, { as: parent })
    ).json()) as HomeWithGifts;
    expect(previewHome.giftedVaults).toEqual(avaHome.giftedVaults);

    const benHome = (await (
      await call('GET', '/api/me/home', { as: ben })
    ).json()) as HomeWithGifts;
    expect(benHome.giftedVaults).toEqual([]);

    const parentHome = (await (
      await call('GET', '/api/me/home', { as: parent })
    ).json()) as HomeWithGifts;
    expect(parentHome.giftedVaults).toEqual([]);
  });

  it('lets the kid dismiss the Home notice idempotently without touching the vault or ledgers', async () => {
    const id = await giftId(ava, { principalCents: 1000, durationDays: 30, giftNote: 'Nice work' });

    // Sibling and parent calling /api/me cannot dismiss Ava's gift (ADR 0003).
    expect((await call('POST', `/api/me/investments/${id}/dismiss-gift`, { as: ben })).status).toBe(
      404,
    );
    expect(
      (await call('POST', `/api/me/investments/${id}/dismiss-gift`, { as: parent })).status,
    ).toBe(404);
    expect(
      (
        await call('POST', `/api/admin/kids/${ben.id}/investments/${id}/dismiss-gift`, {
          as: parent,
        })
      ).status,
    ).toBe(404);

    // Kid dismisses it -> disappears from Home, stays active in Investments, zero ledger writes.
    const first = await call('POST', `/api/me/investments/${id}/dismiss-gift`, { as: ava });
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ ok: true });

    const dismissedAt1 = (await env.DB.prepare(
      'SELECT gift_dismissed_at, status FROM investments WHERE id = ?',
    )
      .bind(id)
      .first<{ gift_dismissed_at: number | null; status: string }>())!;
    expect(dismissedAt1.gift_dismissed_at).toBeTypeOf('number');
    expect(dismissedAt1.status).toBe('active');

    const avaHome = (await (
      await call('GET', '/api/me/home', { as: ava })
    ).json()) as HomeWithGifts;
    expect(avaHome.giftedVaults).toEqual([]);

    // Active Time Vault is still intact in Investments, and ledgers are untouched.
    const list = (await (await call('GET', '/api/me/investments', { as: ava })).json()) as {
      active: { id: number; isGift: boolean }[];
    };
    expect(list.active).toHaveLength(1);
    expect(list.active[0]).toMatchObject({ id, isGift: true });
    expect(await ledgerRowCount(ava.id)).toBe(0);
    await expectLedgerInvariants(ava.id);

    // Repeating dismiss is idempotent and preserves the first timestamp.
    const second = await call('POST', `/api/me/investments/${id}/dismiss-gift`, { as: ava });
    expect(second.status).toBe(200);
    const dismissedAt2 = (await env.DB.prepare(
      'SELECT gift_dismissed_at FROM investments WHERE id = ?',
    )
      .bind(id)
      .first<{ gift_dismissed_at: number | null }>())!;
    expect(dismissedAt2.gift_dismissed_at).toBe(dismissedAt1.gift_dismissed_at);
  });

  it('refuses dismissing a self-funded vault, supports parent preview dismiss, and auto-clears on redeem', async () => {
    await env.DB.prepare('UPDATE users SET balance_cents = 1000 WHERE id = ?').bind(ava.id).run();
    const selfRes = await call('POST', '/api/me/investments', {
      as: ava,
      body: { principalCents: 500, durationDays: 14, clientId: 'self-dismiss-0001' },
    });
    expect(selfRes.status).toBe(201);
    const selfId = ((await selfRes.json()) as { id: number }).id;
    expect(
      (await call('POST', `/api/me/investments/${selfId}/dismiss-gift`, { as: ava })).status,
    ).toBe(404);

    // Parent View-as-kid dismisses gift #1.
    const g1 = await giftId(ava);
    const previewDismiss = await call(
      'POST',
      `/api/admin/kids/${ava.id}/investments/${g1}/dismiss-gift`,
      { as: parent },
    );
    expect(previewDismiss.status).toBe(200);

    // Gift #2 is redeemed without being dismissed first -> Home clears it automatically.
    const g2 = await giftId(ava);
    await markMatured(g2);
    expect((await call('POST', `/api/me/investments/${g2}/redeem`, { as: ava })).status).toBe(200);
    const home = (await (await call('GET', '/api/me/home', { as: ava })).json()) as HomeWithGifts;
    expect(home.giftedVaults).toEqual([]);
    const row = await env.DB.prepare('SELECT gift_dismissed_at FROM investments WHERE id = ?')
      .bind(g2)
      .first<{ gift_dismissed_at: number | null }>();
    expect(row!.gift_dismissed_at).toBeTypeOf('number');
  });
});
