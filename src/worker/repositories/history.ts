// Read-only parent history & ledger repository (spec 5.8, ADR 0005). Permanent.
//
// Why a dedicated repository: ADR 0003 keeps all SQL inside src/worker/repositories. Parents need
// two complementary views across all kids without switching into "View as kid":
// 1. Activity (`getParentActivity`): unified timeline of chores, rewards, adjustments, transfers,
//    and bonus requests — including pending and rejected items that never write to `point_ledger`.
// 2. Ledger (`getParentLedger`): settled money movements read directly from `point_ledger`, with
//    exact running balances when filtered to a single kid.
// Every query runs per kid against existing composite indexes with strict per-kid caps (ADR 0002).
import {
  toAdjustmentCategory,
  toBonusRequestCategory,
  toChoreCategory,
  type AdjustmentCategory,
  type BonusRequestCategory,
  type ChoreCategory,
} from '../domain/categories';
import { formatChoreTitleWithTier } from '../domain/choreTiers';
import {
  INVESTMENT_REF_BONUS,
  INVESTMENT_REF_BUY,
  INVESTMENT_REF_CANCEL,
  INVESTMENT_REF_PRINCIPAL,
  isInvestmentRefType,
} from '../domain/investments';
import { ADHOC_PERIOD_KEY, localDate } from '../domain/recurrence';
import {
  isSavingsPointTransferRefType,
  SAVINGS_POINT_REF_DEPOSIT,
  SAVINGS_POINT_REF_WITHDRAW,
} from '../domain/savings';
import { nyDayStartEpoch } from './chatQueries';

export type HistoryRange = '1' | 'yesterday' | '7' | '30' | '90' | 'all';
export type HistoryKind =
  'all' | 'chore' | 'reward' | 'adjustment' | 'transfer' | 'bonus' | 'investment';
export type ActivityStatus = 'all' | 'pending' | 'approved' | 'rejected';

// Hard safety cap per kid on open-ended windows (ADR 0002).
const MAX_ROWS_PER_KID = 2000;
const MS_PER_DAY = 86_400_000;

export interface HistoryKidRef {
  id: number;
  displayName: string;
  avatarVersion: number | null;
  balanceCents: number;
  reservedCents: number;
}

export interface ParentActivityItem {
  key: string;
  kind: Exclude<HistoryKind, 'all'>;
  id: number;
  kidId: number;
  kidName: string;
  kidAvatarVersion: number | null;
  title: string;
  /** Signed cents (+ earned / received, - spent / deducted / sent). */
  amountCents: number;
  icon: string | null;
  /** Set on reward rows so the UI can render the reward photo when attached (ADR 0044). */
  rewardId?: number | null;
  imageVersion?: number | null;
  status: Exclude<ActivityStatus, 'all'>;
  at: number;
  periodKey: string | null;
  dueOn: string | null;
  choreCategory: ChoreCategory | null;
  adjustmentCategory: AdjustmentCategory | null;
  bonusCategory: BonusRequestCategory | null;
  kidComment: string | null;
  reviewComment: string | null;
  reviewerName: string | null;
  actedByName: string | null;
  /** Set on transfers so the UI can show peer info cleanly. */
  transferDirection?: 'sent' | 'received' | 'between';
  otherKidName?: string;
}

export interface ParentActivityResult {
  range: HistoryRange;
  kidId: number | null;
  kids: HistoryKidRef[];
  total: number;
  truncated: boolean;
  items: ParentActivityItem[];
}

export interface ParentLedgerEntry {
  id: number;
  kidId: number;
  kidName: string;
  kidAvatarVersion: number | null;
  kind: Exclude<HistoryKind, 'all'>;
  ledgerType: 'chore' | 'redemption' | 'adjustment' | 'refund';
  refType: string;
  deltaCents: number;
  /** Exact running balance after this entry when filtered to a single kid; null for all kids. */
  balanceAfterCents: number | null;
  title: string;
  icon: string | null;
  /** Set on reward rows so the UI can render the reward photo when attached (ADR 0044). */
  rewardId?: number | null;
  imageVersion?: number | null;
  periodKey: string | null;
  dueOn: string | null;
  choreCategory: ChoreCategory | null;
  adjustmentCategory: AdjustmentCategory | null;
  bonusCategory: BonusRequestCategory | null;
  actorName: string;
  kidComment: string | null;
  note: string | null;
  createdAt: number;
}

export interface ParentLedgerResult {
  range: HistoryRange;
  kidId: number | null;
  kids: HistoryKidRef[];
  summary: {
    inCents: number;
    outCents: number;
    netCents: number;
    currentBalanceCents: number;
    reservedCents: number;
  };
  total: number;
  truncated: boolean;
  entries: ParentLedgerEntry[];
}

interface ActiveKidRow {
  id: number;
  display_name: string;
  avatar_version: number | null;
  balance_cents: number;
  reserved_cents: number;
}

/** Converts YYYY-MM-DD into days since 1970-01-01 (DST-free). */
function toDayNumber(ymd: string): number {
  const [y = 1970, m = 1, d = 1] = ymd.split('-').map(Number);
  return Date.UTC(y, m - 1, d) / MS_PER_DAY;
}

/** Converts days since 1970-01-01 back to YYYY-MM-DD. */
function fromDayNumber(dayNum: number): string {
  return new Date(dayNum * MS_PER_DAY).toISOString().slice(0, 10);
}

/** Shifts a YYYY-MM-DD string by whole calendar days. */
function shiftYmd(ymd: string, deltaDays: number): string {
  return fromDayNumber(toDayNumber(ymd) + deltaDays);
}

/**
 * Returns the UTC epoch `[startEpoch, endEpoch)` window in America/New_York calendar days, or
 * nulls when unbounded.
 * - `'1'` (Today): today 12:00:00 AM NY through tomorrow 12:00:00 AM NY (exclusive).
 * - `'yesterday'`: yesterday 12:00:00 AM NY through today 12:00:00 AM NY (exclusive).
 * - `'7'` / `'30'` / `'90'`: N calendar days including today starting at 12:00:00 AM NY.
 * - `'all'`: unbounded.
 */
export function rangeWindow(
  range: HistoryRange,
  now: Date,
): { startEpoch: number | null; endEpoch: number | null } {
  if (range === 'all') return { startEpoch: null, endEpoch: null };
  const today = localDate(now);
  if (range === '1') {
    return {
      startEpoch: nyDayStartEpoch(today),
      endEpoch: nyDayStartEpoch(shiftYmd(today, 1)),
    };
  }
  if (range === 'yesterday') {
    return {
      startEpoch: nyDayStartEpoch(shiftYmd(today, -1)),
      endEpoch: nyDayStartEpoch(today),
    };
  }
  const days = Number(range);
  const startDay = shiftYmd(today, -(days - 1));
  return { startEpoch: nyDayStartEpoch(startDay), endEpoch: null };
}

/**
 * The same window as `rangeWindow`, as household calendar days `[startDay, endDay)` (YYYY-MM-DD),
 * or nulls when unbounded. Used to match chores by the day they are for instead of when they were
 * sent or approved.
 */
export function rangeDays(
  range: HistoryRange,
  now: Date,
): { startDay: string | null; endDay: string | null } {
  if (range === 'all') return { startDay: null, endDay: null };
  const today = localDate(now);
  if (range === '1') return { startDay: today, endDay: shiftYmd(today, 1) };
  if (range === 'yesterday') return { startDay: shiftYmd(today, -1), endDay: today };
  return { startDay: shiftYmd(today, -(Number(range) - 1)), endDay: null };
}

/** Lists all active kids with balance, reserved amount, and avatar version. */
async function listActiveKids(db: D1Database): Promise<HistoryKidRef[]> {
  const { results } = await db
    .prepare(
      `SELECT u.id, u.display_name, u.balance_cents, u.reserved_cents, a.updated_at AS avatar_version
       FROM users u
       LEFT JOIN user_avatars a ON a.user_id = u.id
       WHERE u.role = 'kid' AND u.active = 1
       ORDER BY u.display_name COLLATE NOCASE`,
    )
    .all<ActiveKidRow>();
  return results.map((r) => ({
    id: r.id,
    displayName: r.display_name,
    avatarVersion: r.avatar_version,
    balanceCents: r.balance_cents,
    reservedCents: r.reserved_cents,
  }));
}

/** Case-insensitive substring match against any non-empty field. */
function matchesSearch(needle: string, fields: (string | null | undefined)[]): boolean {
  if (needle === '') return true;
  for (const field of fields) {
    if (field && field.toLowerCase().includes(needle)) return true;
  }
  return false;
}

/**
 * Returns a paginated household activity timeline across chores, rewards, adjustments, transfers,
 * and bonus requests, filterable by kid, timeframe, kind, status, and text search.
 */
export async function getParentActivity(
  db: D1Database,
  options: {
    range: HistoryRange;
    kidId?: number;
    kind?: HistoryKind;
    status?: ActivityStatus;
    q?: string;
    /**
     * When true, the range matches the day a chore is *for* (its period end) instead of when it
     * was sent or approved, and only chores are returned. A late send then lands on the day it
     * was meant for. Ad-hoc chores have no day, so they still match on their action time.
     */
    choreDay?: boolean;
    limit: number;
    offset: number;
    now?: Date;
  },
): Promise<ParentActivityResult> {
  const now = options.now ?? new Date();
  const kind = options.kind ?? 'all';
  const status = options.status ?? 'all';
  const needle = (options.q ?? '').trim().toLowerCase();
  const choreDay = options.choreDay === true;
  const { startEpoch, endEpoch } = rangeWindow(options.range, now);
  const { startDay, endDay } = rangeDays(options.range, now);

  const kids = await listActiveKids(db);
  const selectedKids =
    options.kidId !== undefined ? kids.filter((k) => k.id === options.kidId) : kids;

  if (selectedKids.length === 0) {
    return {
      range: options.range,
      kidId: options.kidId ?? null,
      kids,
      total: 0,
      truncated: false,
      items: [],
    };
  }

  const kidById = new Map(kids.map((k) => [k.id, k]));
  const items: ParentActivityItem[] = [];
  let truncated = false;

  const includeChores = kind === 'all' || kind === 'chore';
  const includeRewards = !choreDay && (kind === 'all' || kind === 'reward');
  const includeAdjustments =
    !choreDay &&
    (kind === 'all' || kind === 'adjustment') &&
    (status === 'all' || status === 'approved');
  const includeTransfers = !choreDay && (kind === 'all' || kind === 'transfer');
  const includeBonuses = !choreDay && (kind === 'all' || kind === 'bonus');
  const includeInvestments = !choreDay && (kind === 'all' || kind === 'investment');

  // Fetch per selected kid using composite indexes.
  for (const kid of selectedKids) {
    if (includeChores) {
      const clauses = ['s.kid_id = ?', 's.withdrawn_at IS NULL'];
      const params: (number | string)[] = [kid.id];
      if (status !== 'all') {
        clauses.push('s.status = ?');
        params.push(status);
      }
      if (choreDay) {
        // Dated chores match on the day they are for; ad-hoc chores have no day, so they match on
        // when they were sent or approved, like every other row.
        const dayParts: string[] = [];
        const dayParams: (number | string)[] = [];
        const actionParts: string[] = [];
        const actionParams: (number | string)[] = [];
        if (startDay !== null) {
          dayParts.push('o.due_on >= ?');
          dayParams.push(startDay);
        }
        if (endDay !== null) {
          dayParts.push('o.due_on < ?');
          dayParams.push(endDay);
        }
        if (startEpoch !== null) {
          actionParts.push('COALESCE(s.reviewed_at, s.submitted_at) >= ?');
          actionParams.push(startEpoch);
        }
        if (endEpoch !== null) {
          actionParts.push('COALESCE(s.reviewed_at, s.submitted_at) < ?');
          actionParams.push(endEpoch);
        }
        const dated = ['o.period_key <> ?', 'o.due_on IS NOT NULL', ...dayParts].join(' AND ');
        const adhoc = ['o.period_key = ?', ...actionParts].join(' AND ');
        clauses.push(`((${dated}) OR (${adhoc}))`);
        params.push(ADHOC_PERIOD_KEY, ...dayParams, ADHOC_PERIOD_KEY, ...actionParams);
      } else {
        if (startEpoch !== null) {
          clauses.push('COALESCE(s.reviewed_at, s.submitted_at) >= ?');
          params.push(startEpoch);
        }
        if (endEpoch !== null) {
          clauses.push('COALESCE(s.reviewed_at, s.submitted_at) < ?');
          params.push(endEpoch);
        }
      }
      params.push(MAX_ROWS_PER_KID + 1);

      const { results } = await db
        .prepare(
          `SELECT s.id, s.status, s.kid_comment, s.review_comment, s.cents_awarded,
                  s.submitted_at, s.reviewed_at, s.tier_label,
                  o.period_key, o.due_on,
                  t.title AS chore_title,
                  COALESCE(s.requested_value_cents, a.value_cents, t.value_cents) AS value_cents,
                  t.icon, t.category,
                  rev.display_name AS reviewer_name,
                  sub.display_name AS submitted_by_name
           FROM chore_submissions s
           JOIN chore_occurrences o ON o.id = s.occurrence_id
           JOIN chore_assignments a ON a.id = o.assignment_id
           JOIN chore_templates t ON t.id = a.template_id
           LEFT JOIN users rev ON rev.id = s.reviewed_by
           LEFT JOIN users sub ON sub.id = s.submitted_by
           WHERE ${clauses.join(' AND ')}
           ORDER BY s.submitted_at DESC, s.id DESC
           LIMIT ?`,
        )
        .bind(...params)
        .all<{
          id: number;
          status: 'pending' | 'approved' | 'rejected';
          kid_comment: string | null;
          review_comment: string | null;
          cents_awarded: number | null;
          submitted_at: number;
          reviewed_at: number | null;
          tier_label: string | null;
          period_key: string;
          due_on: string | null;
          chore_title: string;
          value_cents: number;
          icon: string | null;
          category: string | null;
          reviewer_name: string | null;
          submitted_by_name: string | null;
        }>();

      if (results.length > MAX_ROWS_PER_KID) truncated = true;
      for (const r of results.slice(0, MAX_ROWS_PER_KID)) {
        const at = r.reviewed_at ?? r.submitted_at;
        items.push({
          key: `chore-${r.id}`,
          kind: 'chore',
          id: r.id,
          kidId: kid.id,
          kidName: kid.displayName,
          kidAvatarVersion: kid.avatarVersion,
          title: formatChoreTitleWithTier(r.chore_title, r.tier_label),
          amountCents: r.cents_awarded ?? r.value_cents,
          icon: r.icon,
          status: r.status,
          at,
          periodKey: r.period_key,
          dueOn: r.due_on,
          choreCategory: toChoreCategory(r.category),
          adjustmentCategory: null,
          bonusCategory: null,
          kidComment: r.kid_comment,
          reviewComment: r.review_comment,
          reviewerName: r.reviewer_name,
          actedByName: r.submitted_by_name,
        });
      }
    }

    if (includeRewards) {
      const clauses = ['r.kid_id = ?', "r.status <> 'cancelled'"];
      const params: (number | string)[] = [kid.id];
      if (status !== 'all') {
        clauses.push('r.status = ?');
        params.push(status);
      }
      if (startEpoch !== null) {
        clauses.push('COALESCE(r.reviewed_at, r.requested_at) >= ?');
        params.push(startEpoch);
      }
      if (endEpoch !== null) {
        clauses.push('COALESCE(r.reviewed_at, r.requested_at) < ?');
        params.push(endEpoch);
      }
      params.push(MAX_ROWS_PER_KID + 1);

      const { results } = await db
        .prepare(
          `SELECT r.id, r.reward_id, r.status, r.cost_cents_snapshot, r.kid_comment, r.review_comment,
                  r.requested_at, r.reviewed_at,
                  rw.title AS reward_title, rw.icon, ri.updated_at AS image_version,
                  rev.display_name AS reviewer_name,
                  req.display_name AS requested_by_name
           FROM reward_redemptions r
           JOIN rewards rw ON rw.id = r.reward_id
           LEFT JOIN reward_images ri ON ri.reward_id = rw.id
           LEFT JOIN users rev ON rev.id = r.reviewed_by
           LEFT JOIN users req ON req.id = r.requested_by
           WHERE ${clauses.join(' AND ')}
           ORDER BY r.requested_at DESC, r.id DESC
           LIMIT ?`,
        )
        .bind(...params)
        .all<{
          id: number;
          reward_id: number;
          status: 'pending' | 'approved' | 'rejected';
          cost_cents_snapshot: number;
          kid_comment: string | null;
          review_comment: string | null;
          requested_at: number;
          reviewed_at: number | null;
          reward_title: string;
          icon: string | null;
          image_version: number | null;
          reviewer_name: string | null;
          requested_by_name: string | null;
        }>();

      if (results.length > MAX_ROWS_PER_KID) truncated = true;
      for (const r of results.slice(0, MAX_ROWS_PER_KID)) {
        const at = r.reviewed_at ?? r.requested_at;
        items.push({
          key: `reward-${r.id}`,
          kind: 'reward',
          id: r.id,
          kidId: kid.id,
          kidName: kid.displayName,
          kidAvatarVersion: kid.avatarVersion,
          title: r.reward_title,
          amountCents: -r.cost_cents_snapshot,
          icon: r.icon,
          rewardId: r.reward_id,
          imageVersion: r.image_version,
          status: r.status,
          at,
          periodKey: null,
          dueOn: null,
          choreCategory: null,
          adjustmentCategory: null,
          bonusCategory: null,
          kidComment: r.kid_comment,
          reviewComment: r.review_comment,
          reviewerName: r.reviewer_name,
          actedByName: r.requested_by_name,
        });
      }
    }

    if (includeAdjustments) {
      const clauses = ['a.kid_id = ?'];
      const params: (number | string)[] = [kid.id];
      if (startEpoch !== null) {
        clauses.push('a.created_at >= ?');
        params.push(startEpoch);
      }
      if (endEpoch !== null) {
        clauses.push('a.created_at < ?');
        params.push(endEpoch);
      }
      params.push(MAX_ROWS_PER_KID + 1);

      const { results } = await db
        .prepare(
          `SELECT a.id, a.delta_cents, a.reason, a.note, a.category, a.created_at,
                  u.display_name AS actor_name
           FROM adjustments a
           JOIN users u ON u.id = a.actor_id
           WHERE ${clauses.join(' AND ')}
           ORDER BY a.created_at DESC, a.id DESC
           LIMIT ?`,
        )
        .bind(...params)
        .all<{
          id: number;
          delta_cents: number;
          reason: string;
          note: string | null;
          category: string | null;
          created_at: number;
          actor_name: string;
        }>();

      if (results.length > MAX_ROWS_PER_KID) truncated = true;
      for (const r of results.slice(0, MAX_ROWS_PER_KID)) {
        items.push({
          key: `adjustment-${r.id}`,
          kind: 'adjustment',
          id: r.id,
          kidId: kid.id,
          kidName: kid.displayName,
          kidAvatarVersion: kid.avatarVersion,
          title: r.reason,
          amountCents: r.delta_cents,
          icon: null,
          status: 'approved',
          at: r.created_at,
          periodKey: null,
          dueOn: null,
          choreCategory: null,
          adjustmentCategory: toAdjustmentCategory(r.category),
          bonusCategory: null,
          kidComment: null,
          reviewComment: r.note,
          reviewerName: r.actor_name,
          actedByName: null,
        });
      }
    }

    if (includeBonuses) {
      const clauses = ['b.kid_id = ?', "b.status <> 'cancelled'"];
      const params: (number | string)[] = [kid.id];
      if (status !== 'all') {
        clauses.push('b.status = ?');
        params.push(status);
      }
      if (startEpoch !== null) {
        clauses.push('COALESCE(b.reviewed_at, b.requested_at) >= ?');
        params.push(startEpoch);
      }
      if (endEpoch !== null) {
        clauses.push('COALESCE(b.reviewed_at, b.requested_at) < ?');
        params.push(endEpoch);
      }
      params.push(MAX_ROWS_PER_KID + 1);

      const { results } = await db
        .prepare(
          `SELECT b.id, b.status, b.amount_cents, b.comment, b.category, b.review_comment,
                  b.requested_at, b.reviewed_at,
                  rev.display_name AS reviewer_name,
                  req.display_name AS requested_by_name
           FROM bonus_requests b
           LEFT JOIN users rev ON rev.id = b.reviewed_by
           LEFT JOIN users req ON req.id = b.requested_by
           WHERE ${clauses.join(' AND ')}
           ORDER BY b.requested_at DESC, b.id DESC
           LIMIT ?`,
        )
        .bind(...params)
        .all<{
          id: number;
          status: 'pending' | 'approved' | 'rejected';
          amount_cents: number;
          comment: string;
          category: string | null;
          review_comment: string | null;
          requested_at: number;
          reviewed_at: number | null;
          reviewer_name: string | null;
          requested_by_name: string | null;
        }>();

      if (results.length > MAX_ROWS_PER_KID) truncated = true;
      for (const r of results.slice(0, MAX_ROWS_PER_KID)) {
        const at = r.reviewed_at ?? r.requested_at;
        items.push({
          key: `bonus-${r.id}`,
          kind: 'bonus',
          id: r.id,
          kidId: kid.id,
          kidName: kid.displayName,
          kidAvatarVersion: kid.avatarVersion,
          title: 'Bonus request',
          amountCents: r.amount_cents,
          icon: null,
          status: r.status,
          at,
          periodKey: null,
          dueOn: null,
          choreCategory: null,
          adjustmentCategory: null,
          bonusCategory: toBonusRequestCategory(r.category),
          kidComment: r.comment,
          reviewComment: r.review_comment,
          reviewerName: r.reviewer_name,
          actedByName: r.requested_by_name,
        });
      }
    }

    if (includeTransfers) {
      // Sent transfers for this kid. In All-kids view we only read outgoing transfers per kid so
      // each sibling transfer appears once ("Ava → Ben") instead of twice.
      const sentClauses = ['t.from_kid_id = ?', "t.status <> 'cancelled'"];
      const sentParams: (number | string)[] = [kid.id];
      if (status !== 'all') {
        sentClauses.push('t.status = ?');
        sentParams.push(status);
      }
      if (startEpoch !== null) {
        sentClauses.push('COALESCE(t.reviewed_at, t.requested_at) >= ?');
        sentParams.push(startEpoch);
      }
      if (endEpoch !== null) {
        sentClauses.push('COALESCE(t.reviewed_at, t.requested_at) < ?');
        sentParams.push(endEpoch);
      }
      sentParams.push(MAX_ROWS_PER_KID + 1);

      const { results: sentRows } = await db
        .prepare(
          `SELECT t.id, t.from_kid_id, t.to_kid_id, t.amount_cents, t.status,
                  t.comment, t.review_comment, t.requested_at, t.reviewed_at,
                  to_u.display_name AS to_kid_name,
                  rev.display_name AS reviewer_name,
                  req.display_name AS requested_by_name
           FROM transfers t
           JOIN users to_u ON to_u.id = t.to_kid_id
           LEFT JOIN users rev ON rev.id = t.reviewed_by
           LEFT JOIN users req ON req.id = t.requested_by
           WHERE ${sentClauses.join(' AND ')}
           ORDER BY t.requested_at DESC, t.id DESC
           LIMIT ?`,
        )
        .bind(...sentParams)
        .all<{
          id: number;
          from_kid_id: number;
          to_kid_id: number;
          amount_cents: number;
          status: 'pending' | 'approved' | 'rejected';
          comment: string | null;
          review_comment: string | null;
          requested_at: number;
          reviewed_at: number | null;
          to_kid_name: string;
          reviewer_name: string | null;
          requested_by_name: string | null;
        }>();

      if (sentRows.length > MAX_ROWS_PER_KID) truncated = true;
      const singleKid = options.kidId !== undefined;
      for (const r of sentRows.slice(0, MAX_ROWS_PER_KID)) {
        const at = r.reviewed_at ?? r.requested_at;
        items.push({
          key: `transfer-${r.id}`,
          kind: 'transfer',
          id: r.id,
          kidId: kid.id,
          kidName: kid.displayName,
          kidAvatarVersion: kid.avatarVersion,
          title: singleKid ? `Sent to ${r.to_kid_name}` : `${kid.displayName} → ${r.to_kid_name}`,
          amountCents: singleKid ? -r.amount_cents : r.amount_cents,
          icon: null,
          status: r.status,
          at,
          periodKey: null,
          dueOn: null,
          choreCategory: null,
          adjustmentCategory: null,
          bonusCategory: null,
          kidComment: r.comment,
          reviewComment: r.review_comment,
          reviewerName: r.reviewer_name,
          actedByName: r.requested_by_name,
          transferDirection: singleKid ? 'sent' : 'between',
          otherKidName: r.to_kid_name,
        });
      }

      // When filtered to a single kid, also include approved incoming transfers so that kid's
      // activity timeline shows money received from a sibling.
      if (singleKid && (status === 'all' || status === 'approved')) {
        const recvClauses = ['t.to_kid_id = ?', "t.status = 'approved'"];
        const recvParams: (number | string)[] = [kid.id];
        if (startEpoch !== null) {
          recvClauses.push('COALESCE(t.reviewed_at, t.requested_at) >= ?');
          recvParams.push(startEpoch);
        }
        if (endEpoch !== null) {
          recvClauses.push('COALESCE(t.reviewed_at, t.requested_at) < ?');
          recvParams.push(endEpoch);
        }
        recvParams.push(MAX_ROWS_PER_KID + 1);

        const { results: recvRows } = await db
          .prepare(
            `SELECT t.id, t.from_kid_id, t.amount_cents, t.comment, t.review_comment,
                    t.requested_at, t.reviewed_at,
                    from_u.display_name AS from_kid_name,
                    rev.display_name AS reviewer_name,
                    req.display_name AS requested_by_name
             FROM transfers t
             JOIN users from_u ON from_u.id = t.from_kid_id
             LEFT JOIN users rev ON rev.id = t.reviewed_by
             LEFT JOIN users req ON req.id = t.requested_by
             WHERE ${recvClauses.join(' AND ')}
             ORDER BY t.reviewed_at DESC, t.id DESC
             LIMIT ?`,
          )
          .bind(...recvParams)
          .all<{
            id: number;
            from_kid_id: number;
            amount_cents: number;
            comment: string | null;
            review_comment: string | null;
            requested_at: number;
            reviewed_at: number | null;
            from_kid_name: string;
            reviewer_name: string | null;
            requested_by_name: string | null;
          }>();

        if (recvRows.length > MAX_ROWS_PER_KID) truncated = true;
        for (const r of recvRows.slice(0, MAX_ROWS_PER_KID)) {
          const sender = kidById.get(r.from_kid_id);
          const fromName = sender?.displayName ?? r.from_kid_name;
          const at = r.reviewed_at ?? r.requested_at;
          items.push({
            key: `transfer-in-${r.id}`,
            kind: 'transfer',
            id: r.id,
            kidId: kid.id,
            kidName: kid.displayName,
            kidAvatarVersion: kid.avatarVersion,
            title: `Received from ${fromName}`,
            amountCents: r.amount_cents,
            icon: null,
            status: 'approved',
            at,
            periodKey: null,
            dueOn: null,
            choreCategory: null,
            adjustmentCategory: null,
            bonusCategory: null,
            kidComment: r.comment,
            reviewComment: r.review_comment,
            reviewerName: r.reviewer_name,
            actedByName: r.requested_by_name,
            transferDirection: 'received',
            otherKidName: fromName,
          });
        }
      }
    }

    if (includeInvestments) {
      const clauses = ['inv.kid_id = ?'];
      const params: (number | string)[] = [kid.id];
      if (status === 'pending') {
        clauses.push("inv.status = 'active'");
      } else if (status === 'approved') {
        clauses.push("inv.status = 'redeemed'");
      } else if (status === 'rejected') {
        clauses.push("inv.status = 'cancelled'");
      }
      if (startEpoch !== null) {
        clauses.push('COALESCE(inv.resolved_at, inv.created_at) >= ?');
        params.push(startEpoch);
      }
      if (endEpoch !== null) {
        clauses.push('COALESCE(inv.resolved_at, inv.created_at) < ?');
        params.push(endEpoch);
      }
      params.push(MAX_ROWS_PER_KID + 1);

      const { results: invRows } = await db
        .prepare(
          `SELECT inv.id, inv.principal_cents, inv.duration_days, inv.bonus_cents,
                  inv.maturity_cents, inv.status, inv.funding_source, inv.payout_destination,
                  inv.is_gift, inv.gift_note,
                  inv.created_at, inv.matures_at, inv.resolved_at,
                  cr.display_name AS created_by_name,
                  rs.display_name AS resolved_by_name
           FROM investments inv
           JOIN users cr ON cr.id = inv.created_by
           LEFT JOIN users rs ON rs.id = inv.resolved_by
           WHERE ${clauses.join(' AND ')}
           ORDER BY COALESCE(inv.resolved_at, inv.created_at) DESC, inv.id DESC
           LIMIT ?`,
        )
        .bind(...params)
        .all<{
          id: number;
          principal_cents: number;
          duration_days: number;
          bonus_cents: number;
          maturity_cents: number;
          status: 'active' | 'redeemed' | 'cancelled';
          funding_source: 'spendable' | 'savings';
          payout_destination: 'spendable' | 'savings' | null;
          is_gift: number;
          gift_note: string | null;
          created_at: number;
          matures_at: number;
          resolved_at: number | null;
          created_by_name: string;
          resolved_by_name: string | null;
        }>();

      if (invRows.length > MAX_ROWS_PER_KID) truncated = true;
      for (const r of invRows.slice(0, MAX_ROWS_PER_KID)) {
        const mappedStatus: Exclude<ActivityStatus, 'all'> =
          r.status === 'active' ? 'pending' : r.status === 'redeemed' ? 'approved' : 'rejected';
        const isGift = r.is_gift === 1;
        const vaultLabel = isGift ? 'Time Vault gift' : 'Time Vault';
        const title =
          r.status === 'active'
            ? `${r.duration_days}-day ${vaultLabel}`
            : r.status === 'redeemed'
              ? `${r.duration_days}-day ${vaultLabel} redeemed`
              : `${r.duration_days}-day ${vaultLabel} cancelled`;
        // A gift is new money for the kid (ADR 0045), so an active gift shows as a credit.
        const amountCents =
          r.status === 'active'
            ? isGift
              ? r.principal_cents
              : -r.principal_cents
            : r.status === 'redeemed'
              ? r.bonus_cents
              : 0;
        const principalDollars = `$${(r.principal_cents / 100).toFixed(2)}`;
        const maturityDollars = `$${(r.maturity_cents / 100).toFixed(2)}`;
        const bonusDollars = `$${(r.bonus_cents / 100).toFixed(2)}`;
        const sourceSuffix = r.funding_source === 'savings' ? ' from Savings' : '';
        const destSuffix =
          r.payout_destination === 'savings'
            ? ' to Savings'
            : r.payout_destination === 'spendable'
              ? ' to Spendable'
              : '';
        const giftNoteSuffix = r.gift_note ? ` — “${r.gift_note}”` : '';
        const reviewComment =
          r.status === 'active'
            ? isGift
              ? `Gifted ${principalDollars} by ${r.created_by_name} → ${maturityDollars} at maturity (+${bonusDollars} bonus)${giftNoteSuffix}`
              : `Locked ${principalDollars}${sourceSuffix} → ${maturityDollars} (+${bonusDollars} bonus)`
            : r.status === 'redeemed'
              ? isGift
                ? `Redeemed ${principalDollars} gift + ${bonusDollars} bonus${destSuffix}${giftNoteSuffix}`
                : `Returned ${principalDollars} + ${bonusDollars} bonus${destSuffix}`
              : `Returned ${principalDollars} to Spendable; forfeited ${bonusDollars} bonus`;
        items.push({
          key: `investment-${r.id}`,
          kind: 'investment',
          id: r.id,
          kidId: kid.id,
          kidName: kid.displayName,
          kidAvatarVersion: kid.avatarVersion,
          title,
          amountCents,
          icon: null,
          status: mappedStatus,
          at: r.resolved_at ?? r.created_at,
          periodKey: null,
          dueOn: null,
          choreCategory: null,
          adjustmentCategory: null,
          bonusCategory: null,
          kidComment: null,
          reviewComment,
          reviewerName: r.resolved_by_name,
          actedByName: r.created_by_name,
        });
      }

      // Include settled Savings deposits, withdrawals, and interest claims under Investments.
      if (status === 'all' || status === 'approved') {
        const savClauses = ['s.kid_id = ?', "s.type IN ('deposit', 'withdraw', 'interest')"];
        const savParams: (number | string)[] = [kid.id];
        if (startEpoch !== null) {
          savClauses.push('s.created_at >= ?');
          savParams.push(startEpoch);
        }
        if (endEpoch !== null) {
          savClauses.push('s.created_at < ?');
          savParams.push(endEpoch);
        }
        savParams.push(MAX_ROWS_PER_KID + 1);

        const { results: savRows } = await db
          .prepare(
            `SELECT s.id, s.delta_cents, s.type, s.ref_id, s.created_at,
                    u.display_name AS actor_name
             FROM savings_ledger s
             JOIN users u ON u.id = s.actor_id
             WHERE ${savClauses.join(' AND ')}
             ORDER BY s.created_at DESC, s.id DESC
             LIMIT ?`,
          )
          .bind(...savParams)
          .all<{
            id: number;
            delta_cents: number;
            type: 'deposit' | 'withdraw' | 'interest';
            ref_id: string;
            created_at: number;
            actor_name: string;
          }>();

        if (savRows.length > MAX_ROWS_PER_KID) truncated = true;
        for (const r of savRows.slice(0, MAX_ROWS_PER_KID)) {
          const title =
            r.type === 'deposit'
              ? 'Moved to Savings'
              : r.type === 'withdraw'
                ? 'Moved from Savings'
                : 'Savings interest redeemed';
          const reviewComment =
            r.type === 'interest'
              ? `Weekly 1% interest for week of ${r.ref_id}`
              : r.type === 'deposit'
                ? 'Spendable → Savings'
                : 'Savings → Spendable';
          items.push({
            key: `savings-${r.id}`,
            kind: 'investment',
            id: r.id,
            kidId: kid.id,
            kidName: kid.displayName,
            kidAvatarVersion: kid.avatarVersion,
            title,
            amountCents: r.delta_cents,
            icon: null,
            status: 'approved',
            at: r.created_at,
            periodKey: null,
            dueOn: null,
            choreCategory: null,
            adjustmentCategory: null,
            bonusCategory: null,
            kidComment: null,
            reviewComment,
            reviewerName: null,
            actedByName: r.actor_name,
          });
        }
      }
    }
  }

  const filtered =
    needle === ''
      ? items
      : items.filter((item) =>
          matchesSearch(needle, [
            item.title,
            item.kidName,
            item.otherKidName,
            item.kidComment,
            item.reviewComment,
            item.reviewerName,
            item.actedByName,
          ]),
        );

  // In chore-day mode newest chore day first, with the action time breaking ties. Ad-hoc chores
  // have no day and sort after dated ones.
  const choreDaySort = (item: ParentActivityItem): string =>
    item.periodKey === ADHOC_PERIOD_KEY ? '' : (item.dueOn ?? '');
  filtered.sort(
    (a, b) =>
      (choreDay ? choreDaySort(b).localeCompare(choreDaySort(a)) : 0) ||
      b.at - a.at ||
      b.id - a.id ||
      a.key.localeCompare(b.key),
  );

  return {
    range: options.range,
    kidId: options.kidId ?? null,
    kids,
    total: filtered.length,
    truncated,
    items: filtered.slice(options.offset, options.offset + options.limit),
  };
}

/** Classifies a point_ledger row into the parent UI's semantic kinds. */
function ledgerKind(
  type: 'chore' | 'redemption' | 'adjustment' | 'refund',
  refType: string,
): Exclude<HistoryKind, 'all'> {
  if (type === 'chore') return 'chore';
  if (type === 'redemption') return 'reward';
  if (refType === 'transfer_out' || refType === 'transfer_in') return 'transfer';
  if (refType === 'bonus_request') return 'bonus';
  if (isInvestmentRefType(refType) || isSavingsPointTransferRefType(refType)) return 'investment';
  return 'adjustment';
}

interface EnrichedLedgerRow {
  id: number;
  kid_id: number;
  delta_cents: number;
  type: 'chore' | 'redemption' | 'adjustment' | 'refund';
  ref_type: string;
  ref_id: number;
  reason: string | null;
  note: string | null;
  created_at: number;
  actor_name: string;
  chore_title: string | null;
  chore_tier_label: string | null;
  chore_icon: string | null;
  chore_category: string | null;
  chore_period_key: string | null;
  chore_due_on: string | null;
  chore_kid_comment: string | null;
  chore_review_comment: string | null;
  reward_id: number | null;
  reward_title: string | null;
  reward_icon: string | null;
  reward_image_version: number | null;
  reward_kid_comment: string | null;
  reward_review_comment: string | null;
  adjustment_category: string | null;
  bonus_comment: string | null;
  bonus_category: string | null;
  bonus_review_comment: string | null;
  transfer_comment: string | null;
  transfer_review_comment: string | null;
  transfer_from_name: string | null;
  transfer_to_name: string | null;
}

/** Maps a joined point_ledger row into a ParentLedgerEntry. */
function toLedgerEntry(
  r: EnrichedLedgerRow,
  kid: HistoryKidRef,
  balanceAfterCents: number | null,
): ParentLedgerEntry {
  const kind = ledgerKind(r.type, r.ref_type);
  let title = r.reason ?? 'Money movement';
  let icon: string | null = null;
  let kidComment: string | null = null;
  let note: string | null = r.note;

  if (kind === 'chore') {
    title = formatChoreTitleWithTier(r.chore_title ?? 'Chore', r.chore_tier_label);
    icon = r.chore_icon;
    kidComment = r.chore_kid_comment;
    note = r.chore_review_comment ?? r.note;
  } else if (kind === 'reward') {
    title = r.reward_title ?? 'Reward';
    icon = r.reward_icon;
    kidComment = r.reward_kid_comment;
    note = r.reward_review_comment ?? r.note;
  } else if (kind === 'transfer') {
    if (r.ref_type === 'transfer_out') {
      title = r.transfer_to_name ? `Sent to ${r.transfer_to_name}` : (r.reason ?? 'Transfer sent');
    } else {
      title = r.transfer_from_name
        ? `Received from ${r.transfer_from_name}`
        : (r.reason ?? 'Transfer received');
    }
    kidComment = r.transfer_comment;
    note = r.transfer_review_comment ?? r.note;
  } else if (kind === 'bonus') {
    title = 'Bonus request';
    kidComment = r.bonus_comment ?? r.note;
    note = r.bonus_review_comment;
  } else if (kind === 'investment') {
    if (r.ref_type === INVESTMENT_REF_BUY) title = 'Time Vault opened';
    else if (r.ref_type === INVESTMENT_REF_CANCEL) title = 'Time Vault cancelled';
    else if (r.ref_type === INVESTMENT_REF_PRINCIPAL) title = 'Time Vault matured (principal)';
    else if (r.ref_type === INVESTMENT_REF_BONUS) title = 'Time Vault bonus';
    else if (r.ref_type === SAVINGS_POINT_REF_DEPOSIT) title = 'Moved to Savings';
    else if (r.ref_type === SAVINGS_POINT_REF_WITHDRAW) title = 'Moved from Savings';
    else title = r.reason ?? 'Time Vault';
    note = r.note;
  } else {
    title = r.reason ?? (r.type === 'refund' ? 'Refund' : 'Adjustment');
    note = r.note;
  }

  return {
    id: r.id,
    kidId: kid.id,
    kidName: kid.displayName,
    kidAvatarVersion: kid.avatarVersion,
    kind,
    ledgerType: r.type,
    refType: r.ref_type,
    deltaCents: r.delta_cents,
    balanceAfterCents,
    title,
    icon,
    ...(kind === 'reward' ? { rewardId: r.reward_id, imageVersion: r.reward_image_version } : {}),
    periodKey: kind === 'chore' ? r.chore_period_key : null,
    dueOn: kind === 'chore' ? r.chore_due_on : null,
    choreCategory: kind === 'chore' ? toChoreCategory(r.chore_category) : null,
    adjustmentCategory: kind === 'adjustment' ? toAdjustmentCategory(r.adjustment_category) : null,
    bonusCategory: kind === 'bonus' ? toBonusRequestCategory(r.bonus_category) : null,
    actorName: r.actor_name,
    kidComment,
    note,
    createdAt: r.created_at,
  };
}

/**
 * Returns the settled money audit log directly from `point_ledger`, newest first, with running
 * balance computed backwards from `users.balance_cents` when filtered to a single kid.
 */
export async function getParentLedger(
  db: D1Database,
  options: {
    range: HistoryRange;
    kidId?: number;
    kind?: HistoryKind;
    q?: string;
    limit: number;
    offset: number;
    now?: Date;
  },
): Promise<ParentLedgerResult> {
  const now = options.now ?? new Date();
  const kind = options.kind ?? 'all';
  const needle = (options.q ?? '').trim().toLowerCase();
  const { startEpoch, endEpoch } = rangeWindow(options.range, now);

  const kids = await listActiveKids(db);
  const selectedKids =
    options.kidId !== undefined ? kids.filter((k) => k.id === options.kidId) : kids;

  const currentBalanceCents = selectedKids.reduce((sum, k) => sum + k.balanceCents, 0);
  const reservedCents = selectedKids.reduce((sum, k) => sum + k.reservedCents, 0);

  if (selectedKids.length === 0) {
    return {
      range: options.range,
      kidId: options.kidId ?? null,
      kids,
      summary: {
        inCents: 0,
        outCents: 0,
        netCents: 0,
        currentBalanceCents: 0,
        reservedCents: 0,
      },
      total: 0,
      truncated: false,
      entries: [],
    };
  }

  const singleKid = options.kidId !== undefined;
  const allEntries: ParentLedgerEntry[] = [];
  let truncated = false;

  if (selectedKids.length > 0) {
    const needsAfterDelta = singleKid && endEpoch !== null;
    const statements: D1PreparedStatement[] = selectedKids.map((kid) => {
      const clauses = ['l.kid_id = ?'];
      const params: (number | string)[] = [kid.id];
      if (startEpoch !== null) {
        clauses.push('l.created_at >= ?');
        params.push(startEpoch);
      }
      if (endEpoch !== null) {
        clauses.push('l.created_at < ?');
        params.push(endEpoch);
      }
      params.push(MAX_ROWS_PER_KID + 1);
      return db
        .prepare(
          `SELECT l.id, l.kid_id, l.delta_cents, l.type, l.ref_type, l.ref_id,
                  l.reason, l.note, l.created_at,
                  actor.display_name AS actor_name,
                  ct.title AS chore_title, cs.tier_label AS chore_tier_label,
                  ct.icon AS chore_icon, ct.category AS chore_category,
                  co.period_key AS chore_period_key, co.due_on AS chore_due_on,
                  cs.kid_comment AS chore_kid_comment, cs.review_comment AS chore_review_comment,
                  rr.reward_id AS reward_id, rw.title AS reward_title, rw.icon AS reward_icon,
                  ri.updated_at AS reward_image_version,
                  rr.kid_comment AS reward_kid_comment, rr.review_comment AS reward_review_comment,
                  adj.category AS adjustment_category,
                  br.comment AS bonus_comment, br.category AS bonus_category,
                  br.review_comment AS bonus_review_comment,
                  tr.comment AS transfer_comment, tr.review_comment AS transfer_review_comment,
                  tf.display_name AS transfer_from_name, tt.display_name AS transfer_to_name
           FROM point_ledger l
           JOIN users actor ON actor.id = l.actor_id
           LEFT JOIN chore_submissions cs
             ON l.ref_type = 'chore_submission' AND cs.id = l.ref_id
           LEFT JOIN chore_occurrences co ON co.id = cs.occurrence_id
           LEFT JOIN chore_assignments ca ON ca.id = co.assignment_id
           LEFT JOIN chore_templates ct ON ct.id = ca.template_id
           LEFT JOIN reward_redemptions rr
             ON l.ref_type = 'reward_redemption' AND rr.id = l.ref_id
           LEFT JOIN rewards rw ON rw.id = rr.reward_id
           LEFT JOIN reward_images ri ON ri.reward_id = rw.id
           LEFT JOIN adjustments adj
             ON l.ref_type = 'adjustment' AND adj.id = l.ref_id
           LEFT JOIN bonus_requests br
             ON l.ref_type = 'bonus_request' AND br.id = l.ref_id
           LEFT JOIN transfers tr
             ON l.ref_type IN ('transfer_out', 'transfer_in') AND tr.id = l.ref_id
           LEFT JOIN users tf ON tf.id = tr.from_kid_id
           LEFT JOIN users tt ON tt.id = tr.to_kid_id
           WHERE ${clauses.join(' AND ')}
           ORDER BY l.created_at DESC, l.id DESC
           LIMIT ?`,
        )
        .bind(...params);
    });
    if (needsAfterDelta && selectedKids[0]) {
      statements.push(
        db
          .prepare(
            `SELECT COALESCE(SUM(delta_cents), 0) AS after_delta
             FROM point_ledger
             WHERE kid_id = ? AND created_at >= ?`,
          )
          .bind(selectedKids[0].id, endEpoch),
      );
    }

    const batchResults = await db.batch(statements);
    const afterDelta = needsAfterDelta
      ? ((batchResults[selectedKids.length]?.results?.[0] as { after_delta: number } | undefined)
          ?.after_delta ?? 0)
      : 0;

    for (let i = 0; i < selectedKids.length; i += 1) {
      const kid = selectedKids[i]!;
      const results = (batchResults[i]?.results ?? []) as EnrichedLedgerRow[];
      if (results.length > MAX_ROWS_PER_KID) truncated = true;
      // Walk newest-first from the kid's balance at the end of the window (invariant I1) so every
      // row in this kid's ledger slice carries its exact balance after that transaction, even when
      // filtered or viewing a past window like Yesterday.
      let runningBalance = kid.balanceCents - (needsAfterDelta ? afterDelta : 0);
      for (const r of results.slice(0, MAX_ROWS_PER_KID)) {
        const balanceAfter = singleKid ? runningBalance : null;
        runningBalance -= r.delta_cents;
        allEntries.push(toLedgerEntry(r, kid, balanceAfter));
      }
    }
  }

  const filtered = allEntries.filter((entry) => {
    if (kind !== 'all' && entry.kind !== kind) return false;
    if (
      needle !== '' &&
      !matchesSearch(needle, [
        entry.title,
        entry.kidName,
        entry.actorName,
        entry.kidComment,
        entry.note,
      ])
    ) {
      return false;
    }
    return true;
  });

  filtered.sort((a, b) => b.createdAt - a.createdAt || b.id - a.id);

  let inCents = 0;
  let outCents = 0;
  for (const e of filtered) {
    if (e.deltaCents > 0) inCents += e.deltaCents;
    else outCents += -e.deltaCents;
  }

  return {
    range: options.range,
    kidId: options.kidId ?? null,
    kids,
    summary: {
      inCents,
      outCents,
      netCents: inCents - outCents,
      currentBalanceCents,
      reservedCents,
    },
    total: filtered.length,
    truncated,
    entries: filtered.slice(options.offset, options.offset + options.limit),
  };
}
