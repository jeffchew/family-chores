// Parent-only route for ad-hoc money changes: POST /api/admin/kids/:id/adjustments
// (spec 5.6, ADR 0020), plus the "View as kid" preview twins for bonus requests (ADR 0022).
// Permanent.
//
// Why a separate file: adjustments and bonus requests are their own area, and the body rules are
// specific to them. Mounted at /api/admin in src/worker/index.ts, behind requireSession +
// requireRole('parent'), so a kid or an anonymous caller never reaches it (ADR 0003).
import { Hono } from 'hono';
import type { AppContext } from '../bindings';
import { parseAdjustmentCategory, type AdjustmentCategory } from '../domain/categories';
import { notifyMoneyAdjusted, runPushInBackground } from '../services/notify';
import { silentPushSender, type PushSender } from '../services/push';
import { adjustKidMoney } from '../repositories/adjustments';
import { cancelBonusRequest } from '../repositories/bonusRequests';
import { findActiveKidIds } from '../repositories/users';
import { asObject, isIntBetween, MAX_VALUE_CENTS, parseId } from './adminChores';
import { parseBonusRequestBody, submitBonusRequest } from './validation/bonusRequestInput';

// The longest reason and note a parent can write. A reason is a short phrase; a note a few lines.
const MAX_REASON = 100;
const MAX_NOTE = 500;

// What the parent asked for, checked and in the form the repository takes.
interface AdjustmentBody {
  clientId: string;
  // Positive to add, negative to deduct.
  deltaCents: number;
  reason: string;
  note: string | null;
  category: AdjustmentCategory | null;
}

/**
 * Validates the { clientId, direction, amountCents, reason, note?, category? } body.
 *
 * Why direction and a positive amount instead of a signed number: the two buttons on Home are
 * "Add" and "Deduct", so the request says which one was tapped and the amount stays a plain
 * positive number a person typed. The reason is mandatory (spec 5.6). Category is validated
 * against direction-specific presets (ADR 0031); omitted/null stays allowed for rolling deploys
 * while the UI requires picking one.
 *
 * @returns The clean input, or null if the body is not valid.
 */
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

/** Builds the adjustment and bonus-request preview routes. Mounted at /api/admin. */
export function createAdminAdjustmentRoutes(push: PushSender = silentPushSender): Hono<AppContext> {
  const adjustments = new Hono<AppContext>();

  // Adds money to a kid or takes money away. An unknown, inactive or non-kid id is 404 (ADR 0003).
  // A deduct larger than the kid's available money is 409 insufficient (ADR 0020). A retry with the
  // same clientId answers 200 with replay true and changes nothing; a first write answers 201.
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

  // A parent taps "Request bonus" for a kid from "View as kid" (ADR 0022). It makes the same
  // pending bonus request the kid's own tap would, so it still waits for approval, but it is
  // stamped with the parent's id (requested_by) so history says who acted.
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

  // A parent taps "Cancel" on a kid's pending bonus request from "View as kid" (ADR 0022): the
  // same take-back the kid has. The request must belong to that kid, so a mismatched pair gives
  // 404. Once decided it answers 409 not_pending.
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
