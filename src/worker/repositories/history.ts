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
import { ADHOC_PERIOD_KEY } from '../domain/recurrence';
import { rangeDays, rangeWindow, type HistoryRange } from '../domain/dateRange';
export { rangeDays, rangeWindow, type HistoryRange };
export { getParentLedger, type ParentLedgerEntry, type ParentLedgerResult } from './ledger';

export type HistoryKind =
  'all' | 'chore' | 'reward' | 'adjustment' | 'transfer' | 'bonus' | 'investment';
export type ActivityStatus = 'all' | 'pending' | 'approved' | 'rejected';

// Hard safety cap per kid on open-ended windows (ADR 0002).
export const MAX_ROWS_PER_KID = 2000;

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

interface ActiveKidRow {
  id: number;
  display_name: string;
  avatar_version: number | null;
  balance_cents: number;
  reserved_cents: number;
}

/** Lists all active kids with balance, reserved amount, and avatar version. */
export async function listActiveKids(db: D1Database): Promise<HistoryKidRef[]> {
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
export function matchesSearch(needle: string, fields: (string | null | undefined)[]): boolean {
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
