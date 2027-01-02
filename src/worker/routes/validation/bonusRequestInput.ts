// Shared request handling for kid bonus requests. Permanent.
//
// Why this file exists: a kid requests a bonus from /api/me and a parent requests one for a kid
// from "View as kid" under /api/admin (ADR 0022). Both take the same body and give the same
// answers, so the checks and the answer mapping live here once instead of being copied.
import type { Context } from 'hono';
import type { AppContext } from '../../bindings';
import { parseBonusRequestCategory, type BonusRequestCategory } from '../../domain/categories';
import { notifyBonusRequested, runPushInBackground } from '../../services/notify';
import type { PushSender } from '../../services/push';
import { requestBonus } from '../../repositories/bonusRequests';
import { asObject, isIntBetween, MAX_VALUE_CENTS } from '../adminChores';

// The longest note a kid can write, the same limit as chore, reward and transfer comments.
const MAX_COMMENT = 500;

// The clean, checked body of a bonus request.
export interface BonusRequestBody {
  clientId: string;
  amountCents: number;
  comment: string;
  category: BonusRequestCategory | null;
}

/**
 * Reads the { clientId, amountCents, comment, category? } body of a bonus request.
 *
 * The amount is whole cents from 1 up to the same $1,000 ceiling as a parent adjustment. The
 * comment is required (trimmed, 1 to 500 characters) so a parent always knows what the bonus is
 * for when approving. Category is validated against fixed presets (ADR 0031); omitted/null stays
 * allowed for rolling deploys while the UI requires picking one.
 *
 * @returns The clean input, or null if the body is not valid.
 */
export function parseBonusRequestBody(raw: unknown): BonusRequestBody | null {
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

/**
 * Records a bonus request and turns the result into an HTTP answer.
 *
 * A replay with the same clientId answers 200 with replay true and sends no push notification; a
 * first write answers 201 and notifies active parents (excluding `requestedBy` when a parent acted
 * from "View as kid").
 *
 * @param requestedBy Set when a parent requests for the kid from "View as kid" (ADR 0022), so
 *   history says who acted.
 */
export async function submitBonusRequest(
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
