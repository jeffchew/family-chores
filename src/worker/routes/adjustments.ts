// Routes for ad-hoc money adjustments (spec 5.6, ADR 0020) and kid bonus requests (ADR 0022):
// `/api/me/bonus-requests*` and `/api/admin/kids/:id/{adjustments,bonus-requests*}`. Permanent.
import { Hono, type Context } from 'hono';
import type { AppContext } from '../bindings';
import {
  parseAdjustmentCategory,
  parseBonusRequestCategory,
  type AdjustmentCategory,
  type BonusRequestCategory,
} from '../domain/categories';
import { adjustKidMoney } from '../repositories/adjustments';
import { cancelBonusRequest, requestBonus } from '../repositories/bonusRequests';
import { findActiveKidIds } from '../repositories/users';
import { notifyBonusRequested, notifyMoneyAdjusted, runPushInBackground } from '../services/notify';
import { silentPushSender, type PushSender } from '../services/push';
import { asObject, isIntBetween, MAX_COMMENT, MAX_VALUE_CENTS, parseId } from './helpers';

const MAX_REASON = 100;
const MAX_NOTE = 500;

interface AdjustmentBody {
  clientId: string;
  deltaCents: number;
  reason: string;
  note: string | null;
  category: AdjustmentCategory | null;
}

interface BonusRequestBody {
  clientId: string;
  amountCents: number;
  comment: string;
  category: BonusRequestCategory | null;
}

function parseAdjustmentBody(raw: unknown): AdjustmentBody | null {
  const body = asObject(raw);
  if (!body) return null;
  const { clientId, direction, amountCents, reason, note, category } = body;
  if (typeof clientId !== 'string' || clientId.length < 8 || clientId.length > 64) return null;
  if (direction !== 'add' && direction !== 'deduct') return null;
  if (!isIntBetween(amountCents, 1, MAX_VALUE_CENTS)) return null;
  if (typeof reason !== 'string') return null;
  const cleanReason = reason.trim();
  if (cleanReason.length < 1 || cleanReason.length > MAX_REASON) return null;
  if (note !== undefined && note !== null && typeof note !== 'string') return null;
  const cleanNote = typeof note === 'string' ? note.trim() : '';
  if (cleanNote.length > MAX_NOTE) return null;
  let cleanCategory: AdjustmentCategory | null = null;
  if (category !== undefined && category !== null) {
    cleanCategory = parseAdjustmentCategory(direction, category);
    if (!cleanCategory) return null;
  }
  return {
    clientId,
    deltaCents: direction === 'add' ? amountCents : -amountCents,
    reason: cleanReason,
    note: cleanNote === '' ? null : cleanNote,
    category: cleanCategory,
  };
}

function parseBonusRequestBody(raw: unknown): BonusRequestBody | null {
  const body = asObject(raw);
  if (!body) return null;
  const { clientId, amountCents, comment, category } = body;
  if (typeof clientId !== 'string' || clientId.length < 8 || clientId.length > 64) return null;
  if (!isIntBetween(amountCents, 1, MAX_VALUE_CENTS)) return null;
  if (typeof comment !== 'string') return null;
  const cleanComment = comment.trim();
  if (cleanComment.length < 1 || cleanComment.length > MAX_COMMENT) return null;
  let cleanCategory: BonusRequestCategory | null = null;
  if (category !== undefined && category !== null) {
    cleanCategory = parseBonusRequestCategory(category);
    if (!cleanCategory) return null;
  }
  return { clientId, amountCents, comment: cleanComment, category: cleanCategory };
}

async function submitBonusRequest(
  c: Context<AppContext>,
  kidId: number,
  body: BonusRequestBody,
  push: PushSender,
  requestedBy?: number,
): Promise<Response> {
  const result = await requestBonus(c.env.DB, {
    kidId,
    ...body,
    now: new Date(),
    requestedBy,
  });
  if (result.ok) {
    if (!result.replay) {
      runPushInBackground(
        c,
        notifyBonusRequested(c.env.DB, push, {
          bonusRequestId: result.bonusRequestId,
          excludeParentId: requestedBy,
        }),
      );
    }
    return c.json({ id: result.bonusRequestId, replay: result.replay }, result.replay ? 200 : 201);
  }
  return result.reason === 'not_found'
    ? c.json({ error: 'not_found' }, 404)
    : c.json({ error: result.reason }, 409);
}

/** Signed-in kid's own bonus request routes mounted at `/api/me`. */
export function createMeBonusRequestRoutes(push: PushSender = silentPushSender): Hono<AppContext> {
  const me = new Hono<AppContext>();

  me.post('/bonus-requests', async (c) => {
    const actor = c.get('actor');
    const body = parseBonusRequestBody(await c.req.json().catch(() => null));
    if (!body) return c.json({ error: 'invalid_input' }, 400);
    if (actor.role !== 'kid') return c.json({ error: 'not_found' }, 404);
    return submitBonusRequest(c, actor.id, body, push);
  });

  me.post('/bonus-requests/:id/cancel', async (c) => {
    const actor = c.get('actor');
    const id = Number(c.req.param('id'));
    if (actor.role !== 'kid' || !Number.isInteger(id)) return c.json({ error: 'not_found' }, 404);
    const result = await cancelBonusRequest(c.env.DB, {
      bonusRequestId: id,
      kidId: actor.id,
      now: new Date(),
    });
    if (result.ok) return c.json({ ok: true });
    return result.reason === 'not_found'
      ? c.json({ error: 'not_found' }, 404)
      : c.json({ error: result.reason }, 409);
  });

  return me;
}

/** Parent adjustment and View-as-kid bonus request routes mounted at `/api/admin`. */
export function createAdminAdjustmentRoutes(push: PushSender = silentPushSender): Hono<AppContext> {
  const adjustments = new Hono<AppContext>();

  adjustments.post('/kids/:id/adjustments', async (c) => {
    const kidId = parseId(c.req.param('id'));
    if (kidId === null) return c.json({ error: 'invalid_input' }, 400);
    const body = parseAdjustmentBody(await c.req.json().catch(() => null));
    if (!body) return c.json({ error: 'invalid_input' }, 400);
    const result = await adjustKidMoney(c.env.DB, {
      kidId,
      ...body,
      actorId: c.get('actor').id,
      now: new Date(),
    });
    if (result.ok) {
      if (!result.replay) {
        runPushInBackground(
          c,
          notifyMoneyAdjusted(c.env.DB, push, {
            kidId,
            deltaCents: body.deltaCents,
            reason: body.reason,
            note: body.note,
          }),
        );
      }
      return c.json({ id: result.adjustmentId, replay: result.replay }, result.replay ? 200 : 201);
    }
    return result.reason === 'not_found'
      ? c.json({ error: 'not_found' }, 404)
      : c.json({ error: result.reason }, 409);
  });

  adjustments.post('/kids/:id/bonus-requests', async (c) => {
    const kidId = parseId(c.req.param('id'));
    if (kidId === null) return c.json({ error: 'invalid_input' }, 400);
    const body = parseBonusRequestBody(await c.req.json().catch(() => null));
    if (!body) return c.json({ error: 'invalid_input' }, 400);
    if (!(await findActiveKidIds(c.env.DB, [kidId])).has(kidId)) {
      return c.json({ error: 'not_found' }, 404);
    }
    return submitBonusRequest(c, kidId, body, push, c.get('actor').id);
  });

  adjustments.post('/kids/:id/bonus-requests/:bonusRequestId/cancel', async (c) => {
    const kidId = parseId(c.req.param('id'));
    const bonusRequestId = parseId(c.req.param('bonusRequestId'));
    if (kidId === null || bonusRequestId === null) return c.json({ error: 'invalid_input' }, 400);
    if (!(await findActiveKidIds(c.env.DB, [kidId])).has(kidId)) {
      return c.json({ error: 'not_found' }, 404);
    }
    const result = await cancelBonusRequest(c.env.DB, { bonusRequestId, kidId, now: new Date() });
    if (result.ok) return c.json({ ok: true });
    return result.reason === 'not_found'
      ? c.json({ error: 'not_found' }, 404)
      : c.json({ error: result.reason }, 409);
  });

  return adjustments;
}
