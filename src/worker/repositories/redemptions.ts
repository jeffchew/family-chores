// Repository for the reward_redemptions table (migrations/0011_redemptions.sql). Permanent.
//
// Why this file exists: Phase 5 lets a kid buy a reward. A purchase is a request that RESERVES the
// price, then a parent approves it (the reservation becomes a ledger debit) or refuses it, and the
// kid can cancel while it waits (ADR 0019, ADR 0005, spec 5.7). Everything that moves that money
// lives here so the rules sit in one place and are tested together.
//
// Why a repository: ADR 0003 requires all SQL to live in src/worker/repositories, so routes
// never touch the database directly. An ESLint rule enforces this.
//
// Money rules this file protects (docs/architecture.md section 3):
// - I1: users.balance_cents always equals the sum of the kid's ledger rows. Approval recomputes
//   it from the ledger in the same batch instead of adding to it.
// - I2: users.reserved_cents always equals what the kid's waiting requests hold: pending
//   purchases plus pending outgoing transfers (ADR 0021). Every change of status recomputes it in
//   the same batch, with the one shared expression in reserved.ts.
// - I3: a request needs balance - reserved >= price, checked inside the INSERT so two quick taps
//   cannot both pass.
import { localDate } from '../domain/recurrence';
import { recomputeReservedSql } from './reserved';

// Why a request did not go through, so the route can answer with the right status and message.
export type RequestFailure =
  // The reward does not exist, is archived, or is not offered to this kid. A sibling's reward
  // looks the same as a made-up one (ADR 0003).
  | 'not_found'
  // A parent has closed this kid's shop (ADR 0011).
  | 'shop_closed'
  // Available money (balance minus reserved) is below the price (I3).
  | 'insufficient'
  // The kid already bought this reward as many times as its daily limit allows today.
  | 'limit_reached'
  // This is a one-time reward and the kid already has a pending or approved redemption for it.
  | 'already_purchased'
  // This clientId was already used for a different kid or reward.
  | 'client_id_conflict';

// The outcome of requestRedemption.
export type RequestResult =
  // `replay` is true when this clientId was already applied, so nothing new was written.
  { ok: true; redemptionId: number; replay: boolean } | { ok: false; reason: RequestFailure };

/**
 * Records a request to buy one reward and reserves its price.
 *
 * Why one INSERT ... SELECT: the rules and the insert must be one atomic statement, so two quick
 * taps, or the same tap on two devices, cannot both pass the checks and spend the same money
 * twice (invariant I3, acceptance criterion AC3). It inserts nothing unless all of this holds:
 * - the reward is active and offered to this kid (kid_id is in the lookup, ADR 0003),
 * - the kid is an active kid whose shop is open (ADR 0011),
 * - available money (balance - reserved) covers the price (I3),
 * - pending plus approved requests of this reward on this New York day are below its daily limit
 *   (a refused or cancelled request frees its slot, like a refused chore frees its try).
 * The price is copied into cost_cents_snapshot, so a later price change cannot touch it (spec 5.7).
 * A second statement in the same batch recomputes reserved_cents from the pending rows (I2). It is
 * a recomputation, not an addition, so it is correct even when the INSERT did nothing.
 *
 * Why clientId: the device makes it up once per tap, so a retry or double tap hits the UNIQUE
 * client_id and is a no-op. A retry gets the original request back with replay true, a success.
 *
 * @param requestedBy Set only when a parent buys for the kid from "View as kid" (ADR 0013
 *   pattern): the parent's user id, so history says who acted. Leave it out for a kid's own tap.
 * @param comment An optional note, already trimmed and length-checked by the route.
 * @param day The New York day the purchase counts for (ADR 0022). Leave it out for today. The route
 *   has already checked it is today or at most 7 days back. The daily limit is counted per day, so
 *   a purchase for yesterday uses yesterday's slot. The money rules do not change: the price is
 *   still reserved now and debited when a parent approves.
 */
export async function requestRedemption(
  db: D1Database,
  input: {
    kidId: number;
    rewardId: number;
    clientId: string;
    comment: string | null;
    now: Date;
    requestedBy?: number;
    day?: string;
  },
): Promise<RequestResult> {
  const { kidId, rewardId, clientId, comment, now, requestedBy } = input;
  const at = Math.floor(now.getTime() / 1000);
  const today = input.day ?? localDate(now);

  const [insert] = await db.batch([
    db
      .prepare(
        `INSERT INTO reward_redemptions
           (reward_id, kid_id, cost_cents_snapshot, requested_at, requested_on, client_id,
            requested_by, kid_comment)
         SELECT r.id, u.id, r.price_cents, ?, ?, ?, ?, ?
         FROM rewards r
         JOIN reward_kids rk ON rk.reward_id = r.id AND rk.kid_id = ?
         JOIN users u ON u.id = rk.kid_id AND u.role = 'kid' AND u.active = 1
         WHERE r.id = ? AND r.archived = 0 AND u.shop_open = 1
           AND u.balance_cents - u.reserved_cents >= r.price_cents
           AND (
             (r.one_time = 0 AND (SELECT COUNT(*) FROM reward_redemptions x
                  WHERE x.kid_id = u.id AND x.reward_id = r.id AND x.requested_on = ?
                    AND x.status IN ('pending', 'approved')) < r.daily_limit)
             OR
             (r.one_time = 1 AND NOT EXISTS (
                  SELECT 1 FROM reward_redemptions x
                  WHERE x.kid_id = u.id AND x.reward_id = r.id
                    AND x.status IN ('pending', 'approved')))
           )
         ON CONFLICT (client_id) DO NOTHING`,
      )
      .bind(at, today, clientId, requestedBy ?? null, comment, kidId, rewardId, today),
    db.prepare(recomputeReservedSql('id = ?')).bind(kidId),
  ]);

  if (insert && insert.meta.changes > 0) {
    return { ok: true, redemptionId: insert.meta.last_row_id, replay: false };
  }

  // Nothing was inserted. Either this is a retry, the clientId collides with a different kid or
  // reward, or a rule said no. Find out which, so the answer is accurate.
  const earlier = await db
    .prepare('SELECT id, kid_id, reward_id FROM reward_redemptions WHERE client_id = ?')
    .bind(clientId)
    .first<{ id: number; kid_id: number; reward_id: number }>();
  if (earlier) {
    if (earlier.kid_id === kidId && earlier.reward_id === rewardId) {
      return { ok: true, redemptionId: earlier.id, replay: true };
    }
    return { ok: false, reason: 'client_id_conflict' };
  }
  return { ok: false, reason: await whyNotRequested(db, kidId, rewardId, today) };
}

// Works out which rule refused a request, in the order a person would want to hear it. Only
// called after the INSERT changed nothing, so the answer matches what the INSERT saw.
async function whyNotRequested(
  db: D1Database,
  kidId: number,
  rewardId: number,
  today: string,
): Promise<RequestFailure> {
  const row = await db
    .prepare(
      `SELECT r.price_cents, r.daily_limit, r.one_time, u.shop_open, u.balance_cents, u.reserved_cents,
              (SELECT COUNT(*) FROM reward_redemptions x
               WHERE x.kid_id = u.id AND x.reward_id = r.id AND x.requested_on = ?
                 AND x.status IN ('pending', 'approved')) AS used,
              EXISTS (SELECT 1 FROM reward_redemptions x
                      WHERE x.kid_id = u.id AND x.reward_id = r.id
                        AND x.status IN ('pending', 'approved')) AS one_time_used
       FROM rewards r
       JOIN reward_kids rk ON rk.reward_id = r.id AND rk.kid_id = ?
       JOIN users u ON u.id = rk.kid_id AND u.role = 'kid' AND u.active = 1
       WHERE r.id = ? AND r.archived = 0`,
    )
    .bind(today, kidId, rewardId)
    .first<{
      price_cents: number;
      daily_limit: number;
      one_time: number;
      shop_open: number;
      balance_cents: number;
      reserved_cents: number;
      used: number;
      one_time_used: number;
    }>();
  if (!row) return 'not_found';
  if (row.shop_open !== 1) return 'shop_closed';
  if (row.one_time === 1 && row.one_time_used === 1) return 'already_purchased';
  if (row.one_time === 0 && row.used >= row.daily_limit) return 'limit_reached';
  return 'insufficient';
}

// Why a decision or cancel did not go through, so the route can answer with the right status.
export type DecisionFailure =
  // No such request, or (for a cancel) it is not this kid's.
  | 'not_found'
  // Already decided or cancelled, so a retry or a second parent cannot flip it.
  | 'not_pending'
  // Approve only: the kid's balance no longer covers the price, for example after a parent took
  // money away. The request stays pending so the parent can refuse it or fix the balance.
  | 'insufficient';

// The outcome of approveRedemption.
export type ApproveRedemptionResult =
  { ok: true; kidId: number; costCents: number } | { ok: false; reason: DecisionFailure };

// The outcome of rejectRedemption and cancelRedemption.
export type DecisionResult = { ok: true } | { ok: false; reason: DecisionFailure };

// Recomputes one request's kid's reserved total from the waiting rows (I2). Shared by every
// status change, so the cache can never drift. Looks the kid up from the request id.
const RECOMPUTE_RESERVED_BY_REDEMPTION = recomputeReservedSql(
  'id = (SELECT kid_id FROM reward_redemptions WHERE id = ?)',
);

// Finds out why a change touched no row. Only called after the change did nothing, so the answer
// is accurate. `kidId` limits the lookup to one kid's rows (used by cancel, ADR 0003).
async function whyNotDecided(
  db: D1Database,
  id: number,
  kidId: number | null,
): Promise<DecisionFailure> {
  const row = await db
    .prepare(`SELECT status FROM reward_redemptions WHERE id = ? AND (? IS NULL OR kid_id = ?)`)
    .bind(id, kidId, kidId)
    .first<{ status: string }>();
  if (!row) return 'not_found';
  if (row.status !== 'pending') return 'not_pending';
  return 'insufficient';
}

/**
 * Approves one pending request: the reservation becomes a real ledger debit (ADR 0005).
 *
 * Why one batch, in this order:
 * 1. Mark it approved, only if it is still pending AND the kid's balance still covers the price.
 *    The balance check is the "Approve is blocked when the money is gone" decision (ADR 0019): a
 *    purchase can never push a kid below zero, only a parent adjustment can. A request decided
 *    twice, even at the same time, changes at most one row, so it can never pay twice.
 * 2. Write the negative ledger row (type redemption). The UNIQUE (type, ref_type, ref_id) key is
 *    a second guard against a double debit (I4).
 * 3. Recompute the cached balance from the ledger (I1) and the reserved total (I2).
 * The price taken is the snapshot from request time, never the reward's current price (spec 5.7).
 *
 * @param reviewerId The approving parent. It is recorded on the request and the ledger row.
 * @param comment An optional note for the kid, already trimmed and length-checked by the route.
 */
export async function approveRedemption(
  db: D1Database,
  input: { redemptionId: number; reviewerId: number; comment: string | null; now: Date },
): Promise<ApproveRedemptionResult> {
  const { redemptionId, reviewerId, comment } = input;
  const at = Math.floor(input.now.getTime() / 1000);

  const results = await db.batch([
    db
      .prepare(
        `UPDATE reward_redemptions
         SET status = 'approved', reviewed_by = ?, reviewed_at = ?, review_comment = ?
         WHERE id = ? AND status = 'pending'
           AND (SELECT balance_cents FROM users WHERE id = reward_redemptions.kid_id)
               >= cost_cents_snapshot`,
      )
      .bind(reviewerId, at, comment, redemptionId),
    db
      .prepare(
        `INSERT INTO point_ledger (kid_id, delta_cents, type, ref_type, ref_id, actor_id, created_at)
         SELECT kid_id, -cost_cents_snapshot, 'redemption', 'reward_redemption', id, ?, ?
         FROM reward_redemptions
         WHERE id = ? AND status = 'approved'
         ON CONFLICT (type, ref_type, ref_id) DO NOTHING`,
      )
      .bind(reviewerId, at, redemptionId),
    db
      .prepare(
        `UPDATE users
         SET balance_cents = (SELECT COALESCE(SUM(delta_cents), 0) FROM point_ledger
                              WHERE kid_id = users.id)
         WHERE id = (SELECT kid_id FROM reward_redemptions WHERE id = ?)`,
      )
      .bind(redemptionId),
    db.prepare(RECOMPUTE_RESERVED_BY_REDEMPTION).bind(redemptionId),
    db
      .prepare('SELECT kid_id, cost_cents_snapshot FROM reward_redemptions WHERE id = ?')
      .bind(redemptionId),
  ]);

  const mark = results[0];
  if (!mark || mark.meta.changes === 0) {
    return { ok: false, reason: await whyNotDecided(db, redemptionId, null) };
  }
  const row = (results[4]?.results?.[0] ?? null) as {
    kid_id: number;
    cost_cents_snapshot: number;
  } | null;
  return { ok: true, kidId: row?.kid_id ?? 0, costCents: row?.cost_cents_snapshot ?? 0 };
}

/**
 * Refuses one pending request. Nothing is debited: the reservation is only released (ADR 0005),
 * so the kid's money is available again. The row stays as history. Like an approval it only
 * works on a pending row, so a decided request cannot be flipped by a retry.
 */
export async function rejectRedemption(
  db: D1Database,
  input: { redemptionId: number; reviewerId: number; comment: string | null; now: Date },
): Promise<DecisionResult> {
  const [mark] = await db.batch([
    db
      .prepare(
        `UPDATE reward_redemptions
         SET status = 'rejected', reviewed_by = ?, reviewed_at = ?, review_comment = ?
         WHERE id = ? AND status = 'pending'`,
      )
      .bind(
        input.reviewerId,
        Math.floor(input.now.getTime() / 1000),
        input.comment,
        input.redemptionId,
      ),
    db.prepare(RECOMPUTE_RESERVED_BY_REDEMPTION).bind(input.redemptionId),
  ]);
  if (!mark || mark.meta.changes === 0) {
    return { ok: false, reason: await whyNotDecided(db, input.redemptionId, null) };
  }
  return { ok: true };
}

/**
 * Takes back a pending request, for a kid who changed their mind. Only releases the reservation.
 *
 * Why the guard `status = 'pending'`: once a parent has decided, the kid cannot cancel it. Two
 * taps, or a cancel racing an approval, change at most one row. kid_id is in the lookup, so a
 * kid can only cancel their own request and a sibling's id looks like a made-up one (ADR 0003).
 *
 * @param kidId Whose request it must be. For a parent previewing a kid this is the kid's id.
 */
export async function cancelRedemption(
  db: D1Database,
  input: { redemptionId: number; kidId: number; now: Date },
): Promise<DecisionResult> {
  const [mark] = await db.batch([
    db
      .prepare(
        `UPDATE reward_redemptions
         SET status = 'cancelled', cancelled_at = ?
         WHERE id = ? AND kid_id = ? AND status = 'pending'`,
      )
      .bind(Math.floor(input.now.getTime() / 1000), input.redemptionId, input.kidId),
    db.prepare(RECOMPUTE_RESERVED_BY_REDEMPTION).bind(input.redemptionId),
  ]);
  if (!mark || mark.meta.changes === 0) {
    return { ok: false, reason: await whyNotDecided(db, input.redemptionId, input.kidId) };
  }
  return { ok: true };
}

// One request waiting for a parent, with what the parent needs to decide.
export interface PendingRedemption {
  id: number;
  rewardId: number;
  kidId: number;
  kidName: string;
  rewardTitle: string;
  // Key of a Carbon icon (ADR 0009), or null for none.
  icon: string | null;
  // Version of the reward's photo, or null when using an icon (ADR 0044).
  imageVersion: number | null;
  // What approving will take. Frozen at request time.
  costCents: number;
  kidComment: string | null;
  // Server receive time, UTC epoch seconds.
  requestedAt: number;
  // Name of the parent who bought it for the kid (ADR 0013 pattern), or null when the kid asked.
  requestedByName: string | null;
}

// Raw column names as stored in the database (snake_case).
interface PendingRedemptionRow {
  id: number;
  reward_id: number;
  kid_id: number;
  kid_name: string;
  title: string;
  icon: string | null;
  image_version: number | null;
  cost_cents_snapshot: number;
  kid_comment: string | null;
  requested_at: number;
  by_name: string | null;
}

// A household has a handful of pending requests. The cap only stops a runaway response.
const PENDING_LIST_LIMIT = 200;

/**
 * Lists the requests waiting for a parent, oldest first, so nothing sits at the bottom. It uses
 * the (status, requested_at) index made for exactly this queue (migration 0011). It is
 * parent-only: the route behind it requires the parent role (ADR 0003).
 *
 * @param kidId Limit to one kid (parent Home shows one kid at a time), or omit for every kid.
 */
export async function listPendingRedemptions(
  db: D1Database,
  kidId?: number,
): Promise<PendingRedemption[]> {
  const { results } = await db
    .prepare(
      `SELECT x.id, x.reward_id, x.kid_id, k.display_name AS kid_name, r.title, r.icon,
              ri.updated_at AS image_version, x.cost_cents_snapshot,
              x.kid_comment, x.requested_at, p.display_name AS by_name
       FROM reward_redemptions x
       JOIN rewards r ON r.id = x.reward_id
       LEFT JOIN reward_images ri ON ri.reward_id = r.id
       JOIN users k ON k.id = x.kid_id
       LEFT JOIN users p ON p.id = x.requested_by
       WHERE x.status = 'pending' AND (? IS NULL OR x.kid_id = ?)
       ORDER BY x.requested_at, x.id LIMIT ${PENDING_LIST_LIMIT}`,
    )
    .bind(kidId ?? null, kidId ?? null)
    .all<PendingRedemptionRow>();
  return results.map((row) => ({
    id: row.id,
    rewardId: row.reward_id,
    kidId: row.kid_id,
    kidName: row.kid_name,
    rewardTitle: row.title,
    icon: row.icon,
    imageVersion: row.image_version,
    costCents: row.cost_cents_snapshot,
    kidComment: row.kid_comment,
    requestedAt: row.requested_at,
    requestedByName: row.by_name,
  }));
}

// One purchase on a kid's Home history: waiting for a parent, or decided in the last 30 days.
export interface KidRedemptionItem {
  id: number;
  rewardId: number;
  status: 'pending' | 'approved' | 'rejected';
  rewardTitle: string;
  // Key of a Carbon icon (ADR 0009), or null for none.
  icon: string | null;
  // Version of the reward's photo, or null when using an icon (ADR 0044).
  imageVersion: number | null;
  costCents: number;
  // The parent's note on a decision, or null (always null while pending).
  reviewComment: string | null;
  // What the kid wrote when asking, or null.
  kidComment: string | null;
  // Display name of the parent who decided it, or null while pending.
  reviewerName: string | null;
  // Server time of the request, or of the decision once decided. UTC epoch seconds, for ordering
  // next to chores on Home.
  at: number;
}

// Raw column names as stored in the database (snake_case).
interface KidRedemptionRow {
  id: number;
  reward_id: number;
  status: 'pending' | 'approved' | 'rejected';
  title: string;
  icon: string | null;
  image_version: number | null;
  cost_cents_snapshot: number;
  review_comment: string | null;
  kid_comment: string | null;
  reviewer_name: string | null;
  at: number;
}

// How far back the kid's history reaches, the same 30 days as chores (ADR 0018).
const HISTORY_SECONDS = 30 * 24 * 60 * 60;

// The most items listed. Far above a real household's purchases; it only stops a runaway response.
const KID_LIST_LIMIT = 200;

/**
 * Lists a kid's purchases for Home: everything still waiting for a parent, plus approvals and
 * refusals from the last 30 days. A request the kid cancelled is left out, because it was their
 * own take-back and not a decision (like a withdrawn chore, ADR 0014). Always filtered by kid_id
 * (ADR 0003), so it can only ever return this kid's rows. Order: waiting first, then decided,
 * newest first.
 */
export async function listKidRedemptions(
  db: D1Database,
  kidId: number,
  now: Date,
): Promise<KidRedemptionItem[]> {
  const since = Math.floor(now.getTime() / 1000) - HISTORY_SECONDS;
  const { results } = await db
    .prepare(
      `SELECT * FROM (
         SELECT x.id, x.reward_id, x.status, r.title, r.icon, ri.updated_at AS image_version,
                x.cost_cents_snapshot, x.review_comment,
                x.kid_comment, rv.display_name AS reviewer_name, x.requested_at AS at
         FROM reward_redemptions x
         JOIN rewards r ON r.id = x.reward_id
         LEFT JOIN reward_images ri ON ri.reward_id = r.id
         LEFT JOIN users rv ON rv.id = x.reviewed_by
         WHERE x.kid_id = ? AND x.status = 'pending'
         UNION ALL
         SELECT x.id, x.reward_id, x.status, r.title, r.icon, ri.updated_at AS image_version,
                x.cost_cents_snapshot, x.review_comment,
                x.kid_comment, rv.display_name AS reviewer_name, x.reviewed_at AS at
         FROM reward_redemptions x
         JOIN rewards r ON r.id = x.reward_id
         LEFT JOIN reward_images ri ON ri.reward_id = r.id
         LEFT JOIN users rv ON rv.id = x.reviewed_by
         WHERE x.kid_id = ? AND x.reviewed_at >= ? AND x.status IN ('approved', 'rejected')
       )
       ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, at DESC, id DESC
       LIMIT ${KID_LIST_LIMIT}`,
    )
    .bind(kidId, kidId, since)
    .all<KidRedemptionRow>();
  return results.map((row) => ({
    id: row.id,
    rewardId: row.reward_id,
    status: row.status,
    rewardTitle: row.title,
    icon: row.icon,
    imageVersion: row.image_version,
    costCents: row.cost_cents_snapshot,
    reviewComment: row.review_comment,
    kidComment: row.kid_comment,
    reviewerName: row.reviewer_name,
    at: row.at,
  }));
}

// What the Rewards screen needs besides the reward list: how much the kid can spend right now and
// what they bought, or are waiting to buy, on the day being looked at.
export interface KidShopState {
  // Balance minus the money reserved by waiting requests (I3). What a new purchase may use.
  availableCents: number;
  // Money held by waiting requests of every day (reward requests and transfers), so the screen can
  // explain why available money is below the balance.
  reservedCents: number;
  // Each waiting request FOR THE DAY SHOWN, so its reward card can show "Awaiting approval" and a
  // Cancel button.
  // `kidComment` is what the kid wrote when asking, or null.
  pending: { id: number; rewardId: number; kidComment: string | null }[];
  // Per reward, how many approved purchases count for the day shown, so a card can say "Bought" and
  // stop offering Buy once the daily limit is used up. Rewards with none are left out. `notes`
  // has one entry per purchase, oldest first, with the kid's note and the parent's note on it.
  bought: {
    rewardId: number;
    count: number;
    notes: { kidComment: string | null; reviewComment: string | null }[];
  }[];
}

/**
 * Reads a kid's spendable money and the purchases of one day for the Rewards screen, plus any
 * pending or approved redemption of an active one-time reward across all days so one-time items
 * stay in Pending or Received regardless of the selected date (ADR 0044). Always filtered by
 * kid_id (ADR 0003), so it can only ever return this kid's rows. Oldest request first, so with
 * several waiting for one reward Cancel takes back the oldest.
 *
 * @param day The New York day to show (ADR 0022). A repeatable purchase counts for its requested_on day.
 */
export async function getKidShopState(
  db: D1Database,
  kidId: number,
  day: string,
): Promise<KidShopState> {
  const [money, waiting, done, oneTimeWaiting, oneTimeDone] = await db.batch([
    db
      .prepare(
        `SELECT balance_cents - reserved_cents AS available, reserved_cents AS reserved
         FROM users WHERE id = ?`,
      )
      .bind(kidId),
    db
      .prepare(
        `SELECT id, reward_id, kid_comment FROM reward_redemptions
         WHERE kid_id = ? AND status = 'pending' AND requested_on = ?
         ORDER BY requested_at, id`,
      )
      .bind(kidId, day),
    db
      .prepare(
        `SELECT id, reward_id, kid_comment, review_comment FROM reward_redemptions
         WHERE kid_id = ? AND status = 'approved' AND requested_on = ?
         ORDER BY requested_at, id`,
      )
      .bind(kidId, day),
    db
      .prepare(
        `SELECT rr.id, rr.reward_id, rr.kid_comment
         FROM reward_kids rk
         JOIN rewards r ON r.id = rk.reward_id AND r.archived = 0 AND r.one_time = 1
         JOIN reward_redemptions rr
           ON rr.kid_id = rk.kid_id AND rr.reward_id = r.id AND rr.status = 'pending'
         WHERE rk.kid_id = ?
         ORDER BY rr.requested_at, rr.id`,
      )
      .bind(kidId),
    db
      .prepare(
        `SELECT rr.id, rr.reward_id, rr.kid_comment, rr.review_comment
         FROM reward_kids rk
         JOIN rewards r ON r.id = rk.reward_id AND r.archived = 0 AND r.one_time = 1
         JOIN reward_redemptions rr
           ON rr.kid_id = rk.kid_id AND rr.reward_id = r.id AND rr.status = 'approved'
         WHERE rk.kid_id = ?
         ORDER BY rr.requested_at, rr.id`,
      )
      .bind(kidId),
  ]);
  const moneyRow = money?.results[0] as { available: number; reserved: number } | undefined;
  const dayWaiting = (waiting?.results ?? []) as {
    id: number;
    reward_id: number;
    kid_comment: string | null;
  }[];
  const extraWaiting = (oneTimeWaiting?.results ?? []) as {
    id: number;
    reward_id: number;
    kid_comment: string | null;
  }[];
  const seenWaiting = new Set<number>();
  const pending: KidShopState['pending'] = [];
  for (const r of [...dayWaiting, ...extraWaiting]) {
    if (seenWaiting.has(r.id)) continue;
    seenWaiting.add(r.id);
    pending.push({ id: r.id, rewardId: r.reward_id, kidComment: r.kid_comment });
  }

  const dayApproved = (done?.results ?? []) as {
    id: number;
    reward_id: number;
    kid_comment: string | null;
    review_comment: string | null;
  }[];
  const extraApproved = (oneTimeDone?.results ?? []) as {
    id: number;
    reward_id: number;
    kid_comment: string | null;
    review_comment: string | null;
  }[];
  // One entry per reward, in the order its first purchase was made; dedupe by redemption id.
  const seenApproved = new Set<number>();
  const bought = new Map<number, KidShopState['bought'][number]>();
  for (const r of [...dayApproved, ...extraApproved]) {
    if (seenApproved.has(r.id)) continue;
    seenApproved.add(r.id);
    const entry = bought.get(r.reward_id) ?? { rewardId: r.reward_id, count: 0, notes: [] };
    entry.count += 1;
    entry.notes.push({ kidComment: r.kid_comment, reviewComment: r.review_comment });
    bought.set(r.reward_id, entry);
  }
  return {
    availableCents: moneyRow?.available ?? 0,
    reservedCents: moneyRow?.reserved ?? 0,
    pending,
    bought: [...bought.values()],
  };
}

/**
 * Finds all distinct YYYY-MM-DD dates that have at least one pending reward redemption
 * waiting for a parent's approval.
 */
export async function listPendingRewardDates(db: D1Database, kidId: number): Promise<string[]> {
  const { results } = await db
    .prepare(
      `SELECT DISTINCT requested_on
       FROM reward_redemptions
       WHERE kid_id = ? AND status = 'pending'
       ORDER BY requested_on`,
    )
    .bind(kidId)
    .all<{ requested_on: string }>();
  return (results ?? []).map((r) => r.requested_on);
}
