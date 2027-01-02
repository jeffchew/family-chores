// Repository for the chore_occurrences table (migrations/0003_chores.sql). Permanent.
//
// Why a repository: ADR 0003 requires all SQL to live in src/worker/repositories, so routes
// never touch the database directly. An ESLint rule enforces this.
//
// Why this file exists: occurrences are created lazily (spec 5.3). There is no cron job. Instead,
// the first time a kid's chores are read, refreshKidOccurrences brings that kid's table up to
// date: it creates what the recurrence engine says should exist now, and expires what ran out
// of time. Running it again straight away changes nothing, so it is safe to call on every read.
import { toChoreCategory, type ChoreCategory } from '../domain/categories';
import { parseStoredChoreTiers, type ChoreTier } from '../domain/choreTiers';
import { listActiveKidAssignmentsForRefresh } from './choreAssignments';
import { localDate, occurrencesForDate, periodKeysForDay } from '../domain/recurrence';

/**
 * Brings one kid's occurrences up to date for the given moment.
 *
 * 1. Create: for every non-archived assignment of the kid, the recurrence engine says which
 *    occurrence should exist now. Each one is inserted with INSERT OR IGNORE. The
 *    (assignment_id, period_key) uniqueness turns a repeat into a no-op, which is what makes
 *    this idempotent and safe if two requests arrive at once.
 * 2. Expire: an open occurrence of a recurring chore whose last day has passed is marked
 *    expired (spec 5.3: missed chores lapse with no carryover). This is the same rule as
 *    isExpired in recurrence.ts, written as SQL so one statement handles every row. It applies
 *    even if the assignment has since been archived, so old open rows do not linger.
 *    An occurrence with a pending submission is left open: a parent must still be able to
 *    approve it, even if the kid finished on the last day and review happens later. One that
 *    has an approved submission becomes done instead of expired, because it was paid, not missed.
 *
 * Both steps go in one batch (atomic, and one D1 query against the Workers Free limit of 50).
 *
 * Looking back (ADR 0012): when `day` is an earlier local day, the occurrence for that day's
 * period is created instead of today's. A period that has already ended is inserted as expired,
 * because a missed chore lapses (spec 5.3) and nobody could have done it since. A period that is
 * still running (a weekly chore, viewed on an earlier day of this week) is inserted as open, the
 * same row today's refresh would create. Either way (assignment_id, period_key) keeps it
 * idempotent.
 *
 * @param kidId Whose occurrences to refresh. Other kids' rows are never touched (ADR 0003).
 * @param now The instant to plan for. Tests pass a fixed value, production passes the real time.
 * @param day The local day to generate for. Defaults to today.
 */
export async function refreshKidOccurrences(
  db: D1Database,
  kidId: number,
  now: Date,
  day?: string,
): Promise<void> {
  const createdAt = Math.floor(now.getTime() / 1000);
  const today = localDate(now);
  const target = day ?? today;

  // Archived assignments are skipped so they stop producing occurrences.
  const assignments = await listActiveKidAssignmentsForRefresh(db, kidId);

  const inserts = assignments.flatMap((assignment) =>
    // Ad-hoc chores belong to "today" only. On an earlier day they are not planned (ADR 0012).
    (target !== today && assignment.kind === 'adhoc'
      ? []
      : occurrencesForDate(assignment, target)
    ).map((planned) =>
      db
        .prepare(
          `INSERT OR IGNORE INTO chore_occurrences
             (assignment_id, kid_id, period_key, due_on, status, created_at)
           VALUES (?, ?, ?, ?, ?, ?)`,
        )
        .bind(
          assignment.id,
          kidId,
          planned.periodKey,
          planned.dueOn,
          // Dates are YYYY-MM-DD text, so comparing them as text compares them as dates.
          assignment.kind === 'recurring' && planned.dueOn !== null && planned.dueOn < today
            ? 'expired'
            : 'open',
          createdAt,
        ),
    ),
  );

  // Dates are YYYY-MM-DD text, so comparing them as text compares them as dates.
  const expire = db
    .prepare(
      `UPDATE chore_occurrences
       SET status = CASE
         WHEN EXISTS (SELECT 1 FROM chore_submissions s
                      WHERE s.occurrence_id = chore_occurrences.id AND s.status = 'approved')
         THEN 'done' ELSE 'expired' END
       WHERE kid_id = ?
         AND status = 'open'
         AND due_on IS NOT NULL
         AND due_on < ?
         AND EXISTS (
           SELECT 1 FROM chore_assignments a
           WHERE a.id = chore_occurrences.assignment_id AND a.kind = 'recurring'
         )
         AND NOT EXISTS (
           SELECT 1 FROM chore_submissions s
           WHERE s.occurrence_id = chore_occurrences.id AND s.status = 'pending'
         )`,
    )
    .bind(kidId, today);

  await db.batch([...inserts, expire]);
}

// Retention window for unsubmitted expired occurrences: strictly beyond the 30-day lookback window
// (ADR 0012), so pruning them never affects any visible screen or submission history.
const EXPIRED_OCCURRENCE_RETENTION_DAYS = 60;

/**
 * Opportunistically removes unsubmitted `status = 'expired'` occurrences older than 60 days so
 * `chore_occurrences` does not grow without bound. Occurrences with any submission are kept forever.
 */
export async function pruneOldExpiredOccurrences(db: D1Database, now: Date): Promise<void> {
  const cutoff = localDate(
    new Date(now.getTime() - EXPIRED_OCCURRENCE_RETENTION_DAYS * 86_400_000),
  );
  await db
    .prepare(
      `DELETE FROM chore_occurrences
       WHERE status = 'expired'
         AND due_on IS NOT NULL
         AND due_on < ?
         AND NOT EXISTS (
           SELECT 1 FROM chore_submissions s WHERE s.occurrence_id = chore_occurrences.id
         )`,
    )
    .bind(cutoff)
    .run();
}

// An open chore as a kid sees it: the occurrence plus what the kid needs to know about the
// template, and how many slots are left under the cap (spec 5.4).
export interface KidChore {
  id: number;
  title: string;
  description: string;
  valueCents: number;
  // Key of a Carbon icon (ADR 0009), or null for none.
  icon: string | null;
  // Preset category (ADR 0031), or null for uncategorized.
  category: ChoreCategory | null;
  // Require a non-empty note before submitting (Issue #31).
  requireNote: boolean;
  // Optional size/effort tiers replacing a single flat payout (Issue #31).
  tiers: ChoreTier[] | null;
  kind: 'recurring' | 'adhoc';
  // open (can be done), done (approved) or expired (missed). Past days show all three (ADR 0012).
  status: 'open' | 'expired' | 'done';
  periodKey: string;
  // Last local day of the period, or the optional due date of an ad-hoc chore.
  dueOn: string | null;
  // Cap position. Pending and approved submissions use a slot, rejected frees it.
  maxPerPeriod: number;
  used: number;
  remaining: number;
  // How many attempts are waiting for a parent, and how many were approved. They drive the
  // "Awaiting approval x2" and "Approved x1" tags on a chore that can be done more than once.
  pending: number;
  approved: number;
  // The newest pending attempt, which "Undo" takes back (ADR 0014), or null when none is pending.
  undoSubmissionId: number | null;
  // The kid's most recent attempt on this occurrence, or null if there is none. It drives the
  // states on screen: awaiting approval, approved, or refused with the parent's note (spec 5.5).
  // An attempt the kid took back is not counted: it is not a refusal (ADR 0014).
  lastSubmission: {
    status: 'pending' | 'approved' | 'rejected';
    reviewComment: string | null;
    // What the kid wrote when sending it, or null.
    kidComment: string | null;
  } | null;
}

// Raw column names as stored in the database (snake_case).
interface KidChoreRow {
  id: number;
  title: string;
  description: string;
  value_cents: number;
  icon: string | null;
  category: string | null;
  require_note: number;
  tiers_json: string | null;
  kind: 'recurring' | 'adhoc';
  status: 'open' | 'expired' | 'done';
  period_key: string;
  due_on: string | null;
  max_per_period: number;
  used: number;
  pending: number;
  approved: number;
  undo_id: number | null;
  last_status: 'pending' | 'approved' | 'rejected' | null;
  last_review_comment: string | null;
  last_kid_comment: string | null;
}

// Shared SELECT so list and get cannot drift apart. The cap count is the same rule as
// getCapStatus in choreSubmissions.ts, computed here so a list needs one query, not one per row.
const KID_CHORE_SELECT = `
  SELECT o.id, t.title, t.description, COALESCE(a.value_cents, t.value_cents) AS value_cents,
         t.icon, t.category, t.require_note, t.tiers_json, a.kind, o.status,
         o.period_key, o.due_on,
         t.max_per_period,
         (SELECT COUNT(*) FROM chore_submissions s
          WHERE s.occurrence_id = o.id AND s.status IN ('pending', 'approved')) AS used,
         (SELECT COUNT(*) FROM chore_submissions s
          WHERE s.occurrence_id = o.id AND s.status = 'pending') AS pending,
         (SELECT COUNT(*) FROM chore_submissions s
          WHERE s.occurrence_id = o.id AND s.status = 'approved') AS approved,
         (SELECT MAX(s.id) FROM chore_submissions s
          WHERE s.occurrence_id = o.id AND s.status = 'pending') AS undo_id,
         (SELECT s.status FROM chore_submissions s
          WHERE s.occurrence_id = o.id AND s.withdrawn_at IS NULL
          ORDER BY s.seq DESC LIMIT 1) AS last_status,
         (SELECT s.review_comment FROM chore_submissions s
          WHERE s.occurrence_id = o.id AND s.withdrawn_at IS NULL
          ORDER BY s.seq DESC LIMIT 1) AS last_review_comment,
         (SELECT s.kid_comment FROM chore_submissions s
          WHERE s.occurrence_id = o.id AND s.withdrawn_at IS NULL
          ORDER BY s.seq DESC LIMIT 1) AS last_kid_comment
  FROM chore_occurrences o
  JOIN chore_assignments a ON a.id = o.assignment_id
  JOIN chore_templates t ON t.id = a.template_id`;

// Maps a database row to the API shape.
function toKidChore(row: KidChoreRow): KidChore {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    valueCents: row.value_cents,
    icon: row.icon,
    category: toChoreCategory(row.category),
    requireNote: row.require_note === 1,
    tiers: parseStoredChoreTiers(row.tiers_json),
    kind: row.kind,
    status: row.status,
    periodKey: row.period_key,
    dueOn: row.due_on,
    maxPerPeriod: row.max_per_period,
    used: row.used,
    remaining: Math.max(0, row.max_per_period - row.used),
    pending: row.pending,
    approved: row.approved,
    undoSubmissionId: row.undo_id,
    lastSubmission: row.last_status
      ? {
          status: row.last_status,
          reviewComment: row.last_review_comment,
          kidComment: row.last_kid_comment,
        }
      : null,
  };
}

// A kid has a handful of open chores. The cap only stops a runaway response.
const KID_LIST_LIMIT = 200;

/**
 * Lists one kid's chores for today, soonest due first (ad-hoc chores with no due date last).
 * That is every open chore, plus chores finished and approved whose period is still running (or
 * an ad-hoc one approved in the last day), so the kid keeps seeing "Approved" instead of the
 * chore vanishing the moment a parent approves it (spec 5.5).
 * Always filtered by kid_id (ADR 0003), so it can only ever return this kid's rows. Call
 * refreshKidOccurrences first so the list is current.
 *
 * An archived assignment is hidden even if its occurrence was generated earlier. Why: archiving
 * a chore, or taking one kid off it, must take effect at once (ADR 0008). The row is kept, so
 * restoring the assignment brings the chore back.
 */
export async function listCurrentKidChores(
  db: D1Database,
  kidId: number,
  now: Date,
): Promise<KidChore[]> {
  const nowSec = Math.floor(now.getTime() / 1000);
  const today = localDate(now);
  const { results } = await db
    .prepare(
      `WITH candidate AS (
         SELECT id FROM chore_occurrences
         WHERE kid_id = ? AND status = 'open'
         UNION ALL
         SELECT id FROM chore_occurrences
         WHERE kid_id = ? AND status = 'done' AND due_on >= ?
         UNION ALL
         SELECT id FROM chore_occurrences
         WHERE kid_id = ? AND status = 'done' AND due_on IS NULL
           AND EXISTS (
             SELECT 1 FROM chore_submissions s
             WHERE s.occurrence_id = chore_occurrences.id AND s.reviewed_at >= ?
           )
       )
       ${KID_CHORE_SELECT}
       WHERE o.id IN (SELECT id FROM candidate) AND a.archived = 0
       ORDER BY o.due_on IS NULL, o.due_on, o.id LIMIT ${KID_LIST_LIMIT}`,
    )
    .bind(kidId, kidId, today, kidId, nowSec - 86400)
    .all<KidChoreRow>();
  return results.map(toKidChore);
}

/**
 * Lists what was on a past local day for one kid, in any status (ADR 0012): the chores whose
 * period contains that day. A daily chore matches by its date, a weekly chore by its ISO week and
 * a monthly chore by its month. Ad-hoc chores are left out, because they belong to today.
 * Archived assignments stay hidden, as on today's list (ADR 0008).
 *
 * Call refreshKidOccurrences with the same day first so the rows exist.
 */
export async function listKidChoresOnDay(
  db: D1Database,
  kidId: number,
  day: string,
): Promise<KidChore[]> {
  const keys = periodKeysForDay(day);
  const { results } = await db
    .prepare(
      `${KID_CHORE_SELECT}
       WHERE o.kid_id = ? AND a.archived = 0 AND a.kind = 'recurring'
         AND o.period_key IN (?, ?, ?)
       ORDER BY o.due_on, o.id LIMIT ${KID_LIST_LIMIT}`,
    )
    .bind(kidId, ...keys)
    .all<KidChoreRow>();
  return results.map(toKidChore);
}

/**
 * Finds one of this kid's occurrences by id, in any status. Null if it does not exist or is
 * not this kid's, so a sibling's id gives the same answer as a made-up one (ADR 0003).
 */
export async function getKidChore(
  db: D1Database,
  kidId: number,
  occurrenceId: number,
): Promise<KidChore | null> {
  const row = await db
    .prepare(`${KID_CHORE_SELECT} WHERE o.id = ? AND o.kid_id = ?`)
    .bind(occurrenceId, kidId)
    .first<KidChoreRow>();
  return row ? toKidChore(row) : null;
}
