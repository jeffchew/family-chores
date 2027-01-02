// Repository for the chore_submissions table (migrations/0003_chores.sql). Permanent.
//
// Why a repository: ADR 0003 requires all SQL to live in src/worker/repositories, so routes
// never touch the database directly. An ESLint rule enforces this.
//
// Phase 3 added the read side (the cap rules, spec 5.4). Phase 4 adds the write side: a kid's
// "I did it" (submitChore), which checks the cap and inserts in one statement (invariant I5), and
// the parent's review: the pending queue, approve (which pays, I4) and reject. ADR 0014 adds
// withdrawSubmission (a kid takes back a chore still waiting for review) and lets a chore from an
// earlier day, up to a week back, be completed late.
import { parseStoredChoreTiers } from '../domain/choreTiers';
import {
  addDays,
  localDate,
  LATE_SEND_DAYS,
  LOOKBACK_DAYS,
  periodKeysForDay,
} from '../domain/recurrence';
import { SAVINGS_POINT_REF_DEPOSIT, SAVINGS_REF_AUTO_SAVE } from '../domain/savings';

// How many more times a kid may submit one occurrence.
export interface CapStatus {
  // The template's "max completions per period".
  max: number;
  // Slots taken: pending and approved submissions (spec 5.4).
  used: number;
  // Slots left. Never negative, even if rows somehow exceed the cap.
  remaining: number;
}

/**
 * Works out the cap position of one occurrence for one kid.
 *
 * Rules (spec 5.4):
 * - A pending or approved submission uses a slot. A rejected one frees its slot, so the kid can
 *   try again. Every attempt stays in the table as history, which is why this counts by status
 *   instead of deleting anything.
 * - The cap is per kid per period. An occurrence is already one kid's one period (an assignment
 *   belongs to one kid), so counting the occurrence's submissions is exactly that. For an ad-hoc
 *   chore the single occurrence makes the cap the total number of completions.
 * - kid_id is part of the lookup, not just the id, so a kid can never read the cap position of a
 *   sibling's occurrence (ADR 0003). A wrong kid gets null, the same as a missing row.
 *
 * This function is for reading (a list or a screen). It must never gate a write: two quick taps
 * could both pass a separate check. submitChore repeats the same rule inside its INSERT instead.
 *
 * @returns The cap position, or null if the occurrence does not exist or is not this kid's.
 */
export async function getCapStatus(
  db: D1Database,
  kidId: number,
  occurrenceId: number,
): Promise<CapStatus | null> {
  const row = await db
    .prepare(
      `SELECT t.max_per_period AS max,
              (SELECT COUNT(*) FROM chore_submissions s
               WHERE s.occurrence_id = o.id AND s.status IN ('pending', 'approved')) AS used
       FROM chore_occurrences o
       JOIN chore_assignments a ON a.id = o.assignment_id
       JOIN chore_templates t ON t.id = a.template_id
       WHERE o.id = ? AND o.kid_id = ?`,
    )
    .bind(occurrenceId, kidId)
    .first<{ max: number; used: number }>();
  if (!row) return null;
  return { max: row.max, used: row.used, remaining: Math.max(0, row.max - row.used) };
}

// Why a submit did not go through, so the route can answer with the right status and message.
export type SubmitFailure =
  | 'not_found'
  | 'not_open'
  | 'cap_reached'
  | 'client_id_conflict'
  | 'note_required'
  | 'tier_required'
  | 'invalid_tier';

// The outcome of submitChore.
export type SubmitResult =
  // `replay` is true when this clientId was already applied, so nothing new was written.
  { ok: true; submissionId: number; replay: boolean } | { ok: false; reason: SubmitFailure };

/**
 * Records a kid's "I did it" for one occurrence, as a pending submission for a parent to review.
 *
 * Why one INSERT ... SELECT: the cap check (spec 5.4) and the insert must be a single atomic
 * statement (invariant I5), so two quick taps, or the same tap on two devices, cannot both pass
 * the check and exceed the cap. The statement inserts nothing unless all of this holds:
 * - the occurrence is this kid's (kid_id is in the lookup, ADR 0003, so a sibling's id looks like
 *   a made-up one),
 * - its assignment is not archived (the same rule as the kid's list),
 * - for a recurring chore, its period has not ended more than LATE_SEND_DAYS (7) ago (ADR 0014).
 *   A missed chore from an earlier day can still be completed late within that week; older days
 *   are view only. Its status is not checked: open, missed (expired) and done all accept another
 *   try while the cap allows, and approval then marks a missed one done,
 * - pending plus approved submissions are still below the template's cap.
 * The new row takes the next seq (a rejected attempt keeps its number, spec 5.5).
 *
 * Why clientId: the kid's device makes it up once per tap, so a retry (a double tap, or an offline
 * queue replayed later, spec section 6) hits the UNIQUE client_id and is a no-op. A retry gets the
 * original submission back with replay true, which is a success, not an error.
 *
 * @param now Server receive time. It is the authoritative time (spec section 6).
 * @param comment An optional note from the kid, already trimmed and length-checked by the route.
 * @param submittedBy Set only when a parent sends the chore for the kid (ADR 0013): the parent's
 *   user id, stored so the history says who acted. Leave it out for a kid's own tap.
 */
export async function submitChore(
  db: D1Database,
  input: {
    kidId: number;
    occurrenceId: number;
    clientId: string;
    comment: string | null;
    tierLabel?: string | null;
    now: Date;
    submittedBy?: number;
  },
): Promise<SubmitResult> {
  const { kidId, occurrenceId, clientId, comment, now, submittedBy } = input;
  const requestedTier = input.tierLabel ?? null;
  // The earliest period end that can still be completed late (ADR 0014). Dates are YYYY-MM-DD text,
  // so comparing them as text compares them as dates.
  const oldestDay = addDays(localDate(now), -LATE_SEND_DAYS);

  // Batch the idempotency check and occurrence/template lookup into one D1 round trip so we can
  // recognize replays even if the template changed later and resolve server-authoritative tier
  // values without trusting a client-supplied payout.
  const [earlierRes, stateRes] = await db.batch([
    db
      .prepare('SELECT id, kid_id, occurrence_id FROM chore_submissions WHERE client_id = ?')
      .bind(clientId),
    db
      .prepare(
        `SELECT a.archived, a.kind, o.due_on, t.require_note, t.tiers_json
         FROM chore_occurrences o
         JOIN chore_assignments a ON a.id = o.assignment_id
         JOIN chore_templates t ON t.id = a.template_id
         WHERE o.id = ? AND o.kid_id = ?`,
      )
      .bind(occurrenceId, kidId),
  ]);

  const earlier = (earlierRes?.results?.[0] ?? null) as {
    id: number;
    kid_id: number;
    occurrence_id: number;
  } | null;
  if (earlier) {
    if (earlier.kid_id === kidId && earlier.occurrence_id === occurrenceId) {
      return { ok: true, submissionId: earlier.id, replay: true };
    }
    return { ok: false, reason: 'client_id_conflict' };
  }

  const state = (stateRes?.results?.[0] ?? null) as {
    archived: number;
    kind: 'recurring' | 'adhoc';
    due_on: string | null;
    require_note: number;
    tiers_json: string | null;
  } | null;
  if (!state) return { ok: false, reason: 'not_found' };
  const tooOld = state.kind === 'recurring' && state.due_on !== null && state.due_on < oldestDay;
  if (state.archived === 1 || tooOld) return { ok: false, reason: 'not_open' };
  if (state.require_note === 1 && comment === null) {
    return { ok: false, reason: 'note_required' };
  }

  const tiers = parseStoredChoreTiers(state.tiers_json);
  let resolvedTierLabel: string | null = null;
  let resolvedValueCents: number | null = null;
  if (tiers) {
    if (requestedTier === null) return { ok: false, reason: 'tier_required' };
    const matched = tiers.find((t) => t.label === requestedTier);
    if (!matched) return { ok: false, reason: 'invalid_tier' };
    resolvedTierLabel = matched.label;
    resolvedValueCents = matched.valueCents;
  } else if (requestedTier !== null) {
    return { ok: false, reason: 'invalid_tier' };
  }

  const result = await db
    .prepare(
      `INSERT INTO chore_submissions
         (occurrence_id, kid_id, seq, client_id, submitted_at, kid_comment, status, submitted_by,
          tier_label, requested_value_cents)
       SELECT o.id, o.kid_id,
              COALESCE((SELECT MAX(s.seq) FROM chore_submissions s WHERE s.occurrence_id = o.id), 0) + 1,
              ?, ?, ?, 'pending', ?, ?, ?
       FROM chore_occurrences o
       JOIN chore_assignments a ON a.id = o.assignment_id
       JOIN chore_templates t ON t.id = a.template_id
       WHERE o.id = ? AND o.kid_id = ? AND a.archived = 0
         AND (a.kind = 'adhoc' OR o.due_on >= ?)
         AND (t.require_note = 0 OR ? IS NOT NULL)
         AND t.tiers_json IS ?
         AND (SELECT COUNT(*) FROM chore_submissions s
              WHERE s.occurrence_id = o.id AND s.status IN ('pending', 'approved'))
             < t.max_per_period
       ON CONFLICT (client_id) DO NOTHING`,
    )
    .bind(
      clientId,
      Math.floor(now.getTime() / 1000),
      comment,
      submittedBy ?? null,
      resolvedTierLabel,
      resolvedValueCents,
      occurrenceId,
      kidId,
      oldestDay,
      comment,
      state.tiers_json,
    )
    .run();

  if (result.meta.changes > 0) {
    return { ok: true, submissionId: result.meta.last_row_id, replay: false };
  }

  // Nothing was inserted under concurrency: check whether a concurrent tap wrote the same
  // clientId, or whether the template/cap changed in flight.
  const raceEarlier = await db
    .prepare('SELECT id, kid_id, occurrence_id FROM chore_submissions WHERE client_id = ?')
    .bind(clientId)
    .first<{ id: number; kid_id: number; occurrence_id: number }>();
  if (raceEarlier) {
    if (raceEarlier.kid_id === kidId && raceEarlier.occurrence_id === occurrenceId) {
      return { ok: true, submissionId: raceEarlier.id, replay: true };
    }
    return { ok: false, reason: 'client_id_conflict' };
  }

  const raceState = await db
    .prepare(
      `SELECT a.archived, a.kind, o.due_on, t.require_note, t.tiers_json
       FROM chore_occurrences o
       JOIN chore_assignments a ON a.id = o.assignment_id
       JOIN chore_templates t ON t.id = a.template_id
       WHERE o.id = ? AND o.kid_id = ?`,
    )
    .bind(occurrenceId, kidId)
    .first<{
      archived: number;
      kind: 'recurring' | 'adhoc';
      due_on: string | null;
      require_note: number;
      tiers_json: string | null;
    }>();
  if (!raceState) return { ok: false, reason: 'not_found' };
  const raceTooOld =
    raceState.kind === 'recurring' && raceState.due_on !== null && raceState.due_on < oldestDay;
  if (raceState.archived === 1 || raceTooOld) return { ok: false, reason: 'not_open' };
  if (raceState.require_note === 1 && comment === null) {
    return { ok: false, reason: 'note_required' };
  }
  if (raceState.tiers_json !== state.tiers_json) {
    return { ok: false, reason: requestedTier === null ? 'tier_required' : 'invalid_tier' };
  }
  return { ok: false, reason: 'cap_reached' };
}

// One submission waiting for a parent, with what the parent needs to decide (spec 5.5).
export interface PendingSubmission {
  id: number;
  // The occurrence (kid + chore + day/period) this submission belongs to, so the review screen
  // can group sibling pending entries for the same chore and day.
  occurrenceId: number;
  kidId: number;
  kidName: string;
  choreTitle: string;
  // Optional size/effort tier selected when submitting a tiered chore (Issue #31).
  tierLabel: string | null;
  // What approving will pay right now. It is frozen into the row at approval time.
  valueCents: number;
  // Key of a Carbon icon (ADR 0009), or null for none.
  icon: string | null;
  kidComment: string | null;
  // Server receive time, UTC epoch seconds.
  submittedAt: number;
  // Name of the parent who sent it for the kid (ADR 0013), or null when the kid sent it.
  submittedByName: string | null;
  // Which day or period the chore is for, from its occurrence (ADR 0014 amendment). The key is
  // a day (2026-11-26), a week (2026-W48), a month (2026-11) or "adhoc". `dueOn` is the last local
  // day of the period, or null for a one-time chore with no due date. A late send keeps the day
  // the chore was for, so this differs from `submittedAt` when a chore is completed late.
  periodKey: string;
  dueOn: string | null;
  // How many submissions for this same occurrence are already approved (0 for the first one).
  approvedCount: number;
  // How many submissions for this same occurrence are currently pending (including this one).
  pendingCount: number;
  // Server submit times (UTC epoch seconds, oldest first) of already-approved submissions for
  // this same occurrence, so a parent can spot accidental double-submits vs separate times of day.
  approvedTimes: number[];
}

// Raw column names as stored in the database (snake_case).
interface PendingSubmissionRow {
  id: number;
  occurrence_id: number;
  kid_id: number;
  kid_name: string;
  title: string;
  tier_label: string | null;
  value_cents: number;
  icon: string | null;
  kid_comment: string | null;
  submitted_at: number;
  by_name: string | null;
  period_key: string;
  due_on: string | null;
  pending_count: number;
  approved_times: string | null;
}

// Parses a SQLite GROUP_CONCAT list of epoch seconds into a sorted numeric array.
function parseEpochList(raw: string | null): number[] {
  if (!raw) return [];
  return raw
    .split(',')
    .map((part) => Number(part))
    .filter((n) => Number.isFinite(n))
    .sort((a, b) => a - b);
}

// A household has a handful of pending items. The cap only stops a runaway response.
const PENDING_LIST_LIMIT = 200;

/**
 * Lists the submissions waiting for review, oldest first, so nothing is left sitting at the
 * bottom. It uses the (status, submitted_at) index made for exactly this queue (migration 0003)
 * and the UNIQUE (occurrence_id, seq) index to look up sibling pending/approved entries for the
 * same chore and period without extra queries.
 * It is parent-only: the route behind it requires the parent role (ADR 0003).
 */
export async function listPendingSubmissions(db: D1Database): Promise<PendingSubmission[]> {
  const { results } = await db
    .prepare(
      `SELECT s.id, s.occurrence_id, s.kid_id, u.display_name AS kid_name, t.title,
              s.tier_label,
              COALESCE(s.requested_value_cents, a.value_cents, t.value_cents) AS value_cents, t.icon,
              s.kid_comment, s.submitted_at, p.display_name AS by_name,
              o.period_key, o.due_on,
              (SELECT COUNT(*) FROM chore_submissions x
               WHERE x.occurrence_id = s.occurrence_id AND x.status = 'pending') AS pending_count,
              (SELECT GROUP_CONCAT(x.submitted_at) FROM chore_submissions x
               WHERE x.occurrence_id = s.occurrence_id AND x.status = 'approved') AS approved_times
       FROM chore_submissions s
       JOIN users u ON u.id = s.kid_id
       LEFT JOIN users p ON p.id = s.submitted_by
       JOIN chore_occurrences o ON o.id = s.occurrence_id
       JOIN chore_assignments a ON a.id = o.assignment_id
       JOIN chore_templates t ON t.id = a.template_id
       WHERE s.status = 'pending'
       ORDER BY s.submitted_at, s.id LIMIT ${PENDING_LIST_LIMIT}`,
    )
    .all<PendingSubmissionRow>();
  return results.map((row) => {
    const approvedTimes = parseEpochList(row.approved_times);
    return {
      id: row.id,
      occurrenceId: row.occurrence_id,
      kidId: row.kid_id,
      kidName: row.kid_name,
      choreTitle: row.title,
      tierLabel: row.tier_label,
      valueCents: row.value_cents,
      icon: row.icon,
      kidComment: row.kid_comment,
      submittedAt: row.submitted_at,
      submittedByName: row.by_name,
      periodKey: row.period_key,
      dueOn: row.due_on,
      approvedCount: approvedTimes.length,
      pendingCount: row.pending_count,
      approvedTimes,
    };
  });
}

// Why a review did not go through, so the route can answer with the right status.
export type ReviewFailure = 'not_found' | 'not_pending';

// The outcome of approveSubmission.
export type ApproveResult =
  | { ok: true; kidId: number; centsAwarded: number; autoSavedCents: number }
  | { ok: false; reason: ReviewFailure };

// The outcome of rejectSubmission.
export type RejectResult = { ok: true } | { ok: false; reason: ReviewFailure };

// Finds out why an update touched no row: the submission does not exist, or it was already
// decided. Only used after a review changed nothing, so the answer is accurate.
async function whyNotReviewed(db: D1Database, id: number): Promise<ReviewFailure> {
  const row = await db
    .prepare('SELECT id FROM chore_submissions WHERE id = ?')
    .bind(id)
    .first<{ id: number }>();
  return row ? 'not_pending' : 'not_found';
}

/**
 * Approves one pending submission and pays the kid, all in ONE batch (invariant I4, ADR 0005).
 * D1 runs a batch as a single transaction, so either every step happens or none does.
 *
 * The steps:
 * 1. Mark the submission approved, but only if it is still pending. This is the guard: a second
 *    approve (a double tap, or two parents at once) changes no row and is answered as
 *    "not pending", so it can never pay twice. The template's value at this moment is copied
 *    into cents_awarded, so a later edit of the chore cannot change history.
 * 2. Write the ledger row (type chore, ref the submission). The UNIQUE (type, ref_type, ref_id)
 *    key is a second guard: even if step 1 somehow ran twice, a second row cannot exist. A $0
 *    chore writes no row, because the ledger refuses a zero amount and there is nothing to pay.
 * 3. Set the kid's cached balance to the ledger total (I1). Recomputing the total, instead of
 *    adding to it, keeps the cache correct even when step 2 did nothing.
 * 4. Mark the occurrence done once its approved submissions reach the cap. Below the cap it stays
 *    open, so the kid can do it again. A period that ends while some approvals exist is marked done
 *    instead of expired by refreshKidOccurrences, so a paid chore is never shown as missed. The
 *    same goes for a missed chore completed late (ADR 0014): approving it turns it from expired
 *    to done, even below the cap.
 *
 * @param reviewerId The approving parent. It is recorded on both rows.
 * @param comment An optional note for the kid, already trimmed and length-checked by the route.
 */
// Formats an audit trail note when a parent adjusts the approved payout (#27).
function formatAdjustedReviewComment(
  originalCents: number,
  approvedCents: number,
  comment: string | null,
): string | null {
  if (originalCents === approvedCents) return comment;
  const prefix = `Adjusted from $${(originalCents / 100).toFixed(2)} to $${(approvedCents / 100).toFixed(2)}`;
  const full = comment ? `${prefix} · ${comment}` : prefix;
  return full.slice(0, 500);
}

export async function approveSubmission(
  db: D1Database,
  input: {
    submissionId: number;
    reviewerId: number;
    comment: string | null;
    now: Date;
    /** Optional parent-adjusted payout in cents (#27). When omitted, uses the chore's current value. */
    adjustedCents?: number;
  },
): Promise<ApproveResult> {
  const { submissionId, reviewerId, adjustedCents } = input;
  const at = Math.floor(input.now.getTime() / 1000);
  const autoSaveRefId = `chore:${submissionId}`;

  let finalComment = input.comment;
  if (adjustedCents !== undefined) {
    const existing = await db
      .prepare(
        `SELECT s.status, COALESCE(s.requested_value_cents, a.value_cents, t.value_cents) AS default_cents
         FROM chore_submissions s
         JOIN chore_occurrences o ON o.id = s.occurrence_id
         JOIN chore_assignments a ON a.id = o.assignment_id
         JOIN chore_templates t ON t.id = a.template_id
         WHERE s.id = ?`,
      )
      .bind(submissionId)
      .first<{ status: string; default_cents: number }>();
    if (!existing) return { ok: false, reason: 'not_found' };
    if (existing.status !== 'pending') return { ok: false, reason: 'not_pending' };
    finalComment = formatAdjustedReviewComment(
      existing.default_cents,
      adjustedCents,
      input.comment,
    );
  }

  const updateSubmissionStmt =
    adjustedCents !== undefined
      ? db
          .prepare(
            `UPDATE chore_submissions
             SET status = 'approved', reviewed_by = ?, reviewed_at = ?, review_comment = ?,
                 cents_awarded = ?
             WHERE id = ? AND status = 'pending'`,
          )
          .bind(reviewerId, at, finalComment, adjustedCents, submissionId)
      : db
          .prepare(
            `UPDATE chore_submissions
             SET status = 'approved', reviewed_by = ?, reviewed_at = ?, review_comment = ?,
                 cents_awarded = COALESCE(
                   chore_submissions.requested_value_cents,
                   (SELECT COALESCE(a.value_cents, t.value_cents)
                    FROM chore_occurrences o
                    JOIN chore_assignments a ON a.id = o.assignment_id
                    JOIN chore_templates t ON t.id = a.template_id
                    WHERE o.id = chore_submissions.occurrence_id)
                 )
             WHERE id = ? AND status = 'pending'`,
          )
          .bind(reviewerId, at, finalComment, submissionId);

  const results = await db.batch([
    updateSubmissionStmt,
    db
      .prepare(
        `INSERT INTO point_ledger (kid_id, delta_cents, type, ref_type, ref_id, actor_id, created_at)
         SELECT kid_id, cents_awarded, 'chore', 'chore_submission', id, ?, ?
         FROM chore_submissions
         WHERE id = ? AND status = 'approved' AND cents_awarded > 0
         ON CONFLICT (type, ref_type, ref_id) DO NOTHING`,
      )
      .bind(reviewerId, at, submissionId),
    db
      .prepare(
        `UPDATE users
         SET balance_cents = (SELECT COALESCE(SUM(delta_cents), 0) FROM point_ledger
                              WHERE kid_id = users.id)
         WHERE id = (SELECT kid_id FROM chore_submissions WHERE id = ?)`,
      )
      .bind(submissionId),
    db
      .prepare(
        `UPDATE chore_occurrences SET status = 'done'
         WHERE id = (SELECT occurrence_id FROM chore_submissions WHERE id = ? AND status = 'approved')
           AND (status = 'expired'
                OR (status = 'open'
                    AND (SELECT COUNT(*) FROM chore_submissions s
                         WHERE s.occurrence_id = chore_occurrences.id AND s.status = 'approved')
                        >= (SELECT t.max_per_period FROM chore_assignments a
                            JOIN chore_templates t ON t.id = a.template_id
                            WHERE a.id = chore_occurrences.assignment_id)))`,
      )
      .bind(submissionId),
    // Atomic Auto-Save sweep (#28): fires in the same batch when the kid has an active Auto-Save
    // rule and available Spendable covers the sweep amount. Keyed by (kid_id, 'deposit', 'auto_save',
    // 'chore:<id>') so it can never run twice.
    db
      .prepare(
        `INSERT INTO savings_ledger
           (kid_id, delta_cents, type, ref_type, ref_id, actor_id, created_at)
         SELECT s.kid_id,
                CASE u.auto_save_mode
                  WHEN 'percent' THEN MIN(
                    MAX(0, u.balance_cents - u.reserved_cents),
                    (s.cents_awarded * u.auto_save_value) / 100
                  )
                  WHEN 'keep_spendable' THEN MIN(
                    MAX(0, u.balance_cents - u.reserved_cents),
                    MAX(0, (u.balance_cents - u.reserved_cents) - u.auto_save_value)
                  )
                  ELSE 0
                END,
                'deposit', ?, ?, ?, ?
         FROM chore_submissions s
         JOIN users u ON u.id = s.kid_id AND u.role = 'kid' AND u.active = 1
         WHERE s.id = ? AND s.status = 'approved' AND s.reviewed_at = ? AND s.cents_awarded > 0
           AND u.auto_save_mode <> 'off'
           AND (
             CASE u.auto_save_mode
               WHEN 'percent' THEN MIN(
                 MAX(0, u.balance_cents - u.reserved_cents),
                 (s.cents_awarded * u.auto_save_value) / 100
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
      .bind(SAVINGS_REF_AUTO_SAVE, autoSaveRefId, reviewerId, at, submissionId, at),
    db
      .prepare(
        `INSERT INTO point_ledger
           (kid_id, delta_cents, type, ref_type, ref_id, reason, note, actor_id, created_at)
         SELECT sl.kid_id, -sl.delta_cents, 'adjustment', ?, sl.id,
                'Auto-saved to Savings', NULL, sl.actor_id, sl.created_at
         FROM savings_ledger sl
         WHERE sl.kid_id = (SELECT kid_id FROM chore_submissions WHERE id = ?)
           AND sl.type = 'deposit' AND sl.ref_type = ? AND sl.ref_id = ?
         ON CONFLICT (type, ref_type, ref_id) DO NOTHING`,
      )
      .bind(SAVINGS_POINT_REF_DEPOSIT, submissionId, SAVINGS_REF_AUTO_SAVE, autoSaveRefId),
    db
      .prepare(
        `UPDATE users
         SET balance_cents = (SELECT COALESCE(SUM(delta_cents), 0) FROM point_ledger
                              WHERE kid_id = users.id),
             savings_cents = (SELECT COALESCE(SUM(delta_cents), 0) FROM savings_ledger
                              WHERE kid_id = users.id)
         WHERE id = (
           SELECT sl.kid_id FROM savings_ledger sl
           WHERE sl.kid_id = (SELECT kid_id FROM chore_submissions WHERE id = ?)
             AND sl.type = 'deposit' AND sl.ref_type = ? AND sl.ref_id = ?
         )`,
      )
      .bind(submissionId, SAVINGS_REF_AUTO_SAVE, autoSaveRefId),
    db
      .prepare(
        `SELECT s.kid_id, s.cents_awarded,
                COALESCE((SELECT sl.delta_cents FROM savings_ledger sl
                          WHERE sl.kid_id = s.kid_id AND sl.type = 'deposit'
                            AND sl.ref_type = ? AND sl.ref_id = ?), 0) AS auto_saved_cents
         FROM chore_submissions s WHERE s.id = ?`,
      )
      .bind(SAVINGS_REF_AUTO_SAVE, autoSaveRefId, submissionId),
  ]);

  const mark = results[0];
  if (!mark || mark.meta.changes === 0) {
    return { ok: false, reason: await whyNotReviewed(db, submissionId) };
  }
  const summary = (results[7]?.results?.[0] ?? null) as {
    kid_id: number;
    cents_awarded: number;
    auto_saved_cents: number;
  } | null;
  return {
    ok: true,
    kidId: summary?.kid_id ?? 0,
    centsAwarded: summary?.cents_awarded ?? 0,
    autoSavedCents: summary?.auto_saved_cents ?? 0,
  };
}

/**
 * Rejects one pending submission. Nothing is paid and nothing is deleted: the attempt stays as
 * history (spec 5.5), and its cap slot is freed so the kid can try again (spec 5.4). Like an
 * approval it only works on a pending row, so a decided submission cannot be flipped by a retry.
 */
export async function rejectSubmission(
  db: D1Database,
  input: { submissionId: number; reviewerId: number; comment: string | null; now: Date },
): Promise<RejectResult> {
  const result = await db
    .prepare(
      `UPDATE chore_submissions
       SET status = 'rejected', reviewed_by = ?, reviewed_at = ?, review_comment = ?
       WHERE id = ? AND status = 'pending'`,
    )
    .bind(
      input.reviewerId,
      Math.floor(input.now.getTime() / 1000),
      input.comment,
      input.submissionId,
    )
    .run();
  if (result.meta.changes === 0) {
    return { ok: false, reason: await whyNotReviewed(db, input.submissionId) };
  }
  return { ok: true };
}

// The outcome of withdrawSubmission.
export type WithdrawResult = { ok: true } | { ok: false; reason: ReviewFailure };

/**
 * Takes back a pending submission, for a kid who tapped by mistake (ADR 0014).
 *
 * Why it is stored as rejected with withdrawn_at set: a rejected row already frees its cap slot
 * and pays nothing, so every rule keeps working unchanged. withdrawn_at tells the screens it was
 * the kid's own take-back, not a parent's refusal, so they skip it when they show "the latest
 * attempt" and Review never lists it. The row stays as history (spec 5.5).
 *
 * Why the guard `status = 'pending'`: once a parent has decided, the kid cannot undo it. Two taps
 * on Undo, or Undo racing an approval, change at most one row, so a paid chore can never be taken
 * back. kid_id is in the lookup (ADR 0003), so a kid can only withdraw their own submission, and
 * a sibling's id looks like a made-up one.
 *
 * @param kidId Whose submission it must be. For a parent previewing a kid this is the kid's id.
 */
export async function withdrawSubmission(
  db: D1Database,
  input: { submissionId: number; kidId: number; now: Date },
): Promise<WithdrawResult> {
  const at = Math.floor(input.now.getTime() / 1000);
  const result = await db
    .prepare(
      `UPDATE chore_submissions
       SET status = 'rejected', withdrawn_at = ?
       WHERE id = ? AND kid_id = ? AND status = 'pending'`,
    )
    .bind(at, input.submissionId, input.kidId)
    .run();
  if (result.meta.changes > 0) return { ok: true };
  const row = await db
    .prepare('SELECT id FROM chore_submissions WHERE id = ? AND kid_id = ?')
    .bind(input.submissionId, input.kidId)
    .first<{ id: number }>();
  return { ok: false, reason: row ? 'not_pending' : 'not_found' };
}

// One thing on a kid's Home history: a chore still waiting for a parent, or one a parent decided
// on in the last 30 days (ADR 0016, ADR 0018).
export interface KidHomeItem {
  // The submission's id.
  id: number;
  status: 'pending' | 'approved' | 'rejected';
  choreTitle: string;
  tierLabel: string | null;
  valueCents: number;
  // Key of a Carbon icon (ADR 0009), or null for none.
  icon: string | null;
  // Which day or period the chore is for, same meaning as on PendingSubmission.
  periodKey: string;
  dueOn: string | null;
  // The parent's note on a decision, or null (always null while pending).
  reviewComment: string | null;
  // What the kid wrote when sending it, or null.
  kidComment: string | null;
  // Display name of the parent who decided it, or null while pending.
  reviewerName: string | null;
  // When it was sent, or decided once decided. UTC epoch seconds. Lets Home put chores and
  // purchases in one newest-first list (ADR 0019).
  at: number;
}

// Raw column names as stored in the database (snake_case).
interface KidHomeRow {
  id: number;
  status: 'pending' | 'approved' | 'rejected';
  title: string;
  tier_label: string | null;
  value_cents: number;
  icon: string | null;
  period_key: string;
  due_on: string | null;
  review_comment: string | null;
  kid_comment: string | null;
  reviewer_name: string | null;
  at: number;
}

// How far back the kid's Home history reaches: 30 days from the review (ADR 0018). Older decided
// chores are left out so the list stays short without any lazy loading.
const HOME_HISTORY_SECONDS = 30 * 24 * 60 * 60;

// The most items Home will list. At a few chores a day, 30 days is far below this; the cap only
// stops a runaway response.
const KID_HOME_LIMIT = 200;

/**
 * Lists the kid's Home history (ADR 0016, 0018): every submission still waiting for a parent,
 * plus approvals and refusals from the last 30 days. The screen pages the list in the browser.
 *
 * Why only the LATEST attempt counts for a refusal: if the kid sends the chore again after a
 * refusal, the old refusal is history and the new attempt (pending or approved) speaks for the
 * chore. This is the same "latest attempt" rule the chore list uses (lastSubmission), and it
 * ignores attempts the kid took back (withdrawn_at), which are not refusals (ADR 0014). An
 * approval is always shown: a chore that can be done twice a day has two approvals worth seeing.
 * Always filtered by kid_id (ADR 0003), so it can only ever return this kid's rows. Order: waiting
 * first (the kid is waiting on a parent), then everything decided, newest review first.
 */
export async function listKidHomeItems(
  db: D1Database,
  kidId: number,
  now: Date,
): Promise<KidHomeItem[]> {
  const since = Math.floor(now.getTime() / 1000) - HOME_HISTORY_SECONDS;
  const { results } = await db
    .prepare(
      `SELECT * FROM (
         SELECT s.id, s.status, t.title, s.tier_label,
                COALESCE(s.cents_awarded, s.requested_value_cents, a.value_cents, t.value_cents) AS value_cents,
                t.icon, o.period_key, o.due_on,
                s.review_comment, s.kid_comment, rv.display_name AS reviewer_name,
                s.submitted_at AS at
         FROM chore_submissions s
         LEFT JOIN users rv ON rv.id = s.reviewed_by
         JOIN chore_occurrences o ON o.id = s.occurrence_id
         JOIN chore_assignments a ON a.id = o.assignment_id
         JOIN chore_templates t ON t.id = a.template_id
         WHERE s.kid_id = ? AND s.status = 'pending' AND s.withdrawn_at IS NULL
         UNION ALL
         SELECT s.id, s.status, t.title, s.tier_label,
                COALESCE(s.cents_awarded, s.requested_value_cents, a.value_cents, t.value_cents) AS value_cents,
                t.icon, o.period_key, o.due_on,
                s.review_comment, s.kid_comment, rv.display_name AS reviewer_name,
                s.reviewed_at AS at
         FROM chore_submissions s
         LEFT JOIN users rv ON rv.id = s.reviewed_by
         JOIN chore_occurrences o ON o.id = s.occurrence_id
         JOIN chore_assignments a ON a.id = o.assignment_id
         JOIN chore_templates t ON t.id = a.template_id
         WHERE s.kid_id = ? AND s.reviewed_at >= ? AND s.withdrawn_at IS NULL
           AND (s.status = 'approved'
                OR (s.status = 'rejected'
                    AND s.seq = (SELECT MAX(x.seq) FROM chore_submissions x
                                 WHERE x.occurrence_id = s.occurrence_id
                                   AND x.withdrawn_at IS NULL)))
       )
       ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, at DESC, id DESC
       LIMIT ${KID_HOME_LIMIT}`,
    )
    .bind(kidId, kidId, since)
    .all<KidHomeRow>();
  return results.map((row) => ({
    id: row.id,
    status: row.status,
    choreTitle: row.title,
    tierLabel: row.tier_label,
    valueCents: row.value_cents,
    icon: row.icon,
    periodKey: row.period_key,
    dueOn: row.due_on,
    reviewComment: row.review_comment,
    kidComment: row.kid_comment,
    reviewerName: row.reviewer_name,
    at: row.at,
  }));
}

/**
 * Finds all distinct YYYY-MM-DD dates that have at least one pending chore submission waiting for
 * a parent's approval. Weekly and monthly chores map to each day of the lookback window (today and
 * the 30 days before it) inside their period; ad-hoc chores count as today.
 */
export async function listPendingChoreDates(
  db: D1Database,
  kidId: number,
  now: Date,
): Promise<string[]> {
  const { results } = await db
    .prepare(
      `SELECT DISTINCT o.period_key, a.kind
       FROM chore_submissions s
       JOIN chore_occurrences o ON o.id = s.occurrence_id
       JOIN chore_assignments a ON a.id = o.assignment_id
       WHERE s.kid_id = ? AND s.status = 'pending' AND s.withdrawn_at IS NULL AND a.archived = 0`,
    )
    .bind(kidId)
    .all<{ period_key: string; kind: 'recurring' | 'adhoc' }>();

  if (!results || results.length === 0) return [];

  const today = localDate(now);
  const dates = new Set<string>();

  for (const row of results) {
    if (row.kind === 'adhoc') {
      dates.add(today);
    } else if (/^\d{4}-\d{2}-\d{2}$/.test(row.period_key)) {
      dates.add(row.period_key);
    } else {
      for (let i = 0; i <= LOOKBACK_DAYS; i++) {
        const d = addDays(today, -i);
        if (periodKeysForDay(d).includes(row.period_key)) {
          dates.add(d);
        }
      }
    }
  }

  return Array.from(dates).sort();
}
