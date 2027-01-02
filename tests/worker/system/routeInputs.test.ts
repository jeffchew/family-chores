// Tests for the shared request validators and handlers in src/worker/routes/savingsInput.ts,
// investmentInput.ts and achievementInput.ts. Permanent.
//
// Why: the kid routes (/api/me/...) and the parent "View as kid" routes (/api/admin/kids/:id/...)
// share these files (ADR 0022), so one mistake changes both. The validators decide what the Worker
// will even try to do with money (ADR 0034, 0035), so the edges matter: the exact limits, a
// non-integer, a string where a number belongs, an unknown mode. The handlers turn every refusal
// the repositories can give into the right HTTP status and error code, which the app reads to
// decide whether to retry or show a message.
//
// How: validators are plain functions, so they are called directly. Handlers are called with a
// small stand-in for the Hono context (`env` and `json`) over the real test D1, which reaches
// refusals that the normal request path cannot send (for example a body that the validator would
// already have rejected). The happy paths through HTTP are in savings.test.ts, investments.test.ts
// and achievements.test.ts.
import { env } from 'cloudflare:workers';
import type { Context } from 'hono';
import { beforeEach, describe, expect, it } from 'vitest';
import type { AppContext } from '../../../src/worker/bindings';
import { adjustKidMoney } from '../../../src/worker/repositories/adjustments';
import { MAX_SAVINGS_TRANSFERS_PER_WINDOW } from '../../../src/worker/repositories/savings';
import {
  handleClaimChoreBadge,
  handleClaimCountdownChallenge,
  handleClaimHabitMonth,
  handleClaimHabitWeek,
  parseClaimHabitMonthBody,
  parseClaimHabitWeekBody,
} from '../../../src/worker/routes/validation/achievementInput';
import {
  handleBuyInvestment,
  handleCancelInvestment,
  handleRedeemInvestment,
  parseBuyInvestmentBody,
  parseRedeemInvestmentBody,
} from '../../../src/worker/routes/validation/investmentInput';
import {
  handleDepositToSavings,
  handleRedeemSavingsInterest,
  handleSetAutoSave,
  handleWithdrawFromSavings,
  parseAutoSaveBody,
  parseSavingsTransferBody,
} from '../../../src/worker/routes/validation/savingsInput';
import {
  MAX_AUTO_SAVE_KEEP_CENTS,
  SAVINGS_MAX_TRANSFER_CENTS,
} from '../../../src/worker/domain/savings';
import { resetAuthTables, signedIn, type Caller } from '../../helpers';

const NOT_OBJECTS: unknown[] = [null, undefined, 'text', 12, true, [], [{ amountCents: 100 }]];
const MISSING_ID = 999_999;

describe('parseClaimHabitWeekBody', () => {
  it('accepts a template id and a real calendar date', () => {
    expect(parseClaimHabitWeekBody({ templateId: 4, weekStart: '2026-11-23' })).toEqual({
      templateId: 4,
      weekStart: '2026-11-23',
    });
  });

  it.each(NOT_OBJECTS)('rejects %j as the whole body', (raw) => {
    expect(parseClaimHabitWeekBody(raw)).toBeNull();
  });

  it.each([0, -1, 1.5, '4', null, undefined, Number.NaN])('rejects templateId %j', (templateId) => {
    expect(parseClaimHabitWeekBody({ templateId, weekStart: '2026-11-23' })).toBeNull();
  });

  it.each(['2026-02-31', '2026-13-01', '2026-11-3', 'last week', '', 20261123, null, undefined])(
    'rejects weekStart %j',
    (weekStart) => {
      expect(parseClaimHabitWeekBody({ templateId: 4, weekStart })).toBeNull();
    },
  );
});

describe('parseClaimHabitMonthBody', () => {
  it('accepts a template id and a YYYY-MM month', () => {
    expect(parseClaimHabitMonthBody({ templateId: 4, monthKey: '2026-12' })).toEqual({
      templateId: 4,
      monthKey: '2026-12',
    });
  });

  it.each(NOT_OBJECTS)('rejects %j as the whole body', (raw) => {
    expect(parseClaimHabitMonthBody(raw)).toBeNull();
  });

  it.each([0, -3, 2.5, '4', null, undefined])('rejects templateId %j', (templateId) => {
    expect(parseClaimHabitMonthBody({ templateId, monthKey: '2026-12' })).toBeNull();
  });

  it.each(['2026-00', '2026-13', '2026-1', '26-12', '2026-12-01', '', 202612, null, undefined])(
    'rejects monthKey %j',
    (monthKey) => {
      expect(parseClaimHabitMonthBody({ templateId: 4, monthKey })).toBeNull();
    },
  );
});

describe('parseBuyInvestmentBody', () => {
  const valid = { principalCents: 1000, durationDays: 30, clientId: 'invest-0001' };

  it('accepts a preset amount and term and defaults to paying from Spendable', () => {
    expect(parseBuyInvestmentBody(valid)).toEqual({ ...valid, source: 'spendable' });
  });

  it('accepts every preset amount and term', () => {
    for (const principalCents of [500, 1000, 2000, 5000]) {
      for (const durationDays of [14, 30, 90]) {
        expect(parseBuyInvestmentBody({ ...valid, principalCents, durationDays })).not.toBeNull();
      }
    }
  });

  it('takes Savings as the source, and treats null like "not given"', () => {
    expect(parseBuyInvestmentBody({ ...valid, source: 'savings' })?.source).toBe('savings');
    expect(parseBuyInvestmentBody({ ...valid, source: null })?.source).toBe('spendable');
  });

  it('trims the clientId and measures its length after trimming', () => {
    expect(parseBuyInvestmentBody({ ...valid, clientId: '  invest-0001  ' })?.clientId).toBe(
      'invest-0001',
    );
    expect(parseBuyInvestmentBody({ ...valid, clientId: '  short  ' })).toBeNull();
  });

  it.each(NOT_OBJECTS)('rejects %j as the whole body', (raw) => {
    expect(parseBuyInvestmentBody(raw)).toBeNull();
  });

  it.each([0, 100, 1500, 2500.5, 5001, -1000, '1000', null, undefined])(
    'rejects principalCents %j',
    (principalCents) => {
      expect(parseBuyInvestmentBody({ ...valid, principalCents })).toBeNull();
    },
  );

  it.each([0, 7, 15, 30.5, 365, '30', null, undefined])(
    'rejects durationDays %j',
    (durationDays) => {
      expect(parseBuyInvestmentBody({ ...valid, durationDays })).toBeNull();
    },
  );

  it.each(['bank', 'Savings', '', 5, {}, true])('rejects source %j', (source) => {
    expect(parseBuyInvestmentBody({ ...valid, source })).toBeNull();
  });

  it.each([undefined, null, 12345678, '', '1234567', 'x'.repeat(65)])(
    'rejects clientId %j',
    (clientId) => {
      expect(parseBuyInvestmentBody({ ...valid, clientId })).toBeNull();
    },
  );

  it('accepts a clientId of exactly 8 and exactly 64 characters', () => {
    expect(parseBuyInvestmentBody({ ...valid, clientId: 'x'.repeat(8) })).not.toBeNull();
    expect(parseBuyInvestmentBody({ ...valid, clientId: 'x'.repeat(64) })).not.toBeNull();
  });
});

describe('parseRedeemInvestmentBody', () => {
  it('defaults to Spendable for an empty or missing body (older apps send none)', () => {
    expect(parseRedeemInvestmentBody(null)).toEqual({ destination: 'spendable' });
    expect(parseRedeemInvestmentBody(undefined)).toEqual({ destination: 'spendable' });
    expect(parseRedeemInvestmentBody({})).toEqual({ destination: 'spendable' });
    expect(parseRedeemInvestmentBody({ destination: null })).toEqual({ destination: 'spendable' });
  });

  it('accepts either destination', () => {
    expect(parseRedeemInvestmentBody({ destination: 'savings' })).toEqual({
      destination: 'savings',
    });
    expect(parseRedeemInvestmentBody({ destination: 'spendable' })).toEqual({
      destination: 'spendable',
    });
  });

  it.each(['savings', 5, true, [], ['savings']])('rejects %j as the whole body', (raw) => {
    expect(parseRedeemInvestmentBody(raw)).toBeNull();
  });

  it.each(['bank', 'SAVINGS', '', 7, {}])('rejects destination %j', (destination) => {
    expect(parseRedeemInvestmentBody({ destination })).toBeNull();
  });
});

describe('parseSavingsTransferBody', () => {
  const valid = { amountCents: 250, clientId: 'savings-0001' };

  it('accepts a positive whole amount and a clientId', () => {
    expect(parseSavingsTransferBody(valid)).toEqual(valid);
  });

  it('accepts 1 cent and the largest allowed transfer', () => {
    expect(parseSavingsTransferBody({ ...valid, amountCents: 1 })).not.toBeNull();
    expect(
      parseSavingsTransferBody({ ...valid, amountCents: SAVINGS_MAX_TRANSFER_CENTS }),
    ).not.toBeNull();
  });

  it('trims the clientId', () => {
    expect(parseSavingsTransferBody({ ...valid, clientId: '  savings-0001 ' })?.clientId).toBe(
      'savings-0001',
    );
  });

  it.each(NOT_OBJECTS)('rejects %j as the whole body', (raw) => {
    expect(parseSavingsTransferBody(raw)).toBeNull();
  });

  it.each([0, -1, 0.5, 10.25, SAVINGS_MAX_TRANSFER_CENTS + 1, '250', null, undefined, Number.NaN])(
    'rejects amountCents %j',
    (amountCents) => {
      expect(parseSavingsTransferBody({ ...valid, amountCents })).toBeNull();
    },
  );

  it.each([undefined, null, 12345678, '', '1234567', ' 1234567 ', 'x'.repeat(65)])(
    'rejects clientId %j',
    (clientId) => {
      expect(parseSavingsTransferBody({ ...valid, clientId })).toBeNull();
    },
  );

  it('accepts a clientId of exactly 8 and exactly 64 characters', () => {
    expect(parseSavingsTransferBody({ ...valid, clientId: 'x'.repeat(8) })).not.toBeNull();
    expect(parseSavingsTransferBody({ ...valid, clientId: 'x'.repeat(64) })).not.toBeNull();
  });
});

describe('parseAutoSaveBody', () => {
  it('turns Auto-Save off and ignores any value that came with it', () => {
    expect(parseAutoSaveBody({ mode: 'off' })).toEqual({ mode: 'off', value: 0 });
    expect(parseAutoSaveBody({ mode: 'off', value: 50 })).toEqual({ mode: 'off', value: 0 });
    expect(parseAutoSaveBody({ mode: 'off', value: 'junk' })).toEqual({ mode: 'off', value: 0 });
  });

  it('accepts a percent from 1 to 100', () => {
    expect(parseAutoSaveBody({ mode: 'percent', value: 1 })).toEqual({ mode: 'percent', value: 1 });
    expect(parseAutoSaveBody({ mode: 'percent', value: 25 })).toEqual({
      mode: 'percent',
      value: 25,
    });
    expect(parseAutoSaveBody({ mode: 'percent', value: 100 })).toEqual({
      mode: 'percent',
      value: 100,
    });
  });

  it.each([0, -5, 101, 12.5])('rejects a percent of %j', (value) => {
    expect(parseAutoSaveBody({ mode: 'percent', value })).toBeNull();
  });

  it('accepts a keep-spendable amount from 0 up to the transfer limit', () => {
    expect(parseAutoSaveBody({ mode: 'keep_spendable', value: 0 })).toEqual({
      mode: 'keep_spendable',
      value: 0,
    });
    expect(parseAutoSaveBody({ mode: 'keep_spendable', value: 500 })).toEqual({
      mode: 'keep_spendable',
      value: 500,
    });
    expect(parseAutoSaveBody({ mode: 'keep_spendable', value: MAX_AUTO_SAVE_KEEP_CENTS })).toEqual({
      mode: 'keep_spendable',
      value: MAX_AUTO_SAVE_KEEP_CENTS,
    });
  });

  it.each([-1, MAX_AUTO_SAVE_KEEP_CENTS + 1, 0.5])(
    'rejects a keep-spendable amount of %j',
    (value) => {
      expect(parseAutoSaveBody({ mode: 'keep_spendable', value })).toBeNull();
    },
  );

  it.each(['10', null, undefined, Number.NaN])('rejects a value of %j', (value) => {
    expect(parseAutoSaveBody({ mode: 'percent', value })).toBeNull();
    expect(parseAutoSaveBody({ mode: 'keep_spendable', value })).toBeNull();
  });

  it.each(['everything', 'PERCENT', '', null, undefined, 5])('rejects mode %j', (mode) => {
    expect(parseAutoSaveBody({ mode, value: 10 })).toBeNull();
  });

  it.each(NOT_OBJECTS)('rejects %j as the whole body', (raw) => {
    expect(parseAutoSaveBody(raw)).toBeNull();
  });
});

// ---------------------------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------------------------

/** The part of the Hono context the handlers use: the bindings and `c.json`. */
function context(): Context<AppContext> {
  const stub = {
    env,
    json: (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { 'Content-Type': 'application/json' },
      }),
  };
  return stub as unknown as Context<AppContext>;
}

/** Reads a handler's answer as `{ status, body }`. */
async function answer(res: Promise<Response>): Promise<{ status: number; body: unknown }> {
  const r = await res;
  return { status: r.status, body: await r.json() };
}

let parent: Caller;
let ava: Caller;
let fundSeq = 0;

/** Credits a kid's Spendable balance through the ledger so the balance stays honest. */
async function fundKid(kidId: number, amountCents: number): Promise<void> {
  fundSeq += 1;
  await adjustKidMoney(env.DB, {
    kidId,
    deltaCents: amountCents,
    reason: 'Allowance',
    note: null,
    category: null,
    clientId: `inputs-fund-${kidId}-${fundSeq}`,
    actorId: parent.id,
    now: new Date(),
  });
}

beforeEach(async () => {
  await resetAuthTables();
  parent = await signedIn('parent', 'Alex');
  ava = await signedIn('kid', 'Ava');
});

describe('savings handlers', () => {
  const body = (amountCents: number, clientId: string) => ({ amountCents, clientId });

  it('answers a deposit with 201 and the new balances, and a replay with 200', async () => {
    await fundKid(ava.id, 1000);
    const first = await answer(
      handleDepositToSavings(context(), {
        kidId: ava.id,
        actorId: ava.id,
        body: body(400, 'deposit-0001'),
      }),
    );
    expect(first).toMatchObject({
      status: 201,
      body: { replay: false, amountCents: 400, balanceCents: 600, savingsCents: 400 },
    });
    const replay = await answer(
      handleDepositToSavings(context(), {
        kidId: ava.id,
        actorId: ava.id,
        body: body(400, 'deposit-0001'),
      }),
    );
    expect(replay).toMatchObject({
      status: 200,
      body: { replay: true, balanceCents: 600, savingsCents: 400 },
    });
  });

  it('answers a withdraw with 201 and the new balances, and a replay with 200', async () => {
    await fundKid(ava.id, 1000);
    await handleDepositToSavings(context(), {
      kidId: ava.id,
      actorId: ava.id,
      body: body(500, 'deposit-0001'),
    });
    const first = await answer(
      handleWithdrawFromSavings(context(), {
        kidId: ava.id,
        actorId: ava.id,
        body: body(200, 'withdraw-0001'),
      }),
    );
    expect(first).toMatchObject({
      status: 201,
      body: { replay: false, balanceCents: 700, savingsCents: 300 },
    });
    const replay = await answer(
      handleWithdrawFromSavings(context(), {
        kidId: ava.id,
        actorId: ava.id,
        body: body(200, 'withdraw-0001'),
      }),
    );
    expect(replay.status).toBe(200);
  });

  it.each([
    ['deposit', handleDepositToSavings],
    ['withdraw', handleWithdrawFromSavings],
  ] as const)('refuses a %s of an invalid amount with 400', async (_name, handler) => {
    for (const amountCents of [0, -5, 1.5, SAVINGS_MAX_TRANSFER_CENTS + 1]) {
      const res = await answer(
        handler(context(), {
          kidId: ava.id,
          actorId: ava.id,
          body: body(amountCents, 'bad-amount-1'),
        }),
      );
      expect(res).toEqual({ status: 400, body: { error: 'invalid_input' } });
    }
  });

  it.each([
    ['deposit', handleDepositToSavings],
    ['withdraw', handleWithdrawFromSavings],
  ] as const)('refuses a %s for a kid who does not exist with 404', async (_name, handler) => {
    const res = await answer(
      handler(context(), {
        kidId: MISSING_ID,
        actorId: parent.id,
        body: body(100, 'no-such-kid1'),
      }),
    );
    expect(res).toEqual({ status: 404, body: { error: 'not_found' } });
  });

  it.each([
    ['deposit', handleDepositToSavings],
    ['withdraw', handleWithdrawFromSavings],
  ] as const)(
    'refuses a %s with 409 insufficient when the money is not there',
    async (_name, handler) => {
      await fundKid(ava.id, 100);
      const res = await answer(
        handler(context(), { kidId: ava.id, actorId: ava.id, body: body(200, 'too-much-001') }),
      );
      expect(res).toEqual({ status: 409, body: { error: 'insufficient' } });
    },
  );

  it('refuses a clientId reused for a different amount with 409', async () => {
    await fundKid(ava.id, 1000);
    await handleDepositToSavings(context(), {
      kidId: ava.id,
      actorId: ava.id,
      body: body(100, 'reused-id-01'),
    });
    const res = await answer(
      handleDepositToSavings(context(), {
        kidId: ava.id,
        actorId: ava.id,
        body: body(300, 'reused-id-01'),
      }),
    );
    expect(res).toEqual({ status: 409, body: { error: 'client_id_conflict' } });
  });

  it('answers 429 for a withdraw once the 15 minute transfer limit is used up', async () => {
    await fundKid(ava.id, 10_000);
    for (let i = 0; i < MAX_SAVINGS_TRANSFERS_PER_WINDOW; i += 1) {
      const res = await handleDepositToSavings(context(), {
        kidId: ava.id,
        actorId: ava.id,
        body: body(1, `limit-dep-${String(i).padStart(3, '0')}`),
      });
      expect(res.status).toBe(201);
    }
    const blocked = await answer(
      handleWithdrawFromSavings(context(), {
        kidId: ava.id,
        actorId: ava.id,
        body: body(1, 'limit-withdraw-1'),
      }),
    );
    expect(blocked).toEqual({ status: 429, body: { error: 'too_many_requests' } });
  });

  it('refuses to redeem interest for a kid who does not exist (404) or has none (409)', async () => {
    expect(
      await answer(
        handleRedeemSavingsInterest(context(), { kidId: MISSING_ID, actorId: parent.id }),
      ),
    ).toEqual({ status: 404, body: { error: 'not_found' } });
    expect(
      await answer(handleRedeemSavingsInterest(context(), { kidId: ava.id, actorId: ava.id })),
    ).toEqual({ status: 409, body: { error: 'nothing_to_redeem' } });
  });

  it('saves an Auto-Save rule, and says so', async () => {
    const res = await answer(
      handleSetAutoSave(context(), { kidId: ava.id, config: { mode: 'percent', value: 20 } }),
    );
    expect(res).toEqual({
      status: 200,
      body: { ok: true, autoSave: { mode: 'percent', value: 20 } },
    });
    const row = await env.DB.prepare(
      'SELECT auto_save_mode, auto_save_value FROM users WHERE id = ?',
    )
      .bind(ava.id)
      .first();
    expect(row).toEqual({ auto_save_mode: 'percent', auto_save_value: 20 });
  });

  it('refuses an Auto-Save rule the repository will not accept with 400, and changes nothing', async () => {
    await handleSetAutoSave(context(), { kidId: ava.id, config: { mode: 'percent', value: 20 } });
    const res = await answer(
      handleSetAutoSave(context(), { kidId: ava.id, config: { mode: 'percent', value: 500 } }),
    );
    expect(res).toEqual({ status: 400, body: { error: 'invalid_input' } });
    const row = await env.DB.prepare('SELECT auto_save_value FROM users WHERE id = ?')
      .bind(ava.id)
      .first();
    expect(row).toEqual({ auto_save_value: 20 });
  });

  it('refuses an Auto-Save rule for a kid who does not exist, or a parent, with 404', async () => {
    const config = { mode: 'off', value: 0 } as const;
    expect(await answer(handleSetAutoSave(context(), { kidId: MISSING_ID, config }))).toEqual({
      status: 404,
      body: { error: 'not_found' },
    });
    expect(await answer(handleSetAutoSave(context(), { kidId: parent.id, config }))).toEqual({
      status: 404,
      body: { error: 'not_found' },
    });
  });
});

describe('investment handlers', () => {
  const buyBody = (clientId: string, source: 'spendable' | 'savings' = 'spendable') => ({
    principalCents: 500,
    durationDays: 14,
    source,
    clientId,
  });

  /** Moves a vault's dates into the past so it has matured (the table needs created_at < matures_at). */
  async function markMatured(investmentId: number): Promise<void> {
    const past = Math.floor(Date.now() / 1000) - 60;
    await env.DB.prepare(
      'UPDATE investments SET created_at = ? - duration_days * 86400, matures_at = ? WHERE id = ?',
    )
      .bind(past, past, investmentId)
      .run();
  }

  /** Buys a $5 vault for Ava and returns its id. */
  async function buyVault(clientId: string): Promise<number> {
    const res = await answer(
      handleBuyInvestment(context(), { kidId: ava.id, actorId: ava.id, body: buyBody(clientId) }),
    );
    expect(res.status).toBe(201);
    return (res.body as { id: number }).id;
  }

  it('answers a purchase with 201 and the new totals, and a replay with 200', async () => {
    await fundKid(ava.id, 1000);
    const first = await answer(
      handleBuyInvestment(context(), {
        kidId: ava.id,
        actorId: ava.id,
        body: buyBody('vault-buy-0001'),
      }),
    );
    expect(first).toMatchObject({
      status: 201,
      body: {
        replay: false,
        source: 'spendable',
        principalCents: 500,
        bonusCents: 20,
        maturityCents: 520,
        balanceCents: 500,
        investingCents: 500,
      },
    });
    const replay = await answer(
      handleBuyInvestment(context(), {
        kidId: ava.id,
        actorId: ava.id,
        body: buyBody('vault-buy-0001'),
      }),
    );
    expect(replay).toMatchObject({ status: 200, body: { replay: true, balanceCents: 500 } });
  });

  it('refuses a purchase that is not one of the presets with 400', async () => {
    const res = await answer(
      handleBuyInvestment(context(), {
        kidId: ava.id,
        actorId: ava.id,
        body: { ...buyBody('vault-buy-0002'), principalCents: 123 },
      }),
    );
    expect(res).toEqual({ status: 400, body: { error: 'invalid_input' } });
  });

  it('refuses a purchase for a kid who does not exist with 404', async () => {
    const res = await answer(
      handleBuyInvestment(context(), {
        kidId: MISSING_ID,
        actorId: parent.id,
        body: buyBody('vault-buy-0003'),
      }),
    );
    expect(res).toEqual({ status: 404, body: { error: 'not_found' } });
  });

  it('refuses a purchase the chosen bucket cannot pay for with 409', async () => {
    await fundKid(ava.id, 1000);
    const fromSavings = await answer(
      handleBuyInvestment(context(), {
        kidId: ava.id,
        actorId: ava.id,
        body: buyBody('vault-buy-0004', 'savings'),
      }),
    );
    expect(fromSavings).toEqual({ status: 409, body: { error: 'insufficient' } });
  });

  it('refuses to redeem a vault that has not matured (409), then pays it out once it has', async () => {
    await fundKid(ava.id, 1000);
    const id = await buyVault('vault-buy-0005');
    expect(
      await answer(
        handleRedeemInvestment(context(), { investmentId: id, kidId: ava.id, actorId: ava.id }),
      ),
    ).toEqual({ status: 409, body: { error: 'not_matured' } });

    await markMatured(id);
    const paid = await answer(
      handleRedeemInvestment(context(), { investmentId: id, kidId: ava.id, actorId: ava.id }),
    );
    expect(paid).toMatchObject({
      status: 200,
      body: { ok: true, id, destination: 'spendable', principalCents: 500, maturityCents: 520 },
    });
    // 1000 funded - 500 invested + 520 paid out.
    expect((paid.body as { balanceCents: number }).balanceCents).toBe(1020);

    expect(
      await answer(
        handleRedeemInvestment(context(), { investmentId: id, kidId: ava.id, actorId: ava.id }),
      ),
    ).toEqual({ status: 409, body: { error: 'already_redeemed' } });
  });

  it('pays a redeemed vault into Savings when asked to', async () => {
    await fundKid(ava.id, 1000);
    const id = await buyVault('vault-buy-0006');
    await markMatured(id);
    const paid = await answer(
      handleRedeemInvestment(context(), {
        investmentId: id,
        kidId: ava.id,
        actorId: ava.id,
        destination: 'savings',
      }),
    );
    expect(paid).toMatchObject({
      status: 200,
      body: { destination: 'savings', balanceCents: 500, savingsCents: 520 },
    });
  });

  it('refuses to redeem or cancel a vault that does not exist, or belongs to another kid, with 404', async () => {
    await fundKid(ava.id, 1000);
    const id = await buyVault('vault-buy-0007');
    const ben = await signedIn('kid', 'Ben');
    const notFound = { status: 404, body: { error: 'not_found' } };
    expect(
      await answer(
        handleRedeemInvestment(context(), {
          investmentId: MISSING_ID,
          kidId: ava.id,
          actorId: ava.id,
        }),
      ),
    ).toEqual(notFound);
    expect(
      await answer(
        handleRedeemInvestment(context(), { investmentId: id, kidId: ben.id, actorId: ben.id }),
      ),
    ).toEqual(notFound);
    expect(
      await answer(
        handleCancelInvestment(context(), {
          investmentId: MISSING_ID,
          kidId: ava.id,
          actorId: ava.id,
        }),
      ),
    ).toEqual(notFound);
    expect(
      await answer(
        handleCancelInvestment(context(), { investmentId: id, kidId: ben.id, actorId: ben.id }),
      ),
    ).toEqual(notFound);
  });

  it('cancels an unmatured vault and returns the principal, then refuses a second cancel', async () => {
    await fundKid(ava.id, 1000);
    const id = await buyVault('vault-buy-0008');
    const cancelled = await answer(
      handleCancelInvestment(context(), { investmentId: id, kidId: ava.id, actorId: ava.id }),
    );
    expect(cancelled).toEqual({
      status: 200,
      body: {
        ok: true,
        id,
        principalCents: 500,
        balanceCents: 1000,
        savingsCents: 0,
        investingCents: 0,
      },
    });
    expect(
      await answer(
        handleCancelInvestment(context(), { investmentId: id, kidId: ava.id, actorId: ava.id }),
      ),
    ).toEqual({ status: 409, body: { error: 'not_active' } });
  });

  it('refuses to cancel a vault that has already matured, so the earned bonus is not lost', async () => {
    await fundKid(ava.id, 1000);
    const id = await buyVault('vault-buy-0009');
    await markMatured(id);
    expect(
      await answer(
        handleCancelInvestment(context(), { investmentId: id, kidId: ava.id, actorId: ava.id }),
      ),
    ).toEqual({ status: 409, body: { error: 'already_matured' } });
  });
});

describe('achievement claim handlers', () => {
  const notFound = { status: 404, body: { error: 'not_found' } };

  it('answers 404 for a habit week with no matching habit', async () => {
    expect(
      await answer(
        handleClaimHabitWeek(context(), {
          kidId: ava.id,
          actorId: ava.id,
          templateId: MISSING_ID,
          weekStart: '2026-11-23',
        }),
      ),
    ).toEqual(notFound);
  });

  it('answers 404 for a habit month with no matching habit', async () => {
    expect(
      await answer(
        handleClaimHabitMonth(context(), {
          kidId: ava.id,
          actorId: ava.id,
          templateId: MISSING_ID,
          monthKey: '2026-11',
        }),
      ),
    ).toEqual(notFound);
  });

  it('answers 404 for a badge and a challenge that do not exist', async () => {
    expect(
      await answer(
        handleClaimChoreBadge(context(), { kidId: ava.id, actorId: ava.id, badgeId: MISSING_ID }),
      ),
    ).toEqual(notFound);
    expect(
      await answer(
        handleClaimCountdownChallenge(context(), {
          kidId: ava.id,
          actorId: ava.id,
          challengeId: MISSING_ID,
        }),
      ),
    ).toEqual(notFound);
  });

  it('pays nothing when a claim is refused', async () => {
    await handleClaimChoreBadge(context(), { kidId: ava.id, actorId: ava.id, badgeId: MISSING_ID });
    const rows = await env.DB.prepare('SELECT COUNT(*) AS n FROM point_ledger WHERE kid_id = ?')
      .bind(ava.id)
      .first<{ n: number }>();
    expect(rows?.n).toBe(0);
  });
});
