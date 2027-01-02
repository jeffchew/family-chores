// Shared input validation and HTTP handlers for kid and parent-preview investment routes (ADR 0034).
// Permanent.
//
// Why shared: /api/me/investments* and /api/admin/kids/:id/investments* follow identical rules
// (ADR 0022), differing only in how `kidId` is chosen (session vs. URL parameter) while `actorId`
// is ALWAYS the signed-in person so audit trails record whether the kid or a parent acted.
import type { Context } from 'hono';
import type { AppContext } from '../../bindings';
import {
  findInvestmentTerm,
  isPresetPrincipalCents,
  isValidGiftPrincipalCents,
  MAX_GIFT_NOTE_LENGTH,
} from '../../domain/investments';
import { notifyTimeVaultGifted, runPushInBackground } from '../../services/notify';
import type { PushSender } from '../../services/push';
import type { InvestmentBucket } from '../../domain/savings';
import {
  buyInvestment,
  cancelInvestment,
  dismissGiftedInvestment,
  giftInvestment,
  redeemInvestment,
} from '../../repositories/investments';

export interface ParsedBuyInvestmentBody {
  principalCents: number;
  durationDays: number;
  source: InvestmentBucket;
  clientId: string;
}

export interface ParsedGiftInvestmentBody {
  principalCents: number;
  durationDays: number;
  giftNote: string | null;
  clientId: string;
}

export interface ParsedRedeemInvestmentBody {
  destination: InvestmentBucket;
}

function parseBucket(value: unknown, fallback: InvestmentBucket): InvestmentBucket | null {
  if (value === undefined || value === null) return fallback;
  if (value === 'spendable' || value === 'savings') return value;
  return null;
}

/** Validates POST .../investments request body against v1 presets, source bucket, and clientId. */
export function parseBuyInvestmentBody(raw: unknown): ParsedBuyInvestmentBody | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const input = raw as Record<string, unknown>;
  const principalCents = input.principalCents;
  const durationDays = input.durationDays;
  const source = parseBucket(input.source, 'spendable');
  const clientId = typeof input.clientId === 'string' ? input.clientId.trim() : '';

  if (
    typeof principalCents !== 'number' ||
    !Number.isInteger(principalCents) ||
    !isPresetPrincipalCents(principalCents)
  ) {
    return null;
  }
  if (
    typeof durationDays !== 'number' ||
    !Number.isInteger(durationDays) ||
    !findInvestmentTerm(durationDays)
  ) {
    return null;
  }
  if (!source) return null;
  if (clientId.length < 8 || clientId.length > 64) return null;

  return { principalCents, durationDays, source, clientId };
}

/**
 * Validates the parent's POST /api/admin/kids/:id/investments/gift body: a whole-cent principal
 * from $1.00 to $1,000.00, a preset term, an optional short message, and a clientId (ADR 0045).
 */
export function parseGiftInvestmentBody(raw: unknown): ParsedGiftInvestmentBody | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const input = raw as Record<string, unknown>;
  const { principalCents, durationDays, giftNote } = input;
  const clientId = typeof input.clientId === 'string' ? input.clientId.trim() : '';

  if (!isValidGiftPrincipalCents(principalCents)) return null;
  if (
    typeof durationDays !== 'number' ||
    !Number.isInteger(durationDays) ||
    !findInvestmentTerm(durationDays)
  ) {
    return null;
  }
  if (giftNote !== undefined && giftNote !== null && typeof giftNote !== 'string') return null;
  const cleanNote = typeof giftNote === 'string' ? giftNote.trim() : '';
  if (cleanNote.length > MAX_GIFT_NOTE_LENGTH) return null;
  if (clientId.length < 8 || clientId.length > 64) return null;

  return {
    principalCents,
    durationDays,
    giftNote: cleanNote === '' ? null : cleanNote,
    clientId,
  };
}

/**
 * Validates optional POST .../investments/:id/redeem body (`{ destination?: 'spendable' | 'savings' }`).
 * Empty or missing bodies default to `'spendable'` for backward compatibility.
 */
export function parseRedeemInvestmentBody(raw: unknown): ParsedRedeemInvestmentBody | null {
  if (raw === null || raw === undefined) return { destination: 'spendable' };
  if (typeof raw !== 'object' || Array.isArray(raw)) return null;
  const input = raw as Record<string, unknown>;
  const destination = parseBucket(input.destination, 'spendable');
  if (!destination) return null;
  return { destination };
}

/** Shared handler for creating a Time Vault CD for `kidId`, attributed to `actorId`. */
export async function handleBuyInvestment(
  c: Context<AppContext>,
  params: { kidId: number; actorId: number; body: ParsedBuyInvestmentBody },
): Promise<Response> {
  const result = await buyInvestment(c.env.DB, {
    kidId: params.kidId,
    actorId: params.actorId,
    principalCents: params.body.principalCents,
    durationDays: params.body.durationDays,
    source: params.body.source,
    clientId: params.body.clientId,
    now: new Date(),
  });
  if (result.ok) {
    return c.json(
      {
        id: result.investmentId,
        replay: result.replay,
        source: result.source,
        principalCents: result.principalCents,
        bonusCents: result.bonusCents,
        maturityCents: result.maturityCents,
        maturesAt: result.maturesAt,
        balanceCents: result.balanceCents,
        savingsCents: result.savingsCents,
        investingCents: result.investingCents,
      },
      result.replay ? 200 : 201,
    );
  }
  if (result.reason === 'invalid_preset') return c.json({ error: 'invalid_input' }, 400);
  if (result.reason === 'not_found') return c.json({ error: 'not_found' }, 404);
  return c.json({ error: result.reason }, 409);
}

/**
 * Handler for a parent gifting a Time Vault to `kidId` (ADR 0045). The kid is notified by push on
 * the first write only, never on an idempotent replay.
 */
export async function handleGiftInvestment(
  c: Context<AppContext>,
  params: { kidId: number; actorId: number; body: ParsedGiftInvestmentBody },
  push: PushSender,
): Promise<Response> {
  const result = await giftInvestment(c.env.DB, {
    kidId: params.kidId,
    actorId: params.actorId,
    principalCents: params.body.principalCents,
    durationDays: params.body.durationDays,
    giftNote: params.body.giftNote,
    clientId: params.body.clientId,
    now: new Date(),
  });
  if (result.ok) {
    if (!result.replay) {
      runPushInBackground(
        c,
        notifyTimeVaultGifted(c.env.DB, push, {
          kidId: params.kidId,
          principalCents: result.principalCents,
          durationDays: result.durationDays,
          maturityCents: result.maturityCents,
          giftNote: result.giftNote,
        }),
      );
    }
    return c.json(
      {
        id: result.investmentId,
        replay: result.replay,
        principalCents: result.principalCents,
        durationDays: result.durationDays,
        bonusCents: result.bonusCents,
        maturityCents: result.maturityCents,
        maturesAt: result.maturesAt,
        giftNote: result.giftNote,
      },
      result.replay ? 200 : 201,
    );
  }
  if (result.reason === 'invalid_input') return c.json({ error: 'invalid_input' }, 400);
  if (result.reason === 'not_found') return c.json({ error: 'not_found' }, 404);
  return c.json({ error: result.reason }, 409);
}

/** Shared handler for redeeming a matured Time Vault CD for `kidId`, attributed to `actorId`. */
export async function handleRedeemInvestment(
  c: Context<AppContext>,
  params: {
    investmentId: number;
    kidId: number;
    actorId: number;
    destination?: InvestmentBucket;
  },
): Promise<Response> {
  const result = await redeemInvestment(c.env.DB, {
    investmentId: params.investmentId,
    kidId: params.kidId,
    actorId: params.actorId,
    destination: params.destination ?? 'spendable',
    now: new Date(),
  });
  if (result.ok) {
    return c.json({
      ok: true,
      id: result.investmentId,
      destination: result.destination,
      principalCents: result.principalCents,
      bonusCents: result.bonusCents,
      maturityCents: result.maturityCents,
      durationDays: result.durationDays,
      balanceCents: result.balanceCents,
      savingsCents: result.savingsCents,
      investingCents: result.investingCents,
    });
  }
  if (result.reason === 'not_found') return c.json({ error: 'not_found' }, 404);
  return c.json({ error: result.reason }, 409);
}

/** Shared handler for cancelling an unmatured Time Vault CD for `kidId`, attributed to `actorId`. */
export async function handleCancelInvestment(
  c: Context<AppContext>,
  params: { investmentId: number; kidId: number; actorId: number },
): Promise<Response> {
  const result = await cancelInvestment(c.env.DB, {
    investmentId: params.investmentId,
    kidId: params.kidId,
    actorId: params.actorId,
    now: new Date(),
  });
  if (result.ok) {
    return c.json({
      ok: true,
      id: result.investmentId,
      principalCents: result.principalCents,
      balanceCents: result.balanceCents,
      savingsCents: result.savingsCents,
      investingCents: result.investingCents,
    });
  }
  if (result.reason === 'not_found') return c.json({ error: 'not_found' }, 404);
  return c.json({ error: result.reason }, 409);
}

/** Shared handler for dismissing a gifted Time Vault banner from Kid Home (ADR 0045). */
export async function handleDismissGiftedInvestment(
  c: Context<AppContext>,
  params: { investmentId: number; kidId: number },
): Promise<Response> {
  const result = await dismissGiftedInvestment(c.env.DB, {
    investmentId: params.investmentId,
    kidId: params.kidId,
    now: new Date(),
  });
  if (result.ok) return c.json({ ok: true });
  return c.json({ error: 'not_found' }, 404);
}
