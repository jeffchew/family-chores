// Repository for the adjustments table (migrations/0012_adjustments.sql). Permanent.
//
// Why this file exists: Phase 5 lets a parent add money to a kid or take money away at any time,
// outside any chore or purchase (spec 5.6, ADR 0020). The money moves here, so the rules sit in
// one place and are tested together.
//
// Why a repository: ADR 0003 requires all SQL to live in src/worker/repositories, so routes
// never touch the database directly. An ESLint rule enforces this.
//
// Money rules this file protects (docs/architecture.md section 3):
// - I1: users.balance_cents always equals the sum of the kid's ledger rows. An adjustment
//   recomputes it from the ledger in the same batch instead of adding to it.
// - I3 (extended by ADR 0020): a deduct may never take more than the kid has available, which is
//   balance minus reserved. The check sits inside the INSERT, so two quick taps cannot both pass.

import { toAdjustmentCategory, type AdjustmentCategory } from '../domain/categories';

// Why an adjustment did not go through, so the route can answer with the right status.
export type AdjustFailure =
  // The kid does not exist, is not a kid, or is deactivated.
  | 'not_found'
  // A deduct is larger than the kid's available money (balance minus reserved).
  | 'insufficient'
  // This clientId was already used for a different kid or amount.
  | 'client_id_conflict';

// The outcome of adjustKidMoney.
export type AdjustResult =
  // `replay` is true when this clientId was already applied, so nothing new was written.
  { ok: true; adjustmentId: number; replay: boolean } | { ok: false; reason: AdjustFailure };

/**
 * Adds money to a kid or takes money away, and writes it to the ledger.
 *
 * Why one batch, in this order:
 * 1. Insert the adjustment, only for an active kid, and for a deduct only when the kid's available
 *    money (balance - reserved) covers it (ADR 0020). The guard is in the same statement as the
 *    insert, so two quick taps cannot both pass it. ON CONFLICT on client_id makes a retry or a
 *    double tap a no-op.
 * 2. Write the ledger row (type adjustment) from the adjustment row. The UNIQUE (type, ref_type,
 *    ref_id) key is a second guard against a double write (I4). After a replay the row already
 *    exists, so this does nothing.
 * 3. Recompute the cached balance from the ledger (I1). A recomputation, not an addition, so it is
 *    correct even when the first step did nothing.
 *
 * @param deltaCents Positive to add, negative to deduct. Never zero (the route checks).
 * @param reason Mandatory, already trimmed and length-checked by the route (spec 5.6).
 * @param note Optional extra detail, already trimmed and length-checked by the route.
 * @param actorId The parent making the change. It is recorded on the adjustment and the ledger.
 */
export async function adjustKidMoney(
  db: D1Database,
  input: {
    kidId: number;
    deltaCents: number;
    reason: string;
    note: string | null;
    category?: AdjustmentCategory | null;
    clientId: string;
    actorId: number;
    now: Date;
  },
): Promise<AdjustResult> {
  const { kidId, deltaCents, reason, note, category = null, clientId, actorId } = input;
  const at = Math.floor(input.now.getTime() / 1000);

  const [insert] = await db.batch([
    db
      .prepare(
        `INSERT INTO adjustments
           (kid_id, delta_cents, reason, note, category, client_id, actor_id, created_at)
         SELECT u.id, ?, ?, ?, ?, ?, ?, ?
         FROM users u
         WHERE u.id = ? AND u.role = 'kid' AND u.active = 1
           AND (? > 0 OR u.balance_cents - u.reserved_cents >= -?)
         ON CONFLICT (client_id) DO NOTHING`,
      )
      .bind(
        deltaCents,
        reason,
        note,
        category,
        clientId,
        actorId,
        at,
        kidId,
        deltaCents,
        deltaCents,
      ),
    db
      .prepare(
        `INSERT INTO point_ledger
           (kid_id, delta_cents, type, ref_type, ref_id, reason, note, actor_id, created_at)
         SELECT kid_id, delta_cents, 'adjustment', 'adjustment', id, reason, note, actor_id,
                created_at
         FROM adjustments
         WHERE client_id = ? AND kid_id = ?
         ON CONFLICT (type, ref_type, ref_id) DO NOTHING`,
      )
      .bind(clientId, kidId),
    db
      .prepare(
        `UPDATE users
         SET balance_cents = (SELECT COALESCE(SUM(delta_cents), 0) FROM point_ledger
                              WHERE kid_id = users.id)
         WHERE id = ?`,
      )
      .bind(kidId),
  ]);

  if (insert && insert.meta.changes > 0) {
    return { ok: true, adjustmentId: insert.meta.last_row_id, replay: false };
  }

  // Nothing was inserted. Either this is a retry, the clientId collides with a different kid or
  // amount, or a rule said no.
  const earlier = await db
    .prepare('SELECT id, kid_id, delta_cents FROM adjustments WHERE client_id = ?')
    .bind(clientId)
    .first<{ id: number; kid_id: number; delta_cents: number }>();
  if (earlier) {
    if (earlier.kid_id === kidId && earlier.delta_cents === deltaCents) {
      return { ok: true, adjustmentId: earlier.id, replay: true };
    }
    return { ok: false, reason: 'client_id_conflict' };
  }
  const kid = await db
    .prepare(`SELECT id FROM users WHERE id = ? AND role = 'kid' AND active = 1`)
    .bind(kidId)
    .first<{ id: number }>();
  return { ok: false, reason: kid ? 'insufficient' : 'not_found' };
}

// One adjustment on a kid's Home history.
export interface KidAdjustmentItem {
  id: number;
  // Positive added money, negative took money away.
  deltaCents: number;
  reason: string;
  // The parent's optional extra detail, or null.
  note: string | null;
  // Preset category (ADR 0031), or null for legacy/uncategorized rows.
  category: AdjustmentCategory | null;
  // Server time of the adjustment, UTC epoch seconds, for ordering next to chores and purchases.
  at: number;
}

// Raw column names as stored in the database (snake_case).
interface KidAdjustmentRow {
  id: number;
  delta_cents: number;
  reason: string;
  note: string | null;
  category: string | null;
  created_at: number;
}

// How far back the kid's history reaches, the same 30 days as chores and purchases (ADR 0018).
const HISTORY_SECONDS = 30 * 24 * 60 * 60;

// The most items listed. Far above a real household's adjustments; it only stops a runaway
// response.
const KID_LIST_LIMIT = 200;

/**
 * Lists a kid's adjustments from the last 30 days for Home, newest first. Always filtered by
 * kid_id (ADR 0003), so it can only ever return this kid's rows. It uses the (kid_id, created_at)
 * index made for exactly this list (migration 0012).
 */
export async function listKidAdjustments(
  db: D1Database,
  kidId: number,
  now: Date,
): Promise<KidAdjustmentItem[]> {
  const since = Math.floor(now.getTime() / 1000) - HISTORY_SECONDS;
  const { results } = await db
    .prepare(
      `SELECT id, delta_cents, reason, note, category, created_at
       FROM adjustments
       WHERE kid_id = ? AND created_at >= ?
       ORDER BY created_at DESC, id DESC
       LIMIT ${KID_LIST_LIMIT}`,
    )
    .bind(kidId, since)
    .all<KidAdjustmentRow>();
  return results.map((row) => ({
    id: row.id,
    deltaCents: row.delta_cents,
    reason: row.reason,
    note: row.note,
    category: toAdjustmentCategory(row.category),
    at: row.created_at,
  }));
}
