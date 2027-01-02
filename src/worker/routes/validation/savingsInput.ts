// Shared input validation and HTTP handlers for kid and parent-preview Savings routes (ADR 0035).
// Permanent.
//
// Why shared: /api/me/savings* and /api/admin/kids/:id/savings* follow identical rules (ADR 0022),
// differing only in how `kidId` is chosen (session vs. URL parameter) while `actorId` is ALWAYS
// the signed-in person so audit trails record whether the kid or a parent acted.
import type { Context } from 'hono';
import type { AppContext } from '../../bindings';
import {
  MAX_AUTO_SAVE_KEEP_CENTS,
  SAVINGS_MAX_TRANSFER_CENTS,
  type AutoSaveConfig,
} from '../../domain/savings';
import {
  depositToSavings,
  redeemSavingsInterest,
  setKidAutoSaveConfig,
  withdrawFromSavings,
} from '../../repositories/savings';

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
