// Read-only Investment & Savings Goals insights repository (ADR 0031, ADR 0034, ADR 0035, ADR 0041).
// Permanent.
import type { GoalConfidence, GoalStatus as GoalForecastStatus } from '../../shared/goalPlanner';
import { INVESTMENT_TERM_PRESETS } from '../domain/investments';
import { getGoalsForKids, type GoalKind, type GoalPurchase } from './goals';
import { listActiveKidsForInsights, type InsightsKidRef } from './insights';
import type { InvestmentStatus } from './investments';
import { evaluateKidSavings, SAVINGS_FAST_PATH_LIMIT, type RawSavingsRow } from './savings';

const MAX_ROWS_PER_KID = 2000;
const MAX_INVESTMENT_HISTORY_ROWS = 50;
export interface InvestmentDurationBreakdown {
  durationDays: number;
  label: string;
  activeCount: number;
  redeemedCount: number;
  cancelledCount: number;
  totalPrincipalCents: number;
  totalBonusPaidCents: number;
  pendingBonusCents: number;
}

export interface InvestmentInsightItem {
  id: number;
  kidId: number;
  kidName: string;
  kidAvatarVersion: number | null;
  principalCents: number;
  durationDays: number;
  bonusBps: number;
  bonusCents: number;
  maturityCents: number;
  status: InvestmentStatus;
  /** True for a parent-gifted Time Vault (ADR 0045). */
  isGift: boolean;
  giftNote: string | null;
  createdAt: number;
  maturesAt: number;
  resolvedAt: number | null;
  matured: boolean;
}

export interface KidInvestmentSplit {
  kidId: number;
  displayName: string;
  spendableCents: number;
  savingsCents: number;
  investingCents: number;
  activeCount: number;
}

/** A kid's active goal as the parent sees it: read-only, no planner inputs (ADR 0041). */
export interface ParentGoalSummary {
  id: number;
  kind: GoalKind;
  title: string;
  targetCents: number;
  targetDate: string;
  /** Savings plus Time Vaults, the money that counts toward the goal. */
  countedCents: number;
  savingsCents: number;
  vaultsCents: number;
  reached: boolean;
  status: GoalForecastStatus;
  /** Date the baseline plan reaches the target, or null when it never does. */
  projectedDate: string | null;
  /** Cents still missing on the target date at the baseline pace (0 unless behind). */
  gapCents: number;
  confidence: GoalConfidence;
  purchase: GoalPurchase;
  /** Reward goals only: false once the reward left the shop. Null for an amount goal. */
  rewardOffered: boolean | null;
}

/** One entry per scoped kid. `goal` is null when the kid has no active goal. */
export interface ParentGoalInsight {
  kidId: number;
  kidName: string;
  kidAvatarVersion: number | null;
  goal: ParentGoalSummary | null;
}

export interface ParentInvestmentInsights {
  kidId: number | null;
  kids: InsightsKidRef[];
  totals: {
    savingsCents: number;
    pendingSavingsInterestCents: number;
    totalSavingsInterestPaidCents: number;
    investingCents: number;
    activeCount: number;
    readyCount: number;
    pendingBonusCents: number;
    pendingPayoutCents: number;
    nextMaturityAt: number | null;
    totalBonusPaidCents: number;
    redeemedCount: number;
    cancelledCount: number;
    /** 0..100 integer percentage, or null when no Time Vaults have been resolved yet. */
    followThroughPct: number | null;
  };
  kidSplit: KidInvestmentSplit[];
  byDuration: InvestmentDurationBreakdown[];
  active: InvestmentInsightItem[];
  recentResolved: InvestmentInsightItem[];
  goals: ParentGoalInsight[];
}

export interface KidInvestmentInsights {
  totals: {
    spendableCents: number;
    savingsCents: number;
    pendingSavingsInterestCents: number;
    totalSavingsInterestEarnedCents: number;
    investingCents: number;
    activeCount: number;
    readyCount: number;
    nextMaturityAt: number | null;
    nextPayoutCents: number | null;
    totalBonusEarnedCents: number;
    redeemedCount: number;
    cancelledCount: number;
  };
  byDuration: InvestmentDurationBreakdown[];
  active: InvestmentInsightItem[];
  past: InvestmentInsightItem[];
}

interface RawInvestmentRow {
  id: number;
  kid_id: number;
  principal_cents: number;
  duration_days: number;
  bonus_bps: number;
  bonus_cents: number;
  maturity_cents: number;
  status: InvestmentStatus;
  is_gift: number;
  gift_note: string | null;
  created_at: number;
  matures_at: number;
  resolved_at: number | null;
}

/** Builds duration breakdown rows covering all fixed preset terms plus any historical durations. */
function buildDurationBreakdown(rows: readonly RawInvestmentRow[]): InvestmentDurationBreakdown[] {
  const map = new Map<number, InvestmentDurationBreakdown>();
  for (const preset of INVESTMENT_TERM_PRESETS) {
    map.set(preset.durationDays, {
      durationDays: preset.durationDays,
      label: preset.label,
      activeCount: 0,
      redeemedCount: 0,
      cancelledCount: 0,
      totalPrincipalCents: 0,
      totalBonusPaidCents: 0,
      pendingBonusCents: 0,
    });
  }

  for (const r of rows) {
    let entry = map.get(r.duration_days);
    if (!entry) {
      entry = {
        durationDays: r.duration_days,
        label: `${r.duration_days} days`,
        activeCount: 0,
        redeemedCount: 0,
        cancelledCount: 0,
        totalPrincipalCents: 0,
        totalBonusPaidCents: 0,
        pendingBonusCents: 0,
      };
      map.set(r.duration_days, entry);
    }
    entry.totalPrincipalCents += r.principal_cents;
    if (r.status === 'active') {
      entry.activeCount += 1;
      entry.pendingBonusCents += r.bonus_cents;
    } else if (r.status === 'redeemed') {
      entry.redeemedCount += 1;
      entry.totalBonusPaidCents += r.bonus_cents;
    } else {
      entry.cancelledCount += 1;
    }
  }

  return [...map.values()].sort((a, b) => a.durationDays - b.durationDays);
}

function toInvestmentInsightItem(
  r: RawInvestmentRow,
  kid: { displayName: string; avatarVersion: number | null },
  nowEpoch: number,
): InvestmentInsightItem {
  return {
    id: r.id,
    kidId: r.kid_id,
    kidName: kid.displayName,
    kidAvatarVersion: kid.avatarVersion,
    principalCents: r.principal_cents,
    durationDays: r.duration_days,
    bonusBps: r.bonus_bps,
    bonusCents: r.bonus_cents,
    maturityCents: r.maturity_cents,
    status: r.status,
    isGift: r.is_gift === 1,
    giftNote: r.gift_note,
    createdAt: r.created_at,
    maturesAt: r.matures_at,
    resolvedAt: r.resolved_at,
    matured: r.status === 'active' && r.matures_at <= nowEpoch,
  };
}

/**
 * Computes Parent Insights -> Investments tab analytics across all active kids or one kid
 * (ADR 0031, ADR 0034, ADR 0035). Uses strictly per-kid indexed queries against
 * investments_kid_status_matures and savings_ledger_kid_created.
 */
export async function getParentInvestmentInsights(
  db: D1Database,
  options: { kidId?: number; now?: Date },
): Promise<ParentInvestmentInsights> {
  const now = options.now ?? new Date();
  const nowEpoch = Math.floor(now.getTime() / 1000);
  const allKids = await listActiveKidsForInsights(db);
  const kidMap = new Map(allKids.map((k) => [k.id, k]));
  const scopedKids =
    options.kidId === undefined ? allKids : allKids.filter((k) => k.id === options.kidId);

  const allRows: RawInvestmentRow[] = [];
  let pendingSavingsInterestCents = 0;
  let totalSavingsInterestPaidCents = 0;

  if (scopedKids.length > 0) {
    const statements: D1PreparedStatement[] = [];
    for (const kid of scopedKids) {
      statements.push(
        db
          .prepare(
            `SELECT id, kid_id, principal_cents, duration_days, bonus_bps, bonus_cents,
                    maturity_cents, status, is_gift, gift_note, created_at, matures_at, resolved_at
             FROM investments
             WHERE kid_id = ?
             ORDER BY created_at DESC, id DESC
             LIMIT ${MAX_ROWS_PER_KID}`,
          )
          .bind(kid.id),
        db
          .prepare(
            `SELECT id, delta_cents, type, ref_type, ref_id, created_at
             FROM savings_ledger
             WHERE kid_id = ?
             ORDER BY created_at ASC, id ASC
             LIMIT ?`,
          )
          .bind(kid.id, SAVINGS_FAST_PATH_LIMIT),
      );
    }
    const results = await db.batch(statements);
    for (let i = 0; i < scopedKids.length; i += 1) {
      const kid = scopedKids[i]!;
      const invRows = (results[i * 2]?.results ?? []) as RawInvestmentRow[];
      const savRows = (results[i * 2 + 1]?.results ?? []) as RawSavingsRow[];
      allRows.push(...invRows);
      const { evaluated: evalRes } = await evaluateKidSavings(db, kid.id, now, savRows);
      pendingSavingsInterestCents +=
        evalRes.unclaimedInterestCents + evalRes.projectedInterestCents;
      totalSavingsInterestPaidCents += evalRes.lifetimeInterestCents;
    }
  }

  let investingCents = 0;
  let activeCount = 0;
  let readyCount = 0;
  let pendingBonusCents = 0;
  let pendingPayoutCents = 0;
  let nextMaturityAt: number | null = null;
  let totalBonusPaidCents = 0;
  let redeemedCount = 0;
  let cancelledCount = 0;

  const activeCountByKid = new Map<number, number>();
  const active: InvestmentInsightItem[] = [];
  const resolved: InvestmentInsightItem[] = [];

  for (const r of allRows) {
    const kid = kidMap.get(r.kid_id);
    if (!kid) continue;
    const item = toInvestmentInsightItem(r, kid, nowEpoch);
    if (r.status === 'active') {
      investingCents += r.principal_cents;
      activeCount += 1;
      pendingBonusCents += r.bonus_cents;
      pendingPayoutCents += r.maturity_cents;
      if (item.matured) readyCount += 1;
      if (nextMaturityAt === null || r.matures_at < nextMaturityAt) {
        nextMaturityAt = r.matures_at;
      }
      activeCountByKid.set(r.kid_id, (activeCountByKid.get(r.kid_id) ?? 0) + 1);
      active.push(item);
    } else if (r.status === 'redeemed') {
      redeemedCount += 1;
      totalBonusPaidCents += r.bonus_cents;
      resolved.push(item);
    } else {
      cancelledCount += 1;
      resolved.push(item);
    }
  }

  // Sort active ready-first then soonest maturity; resolved newest first.
  active.sort(
    (a, b) => Number(b.matured) - Number(a.matured) || a.maturesAt - b.maturesAt || a.id - b.id,
  );
  resolved.sort(
    (a, b) => (b.resolvedAt ?? b.createdAt) - (a.resolvedAt ?? a.createdAt) || b.id - a.id,
  );

  const resolvedTotal = redeemedCount + cancelledCount;
  const followThroughPct =
    resolvedTotal > 0 ? Math.round((redeemedCount / resolvedTotal) * 100) : null;

  const savingsCents = scopedKids.reduce((sum, k) => sum + k.savingsCents, 0);
  const kidSplit: KidInvestmentSplit[] = scopedKids.map((k) => ({
    kidId: k.id,
    displayName: k.displayName,
    spendableCents: k.balanceCents,
    savingsCents: k.savingsCents,
    investingCents: k.investingCents,
    activeCount: activeCountByKid.get(k.id) ?? 0,
  }));

  // Read-only goal per scoped kid (ADR 0041 step 7). Batched across all scoped kids in at most
  // 2 D1 round trips using the same planner math as the kid's own Goal screen.
  const goalsByKid = await getGoalsForKids(
    db,
    scopedKids.map((k) => k.id),
    now,
  );
  const goals: ParentGoalInsight[] = scopedKids.map((kid) => {
    const summary = goalsByKid.get(kid.id);
    return {
      kidId: kid.id,
      kidName: kid.displayName,
      kidAvatarVersion: kid.avatarVersion,
      goal: summary
        ? {
            id: summary.goal.id,
            kind: summary.goal.kind,
            title: summary.goal.title,
            targetCents: summary.goal.targetCents,
            targetDate: summary.goal.targetDate,
            countedCents: summary.countedCents,
            savingsCents: summary.savingsCents,
            vaultsCents: summary.vaultsCents,
            reached: summary.goal.reached,
            status: summary.forecast.status,
            projectedDate: summary.forecast.expected.projectedDate,
            gapCents: summary.forecast.gapCents,
            confidence: summary.forecast.confidence,
            purchase: summary.goal.purchase,
            rewardOffered: summary.goal.reward ? summary.goal.reward.offered : null,
          }
        : null,
    };
  });

  return {
    kidId: options.kidId ?? null,
    kids: allKids,
    totals: {
      savingsCents,
      pendingSavingsInterestCents,
      totalSavingsInterestPaidCents,
      investingCents,
      activeCount,
      readyCount,
      pendingBonusCents,
      pendingPayoutCents,
      nextMaturityAt,
      totalBonusPaidCents,
      redeemedCount,
      cancelledCount,
      followThroughPct,
    },
    kidSplit,
    byDuration: buildDurationBreakdown(allRows),
    active,
    recentResolved: resolved.slice(0, MAX_INVESTMENT_HISTORY_ROWS),
    goals,
  };
}

/**
 * Computes one kid's private "My progress -> Investments" tab summary (ADR 0003, ADR 0034, ADR 0035).
 * Strictly scoped to `kidId` and never touches sibling data.
 */
export async function getKidInvestmentInsights(
  db: D1Database,
  kidId: number,
  options?: { now?: Date },
): Promise<KidInvestmentInsights> {
  const now = options?.now ?? new Date();
  const nowEpoch = Math.floor(now.getTime() / 1000);

  const kidRow = await db
    .prepare(
      `SELECT u.id, u.display_name, a.updated_at AS avatar_version, u.balance_cents, u.savings_cents
       FROM users u
       LEFT JOIN user_avatars a ON a.user_id = u.id
       WHERE u.id = ? AND u.role = 'kid' AND u.active = 1`,
    )
    .bind(kidId)
    .first<{
      id: number;
      display_name: string;
      avatar_version: number | null;
      balance_cents: number;
      savings_cents: number;
    }>();

  if (!kidRow) {
    return {
      totals: {
        spendableCents: 0,
        savingsCents: 0,
        pendingSavingsInterestCents: 0,
        totalSavingsInterestEarnedCents: 0,
        investingCents: 0,
        activeCount: 0,
        readyCount: 0,
        nextMaturityAt: null,
        nextPayoutCents: null,
        totalBonusEarnedCents: 0,
        redeemedCount: 0,
        cancelledCount: 0,
      },
      byDuration: buildDurationBreakdown([]),
      active: [],
      past: [],
    };
  }

  const [invRes, savRes] = await db.batch([
    db
      .prepare(
        `SELECT id, kid_id, principal_cents, duration_days, bonus_bps, bonus_cents,
                maturity_cents, status, is_gift, gift_note, created_at, matures_at, resolved_at
         FROM investments
         WHERE kid_id = ?
         ORDER BY created_at DESC, id DESC
         LIMIT ${MAX_ROWS_PER_KID}`,
      )
      .bind(kidId),
    db
      .prepare(
        `SELECT id, delta_cents, type, ref_type, ref_id, created_at
         FROM savings_ledger
         WHERE kid_id = ?
         ORDER BY created_at ASC, id ASC
         LIMIT ?`,
      )
      .bind(kidId, SAVINGS_FAST_PATH_LIMIT),
  ]);

  const results = (invRes?.results ?? []) as RawInvestmentRow[];
  const savRows = (savRes?.results ?? []) as RawSavingsRow[];
  const { evaluated: savingsEval } = await evaluateKidSavings(db, kidId, now, savRows);

  const kidRef = { displayName: kidRow.display_name, avatarVersion: kidRow.avatar_version };
  let investingCents = 0;
  let activeCount = 0;
  let readyCount = 0;
  let totalBonusEarnedCents = 0;
  let redeemedCount = 0;
  let cancelledCount = 0;

  const active: InvestmentInsightItem[] = [];
  const past: InvestmentInsightItem[] = [];

  for (const r of results) {
    const item = toInvestmentInsightItem(r, kidRef, nowEpoch);
    if (r.status === 'active') {
      investingCents += r.principal_cents;
      activeCount += 1;
      if (item.matured) readyCount += 1;
      active.push(item);
    } else if (r.status === 'redeemed') {
      redeemedCount += 1;
      totalBonusEarnedCents += r.bonus_cents;
      past.push(item);
    } else {
      cancelledCount += 1;
      past.push(item);
    }
  }

  active.sort(
    (a, b) => Number(b.matured) - Number(a.matured) || a.maturesAt - b.maturesAt || a.id - b.id,
  );
  past.sort((a, b) => (b.resolvedAt ?? b.createdAt) - (a.resolvedAt ?? a.createdAt) || b.id - a.id);

  const next = active[0] ?? null;

  return {
    totals: {
      spendableCents: kidRow.balance_cents,
      savingsCents: kidRow.savings_cents,
      pendingSavingsInterestCents:
        savingsEval.unclaimedInterestCents + savingsEval.projectedInterestCents,
      totalSavingsInterestEarnedCents: savingsEval.lifetimeInterestCents,
      investingCents,
      activeCount,
      readyCount,
      nextMaturityAt: next ? next.maturesAt : null,
      nextPayoutCents: next ? next.maturityCents : null,
      totalBonusEarnedCents,
      redeemedCount,
      cancelledCount,
    },
    byDuration: buildDurationBreakdown(results),
    active,
    past: past.slice(0, MAX_INVESTMENT_HISTORY_ROWS),
  };
}
