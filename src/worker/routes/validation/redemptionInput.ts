// Shared request handling for buying a reward. Permanent.
//
// Why this file exists: a kid buys from /api/me and a parent buys for a kid from "View as kid"
// under /api/admin (ADR 0013 pattern, ADR 0019). Both take the same body and give the same
// answers, so the checks and the answer mapping live here once instead of being copied. The same
// goes for the two answers both callers share: the shop screen and the kid's Home history.
import type { Context } from 'hono';
import type { AppContext } from '../../bindings';
import { notifyRewardRequested, runPushInBackground } from '../../services/notify';
import type { PushSender } from '../../services/push';
import { resolveBuyDate, resolveChoreDate } from '../../domain/recurrence';
import { listKidAdjustments } from '../../repositories/adjustments';
import { listKidBonusRequests } from '../../repositories/bonusRequests';
import { listKidHomeItems } from '../../repositories/choreSubmissions';
import { listUndismissedKidGiftedVaults } from '../../repositories/investments';
import {
  getKidShopState,
  listKidRedemptions,
  listPendingRewardDates,
  requestRedemption,
} from '../../repositories/redemptions';
import { isShopOpenForKid, listKidRewards } from '../../repositories/rewards';
import { listKidTransfers } from '../../repositories/transfers';

// The longest note a kid can leave, the same limit as a chore comment.
const MAX_COMMENT = 500;

/**
 * Reads the { clientId, comment? } body of a buy request.
 *
 * clientId is made up by the device once per tap, so a retry or a double tap is applied only
 * once. The bounds stop an empty value and an oversized one.
 *
 * @returns The clean input, or null if the body is not valid.
 */
export function parseBuyBody(raw: unknown): { clientId: string; comment: string | null } | null {
  const input = typeof raw === 'object' && raw !== null ? (raw as Record<string, unknown>) : {};
  const clientId = typeof input.clientId === 'string' ? input.clientId : '';
  if (clientId.length < 8 || clientId.length > 64) return null;
  const rawComment = input.comment;
  if (rawComment !== undefined && rawComment !== null && typeof rawComment !== 'string') {
    return null;
  }
  const comment = typeof rawComment === 'string' ? rawComment.trim() : '';
  if (comment.length > MAX_COMMENT) return null;
  return { clientId, comment: comment === '' ? null : comment };
}

// The clean, checked body of a buy request.
export interface BuyBody {
  clientId: string;
  comment: string | null;
  // The New York day the purchase counts for, today or up to 7 days back (ADR 0022). Undefined
  // means today.
  day?: string;
}

/**
 * Reads the { clientId, comment?, date? } body of a buy request. `date` is the day the kid bought
 * it, for a purchase they forgot to ask for at the time (ADR 0022). It must be today or at most 7
 * days back, the same window as a late chore (ADR 0014).
 *
 * @returns The clean input, or null if the body or the date is not valid.
 */
export function parseRewardBuyBody(raw: unknown, now: Date): BuyBody | null {
  const common = parseBuyBody(raw);
  if (!common) return null;
  const date = (raw as Record<string, unknown>).date;
  if (date === undefined || date === null) return common;
  const day = resolveBuyDate(date, now);
  return day === null ? null : { ...common, day };
}

/**
 * Checks the optional `?date=` of a shop request: the day whose purchases the screen shows, today
 * or up to 30 days back (ADR 0022), the same range as the chores picker.
 *
 * @returns The day to show, or null if the value is not a real date in range.
 */
export function resolveShopDate(raw: string | undefined, now: Date): string | null {
  return resolveChoreDate(raw, now);
}

/**
 * Makes the request and turns the result into an HTTP answer.
 *
 * A reward that is missing or not offered to this kid is 404 (ADR 0003). Every other refusal
 * (closed shop, not enough money, daily limit reached) is a conflict with the current state, so
 * 409 with the reason as the error code.
 *
 * @param requestedBy Set when a parent buys for the kid, so history says who acted.
 */
export async function buyReward(
  c: Context<AppContext>,
  input: { kidId: number; rewardId: number; body: BuyBody },
  push: PushSender,
  requestedBy?: number,
): Promise<Response> {
  const result = await requestRedemption(c.env.DB, {
    kidId: input.kidId,
    rewardId: input.rewardId,
    clientId: input.body.clientId,
    comment: input.body.comment,
    now: new Date(),
    requestedBy,
    day: input.body.day,
  });
  if (result.ok) {
    if (!result.replay) {
      runPushInBackground(
        c,
        notifyRewardRequested(c.env.DB, push, {
          redemptionId: result.redemptionId,
          excludeParentId: requestedBy,
        }),
      );
    }
    return c.json({ id: result.redemptionId, replay: result.replay }, result.replay ? 200 : 201);
  }
  return result.reason === 'not_found'
    ? c.json({ error: 'not_found' }, 404)
    : c.json({ error: result.reason }, 409);
}

/**
 * The body of the kid's shop answer, shared by GET /api/me/rewards and the parent's "View as kid"
 * preview so both show the same thing: the rewards on offer, whether this kid's shop is open
 * (ADR 0011), what the kid can spend now and which purchases of the chosen day are waiting for a
 * parent or already approved (ADR 0022).
 *
 * @param day The day to show, already checked by resolveShopDate.
 */
export async function kidShopPayload(db: D1Database, kidId: number, day: string) {
  const [rewards, shopEnabled, state, pendingDates] = await Promise.all([
    listKidRewards(db, kidId),
    isShopOpenForKid(db, kidId),
    getKidShopState(db, kidId, day),
    listPendingRewardDates(db, kidId),
  ]);
  return { rewards, shopEnabled, ...state, pendingDates };
}

/**
 * The body of the kid's Home answer, shared by GET /api/me/home and the parent's "View as kid"
 * preview. `items` are the chores (ADR 0016, 0018), `purchases` are the reward requests
 * (ADR 0019), `adjustments` are money a parent added or took away (ADR 0020), `transfers` are
 * money sent to or received from the other kid (ADR 0021) and `bonusRequests` are ad-hoc bonuses
 * the kid asked a parent for; the screen merges them into one newest-first list using each row's
 * `at` time.
 */
export async function kidHomePayload(db: D1Database, kidId: number) {
  const now = new Date();
  const [items, purchases, adjustments, transfers, bonusRequests, giftedVaults] = await Promise.all(
    [
      listKidHomeItems(db, kidId, now),
      listKidRedemptions(db, kidId, now),
      listKidAdjustments(db, kidId, now),
      listKidTransfers(db, kidId, now),
      listKidBonusRequests(db, kidId, now),
      listUndismissedKidGiftedVaults(db, kidId),
    ],
  );
  return { items, purchases, adjustments, transfers, bonusRequests, giftedVaults };
}
