// Repository for the transfers table (migrations/0014_transfers.sql). Permanent.
//
// Why this file exists: a kid can ask to send money to the other kid. The request RESERVES the
// amount on the sender, then a parent approves it (one debit and one credit are written together)
// or refuses it, and the sender can cancel while it waits (ADR 0021, ADR 0005, spec 5.9). Everything
// that moves that money lives here so the rules sit in one place and are tested together.
//
// Why a repository: ADR 0003 requires all SQL to live in src/worker/repositories, so routes
// never touch the database directly. An ESLint rule enforces this.
//
// Money rules this file protects (docs/architecture.md section 3):
// - I1: users.balance_cents always equals the sum of the kid's ledger rows. Approval recomputes
//   both kids' balances from the ledger in the same batch instead of adding to them.
// - I2: users.reserved_cents always equals what the kid's waiting requests hold. Every change of
//   status recomputes the sender's total in the same batch (the shared SQL is in reserved.ts).
// - I3: a request needs balance - reserved >= amount, checked inside the INSERT so two quick taps
//   cannot both pass.
// - I4: each approved transfer has exactly two ledger rows, guarded by the UNIQUE
//   (type, ref_type, ref_id) key, so a retry can never pay twice.
//
// Privacy (ADR 0003): a kid only ever sees the other kid's display name, never their balance or
// history. The recipient sees a transfer only once it is approved.
import { getMeta, setMeta } from './meta';
import { recomputeReservedSql } from './reserved';

// The app_meta key of the household switch "kid-to-kid transfers need no approval". Absent or
// anything but '1' means off, so a household that never touches the setting keeps approving
// every transfer by hand.
const AUTO_APPROVE_KEY = 'auto_approve_transfers';

/** Whether a kid's transfer is approved on its own, with no parent decision. Default off. */
export async function getAutoApproveTransfers(db: D1Database): Promise<boolean> {
  return (await getMeta(db, AUTO_APPROVE_KEY)) === '1';
}

/** Turns "transfers need no approval" on or off for the whole household. */
export async function setAutoApproveTransfers(db: D1Database, enabled: boolean): Promise<void> {
  await setMeta(db, AUTO_APPROVE_KEY, enabled ? '1' : '0');
}

// Why a request did not go through, so the route can answer with the right status and message.
export type TransferRequestFailure =
  // The recipient is not another active kid, or the sender is not an active kid. A parent's id or a
  // made-up id looks the same (ADR 0003).
  | 'not_found'
  // Available money (balance minus reserved) is below the amount (I3).
  | 'insufficient'
  // This clientId was already used for a different sender, recipient or amount.
  | 'client_id_conflict';

// The outcome of requestTransfer.
export type TransferRequestResult =
  // `replay` is true when this clientId was already applied, so nothing new was written.
  // `approved` reflects the row's actual approval state (true when auto-approved or already approved).
  | { ok: true; transferId: number; replay: boolean; approved: boolean }
  | { ok: false; reason: TransferRequestFailure };

// Why a decision or cancel did not go through, so the route can answer with the right status.
export type TransferDecisionFailure =
  // No such transfer, or (for a cancel) it is not this kid's.
  | 'not_found'
  // Already decided or cancelled, so a retry or a second parent cannot flip it.
  | 'not_pending'
  // Approve only: the sender's balance no longer covers the amount, for example after a parent took
  // money away. The request stays pending so the parent can refuse it or fix the balance.
  | 'insufficient'
  // Approve only: the recipient is no longer an active kid. The request stays pending.
  | 'recipient_unavailable';

// The outcome of rejectTransfer and cancelTransfer.
export type TransferDecisionResult = { ok: true } | { ok: false; reason: TransferDecisionFailure };

// The outcome of approveTransfer.
export type ApproveTransferResult =
  | { ok: true; fromKidId: number; toKidId: number; amountCents: number }
  | { ok: false; reason: TransferDecisionFailure };

// The words the ledger shows for both sides of an approved transfer. The ledger requires a reason
// for the 'adjustment' type, and the sender's comment goes in the note (ADR 0021).
const LEDGER_REASON = 'Transfer';

/**
 * Records a request to send money to the other kid. When the household switch
 * `auto_approve_transfers` is off, it starts pending and reserves the amount on the sender; when
 * the switch is on, it is inserted as approved and both ledger rows + balances are updated in the
 * same atomic batch so there is no window between creating and approving the transfer.
 *
 * Why one atomic batch:
 * 1. Insert the transfer (checking active sender, active different recipient, and available money
 *    balance - reserved >= amount, I3) with status `'approved'` or `'pending'` based on `app_meta`.
 *    ON CONFLICT (client_id) DO NOTHING makes a retry or double tap a no-op.
 * 2. If the transfer is approved, insert both ledger rows (`transfer_out` and `transfer_in`,
 *    guarded by UNIQUE (type, ref_type, ref_id), I4). On a pending transfer or replay these insert
 *    nothing.
 * 3. Recompute both kids' cached balances (I1) and the sender's reserved_cents (I2). Both are
 *    recomputations, not additions, so they are always accurate even when step 1 did nothing.
 *
 * @param comment An optional note, already trimmed and length-checked by the route.
 * @param requestedBy Set only when a parent sends for the kid from "View as kid" (ADR 0022): the
 *   parent's user id, so history says who acted. Leave it out for a kid's own tap.
 */
export async function requestTransfer(
  db: D1Database,
  input: {
    fromKidId: number;
    toKidId: number;
    amountCents: number;
    clientId: string;
    comment: string | null;
    now: Date;
    requestedBy?: number;
  },
): Promise<TransferRequestResult> {
  const { fromKidId, toKidId, amountCents, clientId, comment, requestedBy } = input;
  const at = Math.floor(input.now.getTime() / 1000);

  const [insert, debit] = await db.batch([
    db
      .prepare(
        `INSERT INTO transfers
           (from_kid_id, to_kid_id, amount_cents, status, comment, client_id,
            requested_at, reviewed_at, requested_by)
         SELECT f.id, t.id, ?,
                CASE WHEN EXISTS (SELECT 1 FROM app_meta WHERE key = ? AND value = '1')
                     THEN 'approved' ELSE 'pending' END,
                ?, ?, ?,
                CASE WHEN EXISTS (SELECT 1 FROM app_meta WHERE key = ? AND value = '1')
                     THEN ? ELSE NULL END,
                ?
         FROM users f
         JOIN users t ON t.id = ? AND t.role = 'kid' AND t.active = 1 AND t.id <> f.id
         WHERE f.id = ? AND f.role = 'kid' AND f.active = 1
           AND f.balance_cents - f.reserved_cents >= ?
         ON CONFLICT (client_id) DO NOTHING`,
      )
      .bind(
        amountCents,
        AUTO_APPROVE_KEY,
        comment,
        clientId,
        at,
        AUTO_APPROVE_KEY,
        at,
        requestedBy ?? null,
        toKidId,
        fromKidId,
        amountCents,
      ),
    db
      .prepare(
        `INSERT INTO point_ledger
           (kid_id, delta_cents, type, ref_type, ref_id, reason, note, actor_id, created_at)
         SELECT from_kid_id, -amount_cents, 'adjustment', 'transfer_out', id, ?,
                comment, from_kid_id, COALESCE(reviewed_at, requested_at)
         FROM transfers
         WHERE client_id = ? AND from_kid_id = ? AND to_kid_id = ? AND amount_cents = ?
           AND status = 'approved'
         ON CONFLICT (type, ref_type, ref_id) DO NOTHING`,
      )
      .bind(LEDGER_REASON, clientId, fromKidId, toKidId, amountCents),
    db
      .prepare(
        `INSERT INTO point_ledger
           (kid_id, delta_cents, type, ref_type, ref_id, reason, note, actor_id, created_at)
         SELECT to_kid_id, amount_cents, 'adjustment', 'transfer_in', id, ?,
                comment, from_kid_id, COALESCE(reviewed_at, requested_at)
         FROM transfers
         WHERE client_id = ? AND from_kid_id = ? AND to_kid_id = ? AND amount_cents = ?
           AND status = 'approved'
         ON CONFLICT (type, ref_type, ref_id) DO NOTHING`,
      )
      .bind(LEDGER_REASON, clientId, fromKidId, toKidId, amountCents),
    db
      .prepare(
        `UPDATE users
         SET balance_cents = (SELECT COALESCE(SUM(delta_cents), 0) FROM point_ledger
                              WHERE kid_id = users.id)
         WHERE id IN (?, ?) AND role = 'kid'`,
      )
      .bind(fromKidId, toKidId),
    db.prepare(recomputeReservedSql('id = ?')).bind(fromKidId),
  ]);

  if (insert && insert.meta.changes > 0) {
    return {
      ok: true,
      transferId: insert.meta.last_row_id,
      replay: false,
      approved: Boolean(debit && debit.meta.changes > 0),
    };
  }

  // Nothing was inserted. Either this is a retry, the clientId collides with a different sender,
  // recipient or amount, or a rule said no.
  const earlier = await db
    .prepare(
      'SELECT id, from_kid_id, to_kid_id, amount_cents, status FROM transfers WHERE client_id = ?',
    )
    .bind(clientId)
    .first<{
      id: number;
      from_kid_id: number;
      to_kid_id: number;
      amount_cents: number;
      status: string;
    }>();
  if (earlier) {
    if (
      earlier.from_kid_id === fromKidId &&
      earlier.to_kid_id === toKidId &&
      earlier.amount_cents === amountCents
    ) {
      return {
        ok: true,
        transferId: earlier.id,
        replay: true,
        approved: earlier.status === 'approved',
      };
    }
    return { ok: false, reason: 'client_id_conflict' };
  }

  // Works out which rule refused it. Only reached after the INSERT changed nothing, so the answer
  // matches what the INSERT saw.
  const parties = await db
    .prepare(
      `SELECT
         (SELECT COUNT(*) FROM users WHERE id = ? AND role = 'kid' AND active = 1) AS sender_ok,
         (SELECT COUNT(*) FROM users WHERE id = ? AND role = 'kid' AND active = 1) AS recipient_ok`,
    )
    .bind(fromKidId, toKidId)
    .first<{ sender_ok: number; recipient_ok: number }>();
  if (!parties || parties.sender_ok === 0 || parties.recipient_ok === 0 || fromKidId === toKidId) {
    return { ok: false, reason: 'not_found' };
  }
  return { ok: false, reason: 'insufficient' };
}

// Finds out why a change touched no row. Only called after the change did nothing, so the answer
// is accurate. `kidId` limits the lookup to the sender's rows (used by cancel, ADR 0003).
async function whyNotDecided(
  db: D1Database,
  id: number,
  kidId: number | null,
): Promise<TransferDecisionFailure> {
  const row = await db
    .prepare(
      `SELECT t.status,
              (SELECT COUNT(*) FROM users WHERE id = t.to_kid_id AND role = 'kid' AND active = 1)
                AS recipient_ok
       FROM transfers t WHERE t.id = ? AND (? IS NULL OR t.from_kid_id = ?)`,
    )
    .bind(id, kidId, kidId)
    .first<{ status: string; recipient_ok: number }>();
  if (!row) return 'not_found';
  if (row.status !== 'pending') return 'not_pending';
  return row.recipient_ok === 0 ? 'recipient_unavailable' : 'insufficient';
}

// Recomputes the sender's reserved total after any status change (I2). Looks the sender up from
// the transfer id.
const RECOMPUTE_SENDER_RESERVED = recomputeReservedSql(
  'id = (SELECT from_kid_id FROM transfers WHERE id = ?)',
);

/**
 * Approves one pending transfer: the reservation becomes a real debit on the sender and a credit
 * on the recipient, both written in the same batch (ADR 0005, ADR 0021).
 *
 * Why one batch, in this order:
 * 1. Mark it approved, only if it is still pending AND the sender's balance still covers the amount
 *    AND the recipient is still an active kid. A transfer decided twice, even at the same time,
 *    changes at most one row, so it can never pay twice.
 * 2. Write the sender's negative ledger row and the recipient's positive one (type 'adjustment',
 *    ref_type 'transfer_out' and 'transfer_in'). The UNIQUE (type, ref_type, ref_id) key is a
 *    second guard against a double payment (I4). The parent is the actor on both rows.
 * 3. Recompute both cached balances from the ledger (I1) and the sender's reserved total (I2).
 *
 * @param reviewerId The approving parent. It is recorded on the transfer and the ledger rows.
 * @param comment An optional note for the sender, already trimmed and length-checked by the route.
 */
export async function approveTransfer(
  db: D1Database,
  input: { transferId: number; reviewerId: number; comment: string | null; now: Date },
): Promise<ApproveTransferResult> {
  const { transferId, reviewerId, comment } = input;
  const at = Math.floor(input.now.getTime() / 1000);

  const results = await db.batch([
    db
      .prepare(
        `UPDATE transfers
         SET status = 'approved', reviewed_by = ?, reviewed_at = ?, review_comment = ?
         WHERE id = ? AND status = 'pending'
           AND (SELECT balance_cents FROM users WHERE id = transfers.from_kid_id)
               >= amount_cents
           AND EXISTS (SELECT 1 FROM users
                       WHERE id = transfers.to_kid_id AND role = 'kid' AND active = 1)`,
      )
      .bind(reviewerId, at, comment, transferId),
    db
      .prepare(
        `INSERT INTO point_ledger
           (kid_id, delta_cents, type, ref_type, ref_id, reason, note, actor_id, created_at)
         SELECT from_kid_id, -amount_cents, 'adjustment', 'transfer_out', id, ?,
                comment, ?, ?
         FROM transfers WHERE id = ? AND status = 'approved'
         ON CONFLICT (type, ref_type, ref_id) DO NOTHING`,
      )
      .bind(LEDGER_REASON, reviewerId, at, transferId),
    db
      .prepare(
        `INSERT INTO point_ledger
           (kid_id, delta_cents, type, ref_type, ref_id, reason, note, actor_id, created_at)
         SELECT to_kid_id, amount_cents, 'adjustment', 'transfer_in', id, ?,
                comment, ?, ?
         FROM transfers WHERE id = ? AND status = 'approved'
         ON CONFLICT (type, ref_type, ref_id) DO NOTHING`,
      )
      .bind(LEDGER_REASON, reviewerId, at, transferId),
    db
      .prepare(
        `UPDATE users
         SET balance_cents = (SELECT COALESCE(SUM(delta_cents), 0) FROM point_ledger
                              WHERE kid_id = users.id)
         WHERE id IN (SELECT from_kid_id FROM transfers WHERE id = ?
                      UNION SELECT to_kid_id FROM transfers WHERE id = ?)`,
      )
      .bind(transferId, transferId),
    db.prepare(RECOMPUTE_SENDER_RESERVED).bind(transferId),
    db
      .prepare('SELECT from_kid_id, to_kid_id, amount_cents FROM transfers WHERE id = ?')
      .bind(transferId),
  ]);

  const mark = results[0];
  if (!mark || mark.meta.changes === 0) {
    return { ok: false, reason: await whyNotDecided(db, transferId, null) };
  }
  const row = (results[5]?.results?.[0] ?? null) as {
    from_kid_id: number;
    to_kid_id: number;
    amount_cents: number;
  } | null;
  return {
    ok: true,
    fromKidId: row?.from_kid_id ?? 0,
    toKidId: row?.to_kid_id ?? 0,
    amountCents: row?.amount_cents ?? 0,
  };
}

/**
 * Refuses one pending transfer. Nothing is debited: the reservation is only released (ADR 0005),
 * so the sender's money is available again. The row stays as history. Like an approval it only
 * works on a pending row, so a decided transfer cannot be flipped by a retry.
 */
export async function rejectTransfer(
  db: D1Database,
  input: { transferId: number; reviewerId: number; comment: string | null; now: Date },
): Promise<TransferDecisionResult> {
  const [mark] = await db.batch([
    db
      .prepare(
        `UPDATE transfers
         SET status = 'rejected', reviewed_by = ?, reviewed_at = ?, review_comment = ?
         WHERE id = ? AND status = 'pending'`,
      )
      .bind(
        input.reviewerId,
        Math.floor(input.now.getTime() / 1000),
        input.comment,
        input.transferId,
      ),
    db.prepare(RECOMPUTE_SENDER_RESERVED).bind(input.transferId),
  ]);
  if (!mark || mark.meta.changes === 0) {
    return { ok: false, reason: await whyNotDecided(db, input.transferId, null) };
  }
  return { ok: true };
}

/**
 * Takes back a pending transfer, for a sender who changed their mind. Only releases the
 * reservation.
 *
 * Why the guard `status = 'pending'`: once a parent has decided, the sender cannot cancel it. Two
 * taps, or a cancel racing an approval, change at most one row. from_kid_id is in the lookup, so a
 * kid can only cancel their own transfer; the recipient's or a made-up id looks like no transfer
 * at all (ADR 0003).
 *
 * @param kidId Whose transfer it must be: the sender.
 */
export async function cancelTransfer(
  db: D1Database,
  input: { transferId: number; kidId: number; now: Date },
): Promise<TransferDecisionResult> {
  const [mark] = await db.batch([
    db
      .prepare(
        `UPDATE transfers
         SET status = 'cancelled', cancelled_at = ?
         WHERE id = ? AND from_kid_id = ? AND status = 'pending'`,
      )
      .bind(Math.floor(input.now.getTime() / 1000), input.transferId, input.kidId),
    db.prepare(RECOMPUTE_SENDER_RESERVED).bind(input.transferId),
  ]);
  if (!mark || mark.meta.changes === 0) {
    return { ok: false, reason: await whyNotDecided(db, input.transferId, input.kidId) };
  }
  return { ok: true };
}

// One transfer waiting for a parent, with what the parent needs to decide.
export interface PendingTransfer {
  id: number;
  // The sender. Parents see waiting transfers under the sender (ADR 0021).
  kidId: number;
  kidName: string;
  toKidName: string;
  amountCents: number;
  comment: string | null;
  // Server receive time, UTC epoch seconds.
  requestedAt: number;
}

// Raw column names as stored in the database (snake_case).
interface PendingTransferRow {
  id: number;
  from_kid_id: number;
  from_name: string;
  to_name: string;
  amount_cents: number;
  comment: string | null;
  requested_at: number;
}

// A household has a handful of pending transfers. The cap only stops a runaway response.
const PENDING_LIST_LIMIT = 200;

/**
 * Lists the transfers waiting for a parent, oldest first, so nothing sits at the bottom. It uses
 * the (status, requested_at) index made for exactly this queue (migration 0014). It is
 * parent-only: the route behind it requires the parent role (ADR 0003).
 *
 * @param kidId Limit to one sender (parent Home shows one kid at a time), or omit for every kid.
 */
export async function listPendingTransfers(
  db: D1Database,
  kidId?: number,
): Promise<PendingTransfer[]> {
  const { results } = await db
    .prepare(
      `SELECT t.id, t.from_kid_id, f.display_name AS from_name, r.display_name AS to_name,
              t.amount_cents, t.comment, t.requested_at
       FROM transfers t
       JOIN users f ON f.id = t.from_kid_id
       JOIN users r ON r.id = t.to_kid_id
       WHERE t.status = 'pending' AND (? IS NULL OR t.from_kid_id = ?)
       ORDER BY t.requested_at, t.id LIMIT ${PENDING_LIST_LIMIT}`,
    )
    .bind(kidId ?? null, kidId ?? null)
    .all<PendingTransferRow>();
  return results.map((row) => ({
    id: row.id,
    kidId: row.from_kid_id,
    kidName: row.from_name,
    toKidName: row.to_name,
    amountCents: row.amount_cents,
    comment: row.comment,
    requestedAt: row.requested_at,
  }));
}

// One transfer on a kid's Home history, seen from that kid's side.
export interface KidTransferItem {
  id: number;
  // 'sent' when this kid is the sender, 'received' when they are the recipient.
  direction: 'sent' | 'received';
  // A received transfer is only ever 'approved' (ADR 0021).
  status: 'pending' | 'approved' | 'rejected';
  // The other kid's display name. Nothing else about them is ever returned (ADR 0003).
  otherName: string;
  amountCents: number;
  comment: string | null;
  // The parent's note on a decision. Only the sender sees it; null for a received transfer.
  reviewComment: string | null;
  // Display name of the parent who decided it, or null while pending, for a received transfer
  // and for an automatic approval.
  reviewerName: string | null;
  // Server time of the request, or of the decision once decided. UTC epoch seconds, for ordering
  // next to chores on Home.
  at: number;
}

// Raw column names as stored in the database (snake_case).
interface KidTransferRow {
  id: number;
  direction: 'sent' | 'received';
  status: 'pending' | 'approved' | 'rejected';
  other_name: string;
  amount_cents: number;
  comment: string | null;
  review_comment: string | null;
  reviewer_name: string | null;
  at: number;
}

// How far back the kid's history reaches, the same 30 days as chores (ADR 0018).
const HISTORY_SECONDS = 30 * 24 * 60 * 60;

// The most items listed. Far above a real household's transfers; it only stops a runaway response.
const KID_LIST_LIMIT = 200;

/**
 * Lists a kid's transfers for Home: what they sent (waiting, plus approved and refused in the last
 * 30 days) and what they received (approved in the last 30 days). A cancelled transfer is left
 * out, because it was the sender's own take-back and not a decision (like a withdrawn chore, ADR
 * 0014). A refused one is never shown to the recipient, who never knew about it (ADR 0021).
 * Always filtered by the kid on one side (ADR 0003), so it can only return this kid's own
 * transfers, and the only thing it reveals about the other kid is their display name.
 */
export async function listKidTransfers(
  db: D1Database,
  kidId: number,
  now: Date,
): Promise<KidTransferItem[]> {
  const since = Math.floor(now.getTime() / 1000) - HISTORY_SECONDS;
  const { results } = await db
    .prepare(
      `SELECT * FROM (
         SELECT t.id, 'sent' AS direction, t.status, o.display_name AS other_name,
                t.amount_cents, t.comment, t.review_comment, rv.display_name AS reviewer_name,
                t.requested_at AS at
         FROM transfers t
         LEFT JOIN users rv ON rv.id = t.reviewed_by
         JOIN users o ON o.id = t.to_kid_id
         WHERE t.from_kid_id = ?1 AND t.status = 'pending'
         UNION ALL
         SELECT t.id, 'sent' AS direction, t.status, o.display_name AS other_name,
                t.amount_cents, t.comment, t.review_comment, rv.display_name AS reviewer_name,
                t.reviewed_at AS at
         FROM transfers t
         LEFT JOIN users rv ON rv.id = t.reviewed_by
         JOIN users o ON o.id = t.to_kid_id
         WHERE t.from_kid_id = ?1 AND t.reviewed_at >= ?2 AND t.status IN ('approved', 'rejected')
         UNION ALL
         SELECT t.id, 'received' AS direction, t.status, o.display_name AS other_name,
                t.amount_cents, t.comment, NULL AS review_comment, NULL AS reviewer_name,
                t.reviewed_at AS at
         FROM transfers t
         JOIN users o ON o.id = t.from_kid_id
         WHERE t.to_kid_id = ?1 AND t.reviewed_at >= ?2 AND t.status = 'approved'
       )
       ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, at DESC, id DESC
       LIMIT ${KID_LIST_LIMIT}`,
    )
    .bind(kidId, since)
    .all<KidTransferRow>();
  return results.map((row) => ({
    id: row.id,
    direction: row.direction,
    status: row.status,
    otherName: row.other_name,
    amountCents: row.amount_cents,
    comment: row.comment,
    reviewComment: row.review_comment,
    reviewerName: row.reviewer_name,
    at: row.at,
  }));
}

// A kid the sender can pick in the Send money form. Only these two fields leave the server.
export interface TransferRecipient {
  id: number;
  displayName: string;
}

/**
 * Lists the kids a kid may send money to: every OTHER active kid. It returns the id and display
 * name only, never a balance or any history (ADR 0003, ADR 0021).
 */
export async function listTransferRecipients(
  db: D1Database,
  kidId: number,
): Promise<TransferRecipient[]> {
  const { results } = await db
    .prepare(
      `SELECT id, display_name FROM users
       WHERE role = 'kid' AND active = 1 AND id <> ?
       ORDER BY display_name COLLATE NOCASE, id`,
    )
    .bind(kidId)
    .all<{ id: number; display_name: string }>();
  return results.map((row) => ({ id: row.id, displayName: row.display_name }));
}
