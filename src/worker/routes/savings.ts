// Routes for Kid Savings Accounts (ADR 0035): the kid's own `/api/me/savings*` and the parent's
// View-as-kid twins `/api/admin/kids/:id/savings*`. Permanent.
//
// Why one file: both route groups follow identical rules (ADR 0022), differing only in where
// `kidId` comes from (session vs. URL parameter) while `actorId` is always the signed-in person so
// audit trails distinguish kid and parent actions.
import { Hono, type Context } from 'hono';
import type { AppContext } from '../bindings';
import { nowSeconds } from '../domain/clock';
import { localDate } from '../domain/recurrence';
import {
  MAX_AUTO_SAVE_KEEP_CENTS,
  SAVINGS_MAX_TRANSFER_CENTS,
  type AutoSaveConfig,
} from '../domain/savings';
import {
  depositToSavings,
  getKidSavingsSummary,
  redeemSavingsInterest,
  setKidAutoSaveConfig,
  withdrawFromSavings,
} from '../repositories/savings';
import { findActiveKidIds } from '../repositories/users';
import { parseId } from './helpers';

export interface ParsedSavingsTransferBody {
  amountCents: number;
  clientId: string;
}

/** Validates POST .../savings/deposit and .../savings/withdraw request bodies. */
export function parseSavingsTransferBody(raw: unknown): ParsedSavingsTransferBody | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const input = raw as Record<string, unknown>;
  const amountCents = input.amountCents;
  const clientId = typeof input.clientId === 'string' ? input.clientId.trim() : '';

  if (
    typeof amountCents !== 'number' ||
    !Number.isInteger(amountCents) ||
    amountCents <= 0 ||
    amountCents > SAVINGS_MAX_TRANSFER_CENTS
  ) {
    return null;
  }
  if (clientId.length < 8 || clientId.length > 64) return null;

  return { amountCents, clientId };
}

/** Shared handler for depositing from Spendable into Savings for `kidId`, attributed to `actorId`. */
export async function handleDepositToSavings(
  c: Context<AppContext>,
  params: { kidId: number; actorId: number; body: ParsedSavingsTransferBody },
): Promise<Response> {
  const result = await depositToSavings(c.env.DB, {
    kidId: params.kidId,
    actorId: params.actorId,
    amountCents: params.body.amountCents,
    clientId: params.body.clientId,
    now: new Date(),
  });
  if (result.ok) {
    return c.json(
      {
        id: result.transferId,
        replay: result.replay,
        amountCents: result.amountCents,
        balanceCents: result.balanceCents,
        savingsCents: result.savingsCents,
      },
      result.replay ? 200 : 201,
    );
  }
  if (result.reason === 'invalid_amount') return c.json({ error: 'invalid_input' }, 400);
  if (result.reason === 'not_found') return c.json({ error: 'not_found' }, 404);
  if (result.reason === 'too_many_requests') return c.json({ error: 'too_many_requests' }, 429);
  return c.json({ error: result.reason }, 409);
}

/** Shared handler for withdrawing from Savings to Spendable for `kidId`, attributed to `actorId`. */
export async function handleWithdrawFromSavings(
  c: Context<AppContext>,
  params: { kidId: number; actorId: number; body: ParsedSavingsTransferBody },
): Promise<Response> {
  const result = await withdrawFromSavings(c.env.DB, {
    kidId: params.kidId,
    actorId: params.actorId,
    amountCents: params.body.amountCents,
    clientId: params.body.clientId,
    now: new Date(),
  });
  if (result.ok) {
    return c.json(
      {
        id: result.transferId,
        replay: result.replay,
        amountCents: result.amountCents,
        balanceCents: result.balanceCents,
        savingsCents: result.savingsCents,
      },
      result.replay ? 200 : 201,
    );
  }
  if (result.reason === 'invalid_amount') return c.json({ error: 'invalid_input' }, 400);
  if (result.reason === 'not_found') return c.json({ error: 'not_found' }, 404);
  if (result.reason === 'too_many_requests') return c.json({ error: 'too_many_requests' }, 429);
  return c.json({ error: result.reason }, 409);
}

/** Shared handler for redeeming all completed unclaimed Savings interest weeks into Savings. */
export async function handleRedeemSavingsInterest(
  c: Context<AppContext>,
  params: { kidId: number; actorId: number },
): Promise<Response> {
  const result = await redeemSavingsInterest(c.env.DB, {
    kidId: params.kidId,
    actorId: params.actorId,
    now: new Date(),
  });
  if (result.ok) {
    return c.json({
      ok: true,
      redeemedCents: result.redeemedCents,
      weeksCount: result.weeksCount,
      weekKeys: result.weekKeys,
      savingsCents: result.savingsCents,
    });
  }
  if (result.reason === 'not_found') return c.json({ error: 'not_found' }, 404);
  return c.json({ error: result.reason }, 409);
}

/** Validates PUT .../savings/auto-save request body (`{ mode, value? }`). */
export function parseAutoSaveBody(raw: unknown): AutoSaveConfig | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const input = raw as Record<string, unknown>;
  const mode = input.mode;
  if (mode === 'off') return { mode: 'off', value: 0 };
  const value = input.value;
  if (typeof value !== 'number' || !Number.isInteger(value)) return null;
  if (mode === 'percent') {
    if (value < 1 || value > 100) return null;
    return { mode: 'percent', value };
  }
  if (mode === 'keep_spendable') {
    if (value < 0 || value > MAX_AUTO_SAVE_KEEP_CENTS) return null;
    return { mode: 'keep_spendable', value };
  }
  return null;
}

/** Shared handler for updating a kid's Auto-Save rule (ADR 0022, ADR 0035, #28). */
export async function handleSetAutoSave(
  c: Context<AppContext>,
  params: { kidId: number; config: AutoSaveConfig },
): Promise<Response> {
  const result = await setKidAutoSaveConfig(c.env.DB, params);
  if (result.ok) return c.json({ ok: true, autoSave: result.autoSave });
  if (result.reason === 'invalid_input') return c.json({ error: 'invalid_input' }, 400);
  return c.json({ error: 'not_found' }, 404);
}

/** Signed-in kid's own Savings routes mounted at `/api/me`. */
export function createMeSavingsRoutes(): Hono<AppContext> {
  const me = new Hono<AppContext>();

  // My Savings account summary, projected weekly interest, and claimable weeks (ADR 0035).
  // Always available even when shop_open = 0.
  me.get('/savings', async (c) => {
    const actor = c.get('actor');
    if (actor.role !== 'kid') {
      return c.json({
        balanceCents: 0,
        reservedCents: 0,
        availableCents: 0,
        savingsCents: 0,
        weeklyRateBps: 100,
        interestCapCents: 50_000,
        currentWeekKey: localDate(new Date()),
        currentWeekStart: nowSeconds(),
        currentWeekAvgCents: 0,
        projectedInterestCents: 0,
        nextPayoutAt: nowSeconds(),
        claimableWeeks: [],
        unclaimedInterestCents: 0,
        unclaimedWeeksCount: 0,
        lifetimeInterestCents: 0,
        autoSave: { mode: 'off', value: 0 },
        serverNow: nowSeconds(),
        recentActivity: [],
      });
    }
    return c.json(await getKidSavingsSummary(c.env.DB, actor.id));
  });

  // Update my Auto-Save / Auto-Sweep rule for Savings (#28). Kids only.
  me.put('/savings/auto-save', async (c) => {
    const actor = c.get('actor');
    const config = parseAutoSaveBody(await c.req.json().catch(() => null));
    if (!config) return c.json({ error: 'invalid_input' }, 400);
    if (actor.role !== 'kid') return c.json({ error: 'not_found' }, 404);
    return handleSetAutoSave(c, { kidId: actor.id, config });
  });

  // Deposit Spendable -> Savings immediately with no parent approval (ADR 0035).
  me.post('/savings/deposit', async (c) => {
    const actor = c.get('actor');
    const body = parseSavingsTransferBody(await c.req.json().catch(() => null));
    if (!body) return c.json({ error: 'invalid_input' }, 400);
    if (actor.role !== 'kid') return c.json({ error: 'not_found' }, 404);
    return handleDepositToSavings(c, { kidId: actor.id, actorId: actor.id, body });
  });

  // Withdraw Savings -> Spendable immediately with no parent approval (ADR 0035).
  me.post('/savings/withdraw', async (c) => {
    const actor = c.get('actor');
    const body = parseSavingsTransferBody(await c.req.json().catch(() => null));
    if (!body) return c.json({ error: 'invalid_input' }, 400);
    if (actor.role !== 'kid') return c.json({ error: 'not_found' }, 404);
    return handleWithdrawFromSavings(c, { kidId: actor.id, actorId: actor.id, body });
  });

  // Claim all completed unclaimed weekly Savings interest straight into Savings (ADR 0035).
  me.post('/savings/redeem-interest', async (c) => {
    const actor = c.get('actor');
    if (actor.role !== 'kid') return c.json({ error: 'not_found' }, 404);
    return handleRedeemSavingsInterest(c, { kidId: actor.id, actorId: actor.id });
  });

  return me;
}

/** Parent View-as-kid Savings routes mounted at `/api/admin`. */
export function createAdminSavingsRoutes(): Hono<AppContext> {
  const admin = new Hono<AppContext>();

  admin.get('/kids/:id/savings', async (c) => {
    const id = parseId(c.req.param('id'));
    if (id === null) return c.json({ error: 'invalid_input' }, 400);
    if (!(await findActiveKidIds(c.env.DB, [id])).has(id)) {
      return c.json({ error: 'not_found' }, 404);
    }
    return c.json(await getKidSavingsSummary(c.env.DB, id));
  });

  admin.post('/kids/:id/savings/deposit', async (c) => {
    const id = parseId(c.req.param('id'));
    const body = parseSavingsTransferBody(await c.req.json().catch(() => null));
    if (id === null || !body) return c.json({ error: 'invalid_input' }, 400);
    if (!(await findActiveKidIds(c.env.DB, [id])).has(id)) {
      return c.json({ error: 'not_found' }, 404);
    }
    return handleDepositToSavings(c, { kidId: id, actorId: c.get('actor').id, body });
  });

  admin.post('/kids/:id/savings/withdraw', async (c) => {
    const id = parseId(c.req.param('id'));
    const body = parseSavingsTransferBody(await c.req.json().catch(() => null));
    if (id === null || !body) return c.json({ error: 'invalid_input' }, 400);
    if (!(await findActiveKidIds(c.env.DB, [id])).has(id)) {
      return c.json({ error: 'not_found' }, 404);
    }
    return handleWithdrawFromSavings(c, { kidId: id, actorId: c.get('actor').id, body });
  });

  admin.post('/kids/:id/savings/redeem-interest', async (c) => {
    const id = parseId(c.req.param('id'));
    if (id === null) return c.json({ error: 'invalid_input' }, 400);
    if (!(await findActiveKidIds(c.env.DB, [id])).has(id)) {
      return c.json({ error: 'not_found' }, 404);
    }
    return handleRedeemSavingsInterest(c, { kidId: id, actorId: c.get('actor').id });
  });

  admin.put('/kids/:id/savings/auto-save', async (c) => {
    const id = parseId(c.req.param('id'));
    const config = parseAutoSaveBody(await c.req.json().catch(() => null));
    if (id === null || !config) return c.json({ error: 'invalid_input' }, 400);
    if (!(await findActiveKidIds(c.env.DB, [id])).has(id)) {
      return c.json({ error: 'not_found' }, 404);
    }
    return handleSetAutoSave(c, { kidId: id, config });
  });

  return admin;
}
