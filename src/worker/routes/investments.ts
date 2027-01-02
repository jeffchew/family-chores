// Routes for Kid Time Vault (CD) investments (ADR 0034, ADR 0045): the kid's own
// `/api/me/investments*` and the parent's View-as-kid & gift routes
// `/api/admin/kids/:id/investments*`. Permanent.
//
// Why one file: both route groups follow identical rules (ADR 0022), differing only in where
// `kidId` comes from (session vs. URL parameter) while `actorId` is always the signed-in person so
// audit trails record whether the kid or a parent acted.
import { Hono, type Context } from 'hono';
import type { AppContext } from '../bindings';
import { nowSeconds } from '../domain/clock';
import {
  findInvestmentTerm,
  isPresetPrincipalCents,
  isValidGiftPrincipalCents,
  MAX_GIFT_NOTE_LENGTH,
} from '../domain/investments';
import type { InvestmentBucket } from '../domain/savings';
import {
  buyInvestment,
  cancelInvestment,
  dismissGiftedInvestment,
  giftInvestment,
  listKidInvestments,
  redeemInvestment,
} from '../repositories/investments';
import { findActiveKidIds } from '../repositories/users';
import { notifyTimeVaultGifted, runPushInBackground } from '../services/notify';
import { silentPushSender, type PushSender } from '../services/push';
import { parseId } from './helpers';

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

/** Signed-in kid's own Time Vault routes mounted at `/api/me`. */
export function createMeInvestmentRoutes(): Hono<AppContext> {
  const me = new Hono<AppContext>();

  // My Time Vault (CD) investments (ADR 0034). Always available even when shop_open = 0.
  me.get('/investments', async (c) => {
    const actor = c.get('actor');
    if (actor.role !== 'kid') {
      return c.json({
        balanceCents: 0,
        reservedCents: 0,
        availableCents: 0,
        savingsCents: 0,
        investingCents: 0,
        readyInvestmentsCount: 0,
        lifetimeBonusCents: 0,
        maxActive: 10,
        serverNow: nowSeconds(),
        active: [],
      });
    }
    return c.json(await listKidInvestments(c.env.DB, actor.id));
  });

  // Open a new preset Time Vault (CD) immediately without parent approval (ADR 0034, ADR 0035).
  me.post('/investments', async (c) => {
    const actor = c.get('actor');
    const body = parseBuyInvestmentBody(await c.req.json().catch(() => null));
    if (!body) return c.json({ error: 'invalid_input' }, 400);
    if (actor.role !== 'kid') return c.json({ error: 'not_found' }, 404);
    return handleBuyInvestment(c, { kidId: actor.id, actorId: actor.id, body });
  });

  // Redeem a matured Time Vault (CD) to either Spendable (default) or Savings (ADR 0035).
  me.post('/investments/:id/redeem', async (c) => {
    const actor = c.get('actor');
    const id = Number(c.req.param('id'));
    const rawText = await c.req.text();
    let parsedRaw: unknown = null;
    if (rawText.trim() !== '') {
      try {
        parsedRaw = JSON.parse(rawText);
      } catch {
        return c.json({ error: 'invalid_input' }, 400);
      }
    }
    const body = parseRedeemInvestmentBody(parsedRaw);
    if (!body) return c.json({ error: 'invalid_input' }, 400);
    if (actor.role !== 'kid' || !Number.isInteger(id) || id <= 0) {
      return c.json({ error: 'not_found' }, 404);
    }
    return handleRedeemInvestment(c, {
      investmentId: id,
      kidId: actor.id,
      actorId: actor.id,
      destination: body.destination,
    });
  });

  // Cancel an unmatured Time Vault (CD) early, returning principal and forfeiting the bonus.
  me.post('/investments/:id/cancel', async (c) => {
    const actor = c.get('actor');
    const id = Number(c.req.param('id'));
    if (actor.role !== 'kid' || !Number.isInteger(id) || id <= 0) {
      return c.json({ error: 'not_found' }, 404);
    }
    return handleCancelInvestment(c, { investmentId: id, kidId: actor.id, actorId: actor.id });
  });

  // Dismiss a parent-gifted Time Vault banner from my Home screen (ADR 0045).
  me.post('/investments/:id/dismiss-gift', async (c) => {
    const actor = c.get('actor');
    const id = Number(c.req.param('id'));
    if (actor.role !== 'kid' || !Number.isInteger(id) || id <= 0) {
      return c.json({ error: 'not_found' }, 404);
    }
    return handleDismissGiftedInvestment(c, { investmentId: id, kidId: actor.id });
  });

  return me;
}

/** Parent View-as-kid and gift Time Vault routes mounted at `/api/admin`. */
export function createAdminInvestmentRoutes(push: PushSender = silentPushSender): Hono<AppContext> {
  const admin = new Hono<AppContext>();

  admin.get('/kids/:id/investments', async (c) => {
    const id = parseId(c.req.param('id'));
    if (id === null) return c.json({ error: 'invalid_input' }, 400);
    if (!(await findActiveKidIds(c.env.DB, [id])).has(id)) {
      return c.json({ error: 'not_found' }, 404);
    }
    return c.json(await listKidInvestments(c.env.DB, id));
  });

  // A parent gifts a Time Vault to a kid (ADR 0045). Unlike the buy route below this is parent-only
  // money: it never debits the kid, cannot be cancelled early, and sends the kid a push.
  admin.post('/kids/:id/investments/gift', async (c) => {
    const id = parseId(c.req.param('id'));
    const body = parseGiftInvestmentBody(await c.req.json().catch(() => null));
    if (id === null || !body) return c.json({ error: 'invalid_input' }, 400);
    if (!(await findActiveKidIds(c.env.DB, [id])).has(id)) {
      return c.json({ error: 'not_found' }, 404);
    }
    return handleGiftInvestment(c, { kidId: id, actorId: c.get('actor').id, body }, push);
  });

  admin.post('/kids/:id/investments', async (c) => {
    const id = parseId(c.req.param('id'));
    const body = parseBuyInvestmentBody(await c.req.json().catch(() => null));
    if (id === null || !body) return c.json({ error: 'invalid_input' }, 400);
    if (!(await findActiveKidIds(c.env.DB, [id])).has(id)) {
      return c.json({ error: 'not_found' }, 404);
    }
    return handleBuyInvestment(c, { kidId: id, actorId: c.get('actor').id, body });
  });

  admin.post('/kids/:id/investments/:investmentId/redeem', async (c) => {
    const id = parseId(c.req.param('id'));
    const investmentId = parseId(c.req.param('investmentId'));
    const rawText = await c.req.text();
    let parsedRaw: unknown = null;
    if (rawText.trim() !== '') {
      try {
        parsedRaw = JSON.parse(rawText);
      } catch {
        return c.json({ error: 'invalid_input' }, 400);
      }
    }
    const body = parseRedeemInvestmentBody(parsedRaw);
    if (id === null || investmentId === null || !body) {
      return c.json({ error: 'invalid_input' }, 400);
    }
    if (!(await findActiveKidIds(c.env.DB, [id])).has(id)) {
      return c.json({ error: 'not_found' }, 404);
    }
    return handleRedeemInvestment(c, {
      investmentId,
      kidId: id,
      actorId: c.get('actor').id,
      destination: body.destination,
    });
  });

  admin.post('/kids/:id/investments/:investmentId/cancel', async (c) => {
    const id = parseId(c.req.param('id'));
    const investmentId = parseId(c.req.param('investmentId'));
    if (id === null || investmentId === null) return c.json({ error: 'invalid_input' }, 400);
    if (!(await findActiveKidIds(c.env.DB, [id])).has(id)) {
      return c.json({ error: 'not_found' }, 404);
    }
    return handleCancelInvestment(c, { investmentId, kidId: id, actorId: c.get('actor').id });
  });

  // Parent View-as-kid twin for dismissing a gifted Time Vault banner from Kid Home (ADR 0022, 0045).
  admin.post('/kids/:id/investments/:investmentId/dismiss-gift', async (c) => {
    const id = parseId(c.req.param('id'));
    const investmentId = parseId(c.req.param('investmentId'));
    if (id === null || investmentId === null) return c.json({ error: 'invalid_input' }, 400);
    if (!(await findActiveKidIds(c.env.DB, [id])).has(id)) {
      return c.json({ error: 'not_found' }, 404);
    }
    return handleDismissGiftedInvestment(c, { investmentId, kidId: id });
  });

  return admin;
}
