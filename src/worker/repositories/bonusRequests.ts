// Repository for the bonus_requests table (migrations/0019_bonus_requests.sql). Permanent.
//
// Why this file exists: a kid can ask a parent for an ad-hoc bonus amount (for example cashing in
// physical coins they found). The request starts pending and reserves no money, then a parent
// approves it (writing a positive ledger row and recomputing the balance in one batch) or refuses
// it, and the kid can cancel while it waits. Everything that touches bonus_requests lives here so
// the rules sit in one place and are tested together.
//
// Why a repository: ADR 0003 requires all SQL to live in src/worker/repositories, so routes
// never touch the database directly. An ESLint rule enforces this.
//
// Money rules this file protects (docs/architecture.md section 3):
// - I1: users.balance_cents always equals the sum of the kid's ledger rows. Approval recomputes
//   the balance from the ledger in the same batch instead of adding to it.
// - I4: each approved bonus request has exactly one ledger row, guarded by the UNIQUE
//   (type, ref_type, ref_id) key, so a retry or second parent can never pay twice.

import { toBonusRequestCategory, type BonusRequestCategory } from '../domain/categories';
import { SAVINGS_POINT_REF_DEPOSIT, SAVINGS_REF_AUTO_SAVE } from '../domain/savings';

// Why a bonus request did not go through, so the route can answer with the right status.
export type BonusRequestFailure = 'not_found' | 'client_id_conflict';

// The outcome of requestBonus.
export type BonusRequestResult =
  // `replay` is true when this clientId was already applied, so nothing new was written.
  | { ok: true; bonusRequestId: number; replay: boolean }
  | { ok: false; reason: BonusRequestFailure };

// Why a decision or cancel did not go through, so the route can answer with the right status.
export type BonusDecisionFailure =
  // No such bonus request, or (for a cancel) it is not this kid's.
  | 'not_found'
  // Already decided or cancelled, so a retry or a second parent cannot flip it.
  | 'not_pending';

// The outcome of rejectBonusRequest and cancelBonusRequest.
export type BonusDecisionResult = { ok: true } | { ok: false; reason: BonusDecisionFailure };

// The outcome of approveBonusRequest.
export type ApproveBonusResult =
  | { ok: true; kidId: number; amountCents: number; autoSavedCents: number }
  | { ok: false; reason: BonusDecisionFailure };

// The words the ledger shows for an approved bonus request. The ledger requires a non-empty reason
// for the 'adjustment' type, and the kid's comment goes in the note (same pattern as ADR 0021).
const LEDGER_REASON = 'Bonus request';

/**
 * Records a pending bonus request for an active kid.
 *
 * Why one INSERT ... SELECT: the active-kid check and insert happen in one statement, and
 * ON CONFLICT (client_id) DO NOTHING makes a retry or double tap a no-op. A retry with the same
 * clientId for the same kid and amount returns the original request with replay true.
 *
 * @param comment Required explanation of what the bonus is for, already trimmed and length-checked
 *   by the route.
 * @param requestedBy Set only when a parent requests for the kid from "View as kid" (ADR 0022):
 *   the parent's user id, so history says who acted. Leave it out for a kid's own tap.
 */
export async function requestBonus(
  db: D1Database,
  input: {
    kidId: number;
    amountCents: number;
    comment: string;
    category?: BonusRequestCategory | null;
    clientId: string;
    now: Date;
    requestedBy?: number;
  },
): Promise<BonusRequestResult> {
  const { kidId, amountCents, comment, category = null, clientId, requestedBy } = input;
  const at = Math.floor(input.now.getTime() / 1000);

  const insert = await db
    .prepare(
      `INSERT INTO bonus_requests
         (kid_id, amount_cents, comment, category, client_id, requested_at, requested_by)
       SELECT u.id, ?, ?, ?, ?, ?, ?
       FROM users u
       WHERE u.id = ? AND u.role = 'kid' AND u.active = 1
       ON CONFLICT (client_id) DO NOTHING`,
    )
    .bind(amountCents, comment, category, clientId, at, requestedBy ?? null, kidId)
    .run();

  if (insert.meta.changes > 0) {
    return { ok: true, bonusRequestId: insert.meta.last_row_id, replay: false };
  }

  // Nothing was inserted. Either this is a retry, the clientId collides with a different kid or
  // amount, or the kid is missing/inactive.
  const earlier = await db
    .prepare('SELECT id, kid_id, amount_cents FROM bonus_requests WHERE client_id = ?')
    .bind(clientId)
    .first<{ id: number; kid_id: number; amount_cents: number }>();
  if (earlier) {
    if (earlier.kid_id === kidId && earlier.amount_cents === amountCents) {
      return { ok: true, bonusRequestId: earlier.id, replay: true };
    }
    return { ok: false, reason: 'client_id_conflict' };
  }

  return { ok: false, reason: 'not_found' };
}

// Finds out why an update touched no row. Only called after the change did nothing, so the answer
// is accurate. `kidId` limits the lookup to that kid's rows (used by cancel, ADR 0003).
async function whyNotDecided(
  db: D1Database,
  id: number,
  kidId: number | null,
): Promise<BonusDecisionFailure> {
  const row = await db
    .prepare(
      `SELECT status FROM bonus_requests
       WHERE id = ? AND (? IS NULL OR kid_id = ?)`,
    )
    .bind(id, kidId, kidId)
    .first<{ status: string }>();
  return row ? 'not_pending' : 'not_found';
}

/**
 * Approves one pending bonus request and credits the kid, in ONE batch (invariant I4, ADR 0005).
 *
 * Why one batch, in this order:
 * 1. Mark it approved, only if it is still pending. A request decided twice, even at the same
 *    time, changes at most one row, so it can never pay twice.
 * 2. Write the positive ledger row (type 'adjustment', ref_type 'bonus_request', ref_id = id).
 *    The UNIQUE (type, ref_type, ref_id) key is a second guard against a double payment (I4).
 * 3. Recompute the cached balance from the ledger (I1).
 *
 * @param reviewerId The approving parent, recorded on the request and the ledger row.
 * @param comment An optional note for the kid, already trimmed and length-checked by the route.
 */
// Formats an audit trail note when a parent adjusts the approved bonus amount (#27).
function formatAdjustedBonusComment(
  originalCents: number,
  approvedCents: number,
  comment: string | null,
): string | null {
  if (originalCents === approvedCents) return comment;
  const prefix = `Adjusted from $${(originalCents / 100).toFixed(2)} to $${(approvedCents / 100).toFixed(2)}`;
  const full = comment ? `${prefix} · ${comment}` : prefix;
  return full.slice(0, 500);
}

export async function approveBonusRequest(
  db: D1Database,
  input: {
    bonusRequestId: number;
    reviewerId: number;
    comment: string | null;
    now: Date;
    /** Optional parent-adjusted payout in cents (#27). When omitted, pays the requested amount. */
    adjustedCents?: number;
  },
): Promise<ApproveBonusResult> {
  const { bonusRequestId, reviewerId, adjustedCents } = input;
  const at = Math.floor(input.now.getTime() / 1000);
  const autoSaveRefId = `bonus:${bonusRequestId}`;

  let finalComment = input.comment;
  if (adjustedCents !== undefined) {
    const existing = await db
      .prepare('SELECT status, amount_cents FROM bonus_requests WHERE id = ?')
      .bind(bonusRequestId)
      .first<{ status: string; amount_cents: number }>();
    if (!existing) return { ok: false, reason: 'not_found' };
    if (existing.status !== 'pending') return { ok: false, reason: 'not_pending' };
    finalComment = formatAdjustedBonusComment(existing.amount_cents, adjustedCents, input.comment);
  }

  const updateBonusStmt =
    adjustedCents !== undefined
      ? db
          .prepare(
            `UPDATE bonus_requests
             SET status = 'approved', amount_cents = ?, reviewed_by = ?, reviewed_at = ?,
                 review_comment = ?
             WHERE id = ? AND status = 'pending'`,
          )
          .bind(adjustedCents, reviewerId, at, finalComment, bonusRequestId)
      : db
          .prepare(
            `UPDATE bonus_requests
             SET status = 'approved', reviewed_by = ?, reviewed_at = ?, review_comment = ?
             WHERE id = ? AND status = 'pending'`,
          )
          .bind(reviewerId, at, finalComment, bonusRequestId);

  const results = await db.batch([
    updateBonusStmt,
    db
      .prepare(
        `INSERT INTO point_ledger
           (kid_id, delta_cents, type, ref_type, ref_id, reason, note, actor_id, created_at)
         SELECT kid_id, amount_cents, 'adjustment', 'bonus_request', id, ?, comment, ?, ?
         FROM bonus_requests
         WHERE id = ? AND status = 'approved'
         ON CONFLICT (type, ref_type, ref_id) DO NOTHING`,
      )
      .bind(LEDGER_REASON, reviewerId, at, bonusRequestId),
    db
      .prepare(
        `UPDATE users
         SET balance_cents = (SELECT COALESCE(SUM(delta_cents), 0) FROM point_ledger
                              WHERE kid_id = users.id)
         WHERE id = (SELECT kid_id FROM bonus_requests WHERE id = ?)`,
      )
      .bind(bonusRequestId),
    // Atomic Auto-Save sweep (#28) inside the same approval batch.
    db
      .prepare(
        `INSERT INTO savings_ledger
           (kid_id, delta_cents, type, ref_type, ref_id, actor_id, created_at)
         SELECT b.kid_id,
                CASE u.auto_save_mode
                  WHEN 'percent' THEN MIN(
                    MAX(0, u.balance_cents - u.reserved_cents),
                    (b.amount_cents * u.auto_save_value) / 100
                  )
                  WHEN 'keep_spendable' THEN MIN(
                    MAX(0, u.balance_cents - u.reserved_cents),
                    MAX(0, (u.balance_cents - u.reserved_cents) - u.auto_save_value)
                  )
                  ELSE 0
                END,
                'deposit', ?, ?, ?, ?
         FROM bonus_requests b
         JOIN users u ON u.id = b.kid_id AND u.role = 'kid' AND u.active = 1
         WHERE b.id = ? AND b.status = 'approved' AND b.reviewed_at = ? AND b.amount_cents > 0
           AND u.auto_save_mode <> 'off'
           AND (
             CASE u.auto_save_mode
               WHEN 'percent' THEN MIN(
                 MAX(0, u.balance_cents - u.reserved_cents),
                 (b.amount_cents * u.auto_save_value) / 100
               )
               WHEN 'keep_spendable' THEN MIN(
                 MAX(0, u.balance_cents - u.reserved_cents),
                 MAX(0, (u.balance_cents - u.reserved_cents) - u.auto_save_value)
               )
               ELSE 0
             END
           ) > 0
         ON CONFLICT (kid_id, type, ref_type, ref_id) DO NOTHING`,
      )
      .bind(SAVINGS_REF_AUTO_SAVE, autoSaveRefId, reviewerId, at, bonusRequestId, at),
    db
      .prepare(
        `INSERT INTO point_ledger
           (kid_id, delta_cents, type, ref_type, ref_id, reason, note, actor_id, created_at)
         SELECT sl.kid_id, -sl.delta_cents, 'adjustment', ?, sl.id,
                'Auto-saved to Savings', NULL, sl.actor_id, sl.created_at
         FROM savings_ledger sl
         WHERE sl.kid_id = (SELECT kid_id FROM bonus_requests WHERE id = ?)
           AND sl.type = 'deposit' AND sl.ref_type = ? AND sl.ref_id = ?
         ON CONFLICT (type, ref_type, ref_id) DO NOTHING`,
      )
      .bind(SAVINGS_POINT_REF_DEPOSIT, bonusRequestId, SAVINGS_REF_AUTO_SAVE, autoSaveRefId),
    db
      .prepare(
        `UPDATE users
         SET balance_cents = (SELECT COALESCE(SUM(delta_cents), 0) FROM point_ledger
                              WHERE kid_id = users.id),
             savings_cents = (SELECT COALESCE(SUM(delta_cents), 0) FROM savings_ledger
                              WHERE kid_id = users.id)
         WHERE id = (
           SELECT sl.kid_id FROM savings_ledger sl
           WHERE sl.kid_id = (SELECT kid_id FROM bonus_requests WHERE id = ?)
             AND sl.type = 'deposit' AND sl.ref_type = ? AND sl.ref_id = ?
         )`,
      )
      .bind(bonusRequestId, SAVINGS_REF_AUTO_SAVE, autoSaveRefId),
    db
      .prepare(
        `SELECT b.kid_id, b.amount_cents,
                COALESCE((SELECT sl.delta_cents FROM savings_ledger sl
                          WHERE sl.kid_id = b.kid_id AND sl.type = 'deposit'
                            AND sl.ref_type = ? AND sl.ref_id = ?), 0) AS auto_saved_cents
         FROM bonus_requests b WHERE b.id = ?`,
      )
      .bind(SAVINGS_REF_AUTO_SAVE, autoSaveRefId, bonusRequestId),
  ]);

  const mark = results[0];
  if (!mark || mark.meta.changes === 0) {
    return { ok: false, reason: await whyNotDecided(db, bonusRequestId, null) };
  }
  const summary = (results[6]?.results?.[0] ?? null) as {
    kid_id: number;
    amount_cents: number;
    auto_saved_cents: number;
  } | null;
  return {
    ok: true,
    kidId: summary?.kid_id ?? 0,
    amountCents: summary?.amount_cents ?? 0,
    autoSavedCents: summary?.auto_saved_cents ?? 0,
  };
}

/**
 * Refuses one pending bonus request. Nothing is paid and the row stays as history. Like an
 * approval, it only works on a pending row, so a decided request cannot be flipped by a retry.
 */
export async function rejectBonusRequest(
  db: D1Database,
  input: { bonusRequestId: number; reviewerId: number; comment: string | null; now: Date },
): Promise<BonusDecisionResult> {
  const mark = await db
    .prepare(
      `UPDATE bonus_requests
       SET status = 'rejected', reviewed_by = ?, reviewed_at = ?, review_comment = ?
       WHERE id = ? AND status = 'pending'`,
    )
    .bind(
      input.reviewerId,
      Math.floor(input.now.getTime() / 1000),
      input.comment,
      input.bonusRequestId,
    )
    .run();
  if (mark.meta.changes === 0) {
    return { ok: false, reason: await whyNotDecided(db, input.bonusRequestId, null) };
  }
  return { ok: true };
}

/**
 * Takes back a pending bonus request, for a kid who changed their mind.
 *
 * Why the guard `status = 'pending'`: once a parent has decided, the kid cannot cancel it. kid_id
 * is in the lookup, so a kid can only cancel their own request; a sibling's or a made-up id looks
 * like no request at all (ADR 0003).
 */
export async function cancelBonusRequest(
  db: D1Database,
  input: { bonusRequestId: number; kidId: number; now: Date },
): Promise<BonusDecisionResult> {
  const mark = await db
    .prepare(
      `UPDATE bonus_requests
       SET status = 'cancelled', cancelled_at = ?
       WHERE id = ? AND kid_id = ? AND status = 'pending'`,
    )
    .bind(Math.floor(input.now.getTime() / 1000), input.bonusRequestId, input.kidId)
    .run();
  if (mark.meta.changes === 0) {
    return { ok: false, reason: await whyNotDecided(db, input.bonusRequestId, input.kidId) };
  }
  return { ok: true };
}

// One bonus request waiting for a parent, with what the parent needs to decide.
export interface PendingBonusRequest {
  id: number;
  kidId: number;
  kidName: string;
  amountCents: number;
  comment: string;
  // Preset category (ADR 0031), or null for legacy/uncategorized requests.
  category: BonusRequestCategory | null;
  // Server receive time, UTC epoch seconds.
  requestedAt: number;
  // Name of the parent who requested it for the kid (ADR 0022), or null when the kid asked.
  requestedByName: string | null;
}

// Raw column names as stored in the database (snake_case).
interface PendingBonusRequestRow {
  id: number;
  kid_id: number;
  kid_name: string;
  amount_cents: number;
  comment: string;
  category: string | null;
  requested_at: number;
  by_name: string | null;
}

// A household has a handful of pending bonus requests. The cap only stops a runaway response.
const PENDING_LIST_LIMIT = 200;

/**
 * Lists the bonus requests waiting for a parent, oldest first, so nothing sits at the bottom. It
 * uses the (status, requested_at) index made for this queue (migration 0019). Parent-only: the
 * route behind it requires the parent role (ADR 0003).
 *
 * @param kidId Limit to one kid, or omit for every kid.
 */
export async function listPendingBonusRequests(
  db: D1Database,
  kidId?: number,
): Promise<PendingBonusRequest[]> {
  const { results } = await db
    .prepare(
      `SELECT b.id, b.kid_id, u.display_name AS kid_name, b.amount_cents, b.comment, b.category,
              b.requested_at, p.display_name AS by_name
       FROM bonus_requests b
       JOIN users u ON u.id = b.kid_id
       LEFT JOIN users p ON p.id = b.requested_by
       WHERE b.status = 'pending' AND (? IS NULL OR b.kid_id = ?)
       ORDER BY b.requested_at, b.id LIMIT ${PENDING_LIST_LIMIT}`,
    )
    .bind(kidId ?? null, kidId ?? null)
    .all<PendingBonusRequestRow>();
  return results.map((row) => ({
    id: row.id,
    kidId: row.kid_id,
    kidName: row.kid_name,
    amountCents: row.amount_cents,
    comment: row.comment,
    category: toBonusRequestCategory(row.category),
    requestedAt: row.requested_at,
    requestedByName: row.by_name,
  }));
}

// One bonus request on a kid's Home history.
export interface KidBonusRequestItem {
  id: number;
  status: 'pending' | 'approved' | 'rejected';
  amountCents: number;
  comment: string;
  // Preset category (ADR 0031), or null for legacy/uncategorized requests.
  category: BonusRequestCategory | null;
  reviewComment: string | null;
  // Display name of the parent who decided it, or null while pending.
  reviewerName: string | null;
  // Server time of the request, or of the decision once decided. UTC epoch seconds, for ordering
  // next to chores, purchases and transfers on Home.
  at: number;
}

// Raw column names as stored in the database (snake_case).
interface KidBonusRequestRow {
  id: number;
  status: 'pending' | 'approved' | 'rejected';
  amount_cents: number;
  comment: string;
  category: string | null;
  review_comment: string | null;
  reviewer_name: string | null;
  at: number;
}

// How far back the kid's history reaches, the same 30 days as chores and transfers (ADR 0018).
const HISTORY_SECONDS = 30 * 24 * 60 * 60;

// The most items listed. Far above a real household's bonus requests; it only stops a runaway
// response.
const KID_LIST_LIMIT = 200;

/**
 * Lists a kid's bonus requests for Home: waiting ones plus approved and refused ones from the last
 * 30 days. A cancelled request is left out, because it was the kid's own take-back and not a
 * decision (like a withdrawn chore or cancelled transfer). Always filtered by kid_id (ADR 0003).
 */
export async function listKidBonusRequests(
  db: D1Database,
  kidId: number,
  now: Date,
): Promise<KidBonusRequestItem[]> {
  const since = Math.floor(now.getTime() / 1000) - HISTORY_SECONDS;
  const { results } = await db
    .prepare(
      `SELECT * FROM (
         SELECT b.id, b.status, b.amount_cents, b.comment, b.category, b.review_comment,
                rv.display_name AS reviewer_name, b.requested_at AS at
         FROM bonus_requests b
         LEFT JOIN users rv ON rv.id = b.reviewed_by
         WHERE b.kid_id = ? AND b.status = 'pending'
         UNION ALL
         SELECT b.id, b.status, b.amount_cents, b.comment, b.category, b.review_comment,
                rv.display_name AS reviewer_name, b.reviewed_at AS at
         FROM bonus_requests b
         LEFT JOIN users rv ON rv.id = b.reviewed_by
         WHERE b.kid_id = ? AND b.reviewed_at >= ? AND b.status IN ('approved', 'rejected')
       )
       ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, at DESC, id DESC
       LIMIT ${KID_LIST_LIMIT}`,
    )
    .bind(kidId, kidId, since)
    .all<KidBonusRequestRow>();
  return results.map((row) => ({
    id: row.id,
    status: row.status,
    amountCents: row.amount_cents,
    comment: row.comment,
    category: toBonusRequestCategory(row.category),
    reviewComment: row.review_comment,
    reviewerName: row.reviewer_name,
    at: row.at,
  }));
}

/**
 * Lists only a kid's pending bonus requests, newest first, for the Chores Pending tab. Uses the
 * same item shape as Home so both views draw the same card. Always filtered by kid_id (ADR 0003).
 */
export async function listKidPendingBonusRequests(
  db: D1Database,
  kidId: number,
): Promise<KidBonusRequestItem[]> {
  const { results } = await db
    .prepare(
      `SELECT id, amount_cents, comment, category, requested_at AS at
       FROM bonus_requests
       WHERE kid_id = ? AND status = 'pending'
       ORDER BY requested_at DESC, id DESC
       LIMIT ${PENDING_LIST_LIMIT}`,
    )
    .bind(kidId)
    .all<{
      id: number;
      amount_cents: number;
      comment: string;
      category: string | null;
      at: number;
    }>();
  return results.map((row) => ({
    id: row.id,
    status: 'pending' as const,
    amountCents: row.amount_cents,
    comment: row.comment,
    category: toBonusRequestCategory(row.category),
    reviewComment: null,
    reviewerName: null,
    at: row.at,
  }));
}
