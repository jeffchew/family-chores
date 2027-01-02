// Read-only settled money audit log repository (getParentLedger, spec 5.8, ADR 0005). Permanent.
import {
  toAdjustmentCategory,
  toBonusRequestCategory,
  toChoreCategory,
  type AdjustmentCategory,
  type BonusRequestCategory,
  type ChoreCategory,
} from '../domain/categories';
import { formatChoreTitleWithTier } from '../domain/choreTiers';
import { rangeWindow, type HistoryRange } from '../domain/dateRange';
import {
  INVESTMENT_REF_BONUS,
  INVESTMENT_REF_BUY,
  INVESTMENT_REF_CANCEL,
  INVESTMENT_REF_PRINCIPAL,
  isInvestmentRefType,
} from '../domain/investments';
import {
  isSavingsPointTransferRefType,
  SAVINGS_POINT_REF_DEPOSIT,
  SAVINGS_POINT_REF_WITHDRAW,
} from '../domain/savings';
import {
  listActiveKids,
  matchesSearch,
  MAX_ROWS_PER_KID,
  type HistoryKidRef,
  type HistoryKind,
} from './history';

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
