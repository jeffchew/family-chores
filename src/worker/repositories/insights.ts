// Read-only analytics repository for Parent Insights and Kid "My progress" (ADR 0031). Permanent.
//
// Why a dedicated repository: ADR 0003 keeps all SQL inside src/worker/repositories and enforces
// sibling isolation on the server. Every query runs per active kid_id against existing composite
// indexes (`point_ledger_kid_created`, `chore_submissions_kid_submitted`,
// `reward_redemptions_kid_requested`, `adjustments_kid_created`) with strict row caps so neither
// view can trigger a table scan or exceed the $0/month D1 free-tier budget (ADR 0002).
import { toAdjustmentCategory, toChoreCategory, type ChoreCategory } from '../domain/categories';
import type { GoalConfidence, GoalStatus as GoalForecastStatus } from '../domain/goalPlanner';
import { INVESTMENT_TERM_PRESETS, isInvestmentPrincipalRefType } from '../domain/investments';
import { localDate } from '../domain/recurrence';
import { isSavingsPointTransferRefType } from '../domain/savings';
import { nyDayStartEpoch } from './chatQueries';
import { getGoalsForKids, type GoalKind, type GoalPurchase } from './goals';
import { getInvestingTotalsByKid, type InvestmentStatus } from './investments';
import { evaluateKidSavings, SAVINGS_FAST_PATH_LIMIT, type RawSavingsRow } from './savings';

export type ParentInsightsRange = '1' | 'yesterday' | '7' | '30' | '90' | 'all';
export type KidInsightsRange = '7' | '30' | '90';
export type InsightsBucketUnit = 'day' | 'week';

// Hard safety cap per kid on open-ended windows (ADR 0002).
const MAX_ROWS_PER_KID = 2000;
const MAX_STREAK_ROWS = 1000;
const MAX_INVESTMENT_HISTORY_ROWS = 50;
const MS_PER_DAY = 86_400_000;

export interface InsightsKidRef {
  id: number;
  displayName: string;
  avatarVersion: number | null;
  balanceCents: number;
  reservedCents: number;
  savingsCents: number;
  investingCents: number;
}

export interface CashFlowBucket {
  key: string;
  earnedCents: number;
  spentCents: number;
  netCents: number;
}

export interface BalanceSeries {
  kidId: number;
  displayName: string;
  /** End-of-bucket net worth (spendable + savings + active Time Vaults) in cents. */
  balancesCents: number[];
}

export interface CategoryBreakdownItem {
  category: ChoreCategory | 'uncategorized';
  count: number;
  earnedCents: number;
}

export interface TopChoreItem {
  templateId: number;
  title: string;
  category: ChoreCategory | null;
  count: number;
  earnedCents: number;
}

export type SpendingKind =
  'reward' | 'purchase' | 'consequence' | 'correction' | 'transfer' | 'other';

export interface SpendingBreakdownItem {
  key: string;
  label: string;
  kind: SpendingKind;
  count: number;
  spentCents: number;
}

export interface ParentInsightsOverview {
  range: ParentInsightsRange;
  kidId: number | null;
  bucketUnit: InsightsBucketUnit;
  kids: InsightsKidRef[];
  totals: {
    earnedCents: number;
    spentCents: number;
    netCents: number;
    choresDone: number;
    currentBalanceCents: number;
    savingsCents: number;
    investingCents: number;
  };
  cashFlow: CashFlowBucket[];
  balanceSeries: BalanceSeries[];
  choresByCategory: CategoryBreakdownItem[];
  topChores: TopChoreItem[];
  topChoresByCount: TopChoreItem[];
  spendingBreakdown: SpendingBreakdownItem[];
}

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

export interface KidInsightsSummary {
  range: KidInsightsRange;
  bucketUnit: InsightsBucketUnit;
  motivation: {
    currentStreakDays: number;
    bestStreakDays: number;
    completedToday: boolean;
    thisWeekEarnedCents: number;
    lastWeekEarnedCents: number;
    weekDeltaCents: number;
    earnedCents: number;
    spentCents: number;
    savedCents: number;
    /** 0..100 integer percentage, or null when earnedCents === 0. */
    savingsRatePct: number | null;
    choresDone: number;
  };
  balanceHistory: {
    buckets: string[];
    balancesCents: number[];
  };
  choresByCategory: CategoryBreakdownItem[];
  topChores: TopChoreItem[];
  topChoresByCount: TopChoreItem[];
  spendingBreakdown: SpendingBreakdownItem[];
}

interface ActiveKidRow {
  id: number;
  display_name: string;
  avatar_version: number | null;
  balance_cents: number;
  reserved_cents: number;
  savings_cents: number;
}

interface LedgerRow {
  kid_id: number;
  delta_cents: number;
  type: string;
  ref_type: string;
  created_at: number;
}

interface ApprovedChoreRow {
  kid_id: number;
  template_id: number;
  title: string;
  category: string | null;
  cents_awarded: number;
  submitted_at: number;
}

interface ApprovedRedemptionRow {
  kid_id: number;
  reward_id: number;
  title: string;
  cost_cents_snapshot: number;
  requested_at: number;
}

interface AdjustmentRow {
  kid_id: number;
  delta_cents: number;
  category: string | null;
  created_at: number;
}

/** Converts YYYY-MM-DD into days since 1970-01-01 (exact, DST-free). */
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

/** ISO weekday for a day number: 1 = Monday ... 7 = Sunday. */
function isoWeekday(dayNum: number): number {
  return ((((dayNum + 3) % 7) + 7) % 7) + 1;
}

/** Returns the Monday (YYYY-MM-DD) of the ISO week containing `ymd`. */
function mondayOfWeek(ymd: string): string {
  const dn = toDayNumber(ymd);
  return fromDayNumber(dn - (isoWeekday(dn) - 1));
}

/** Converts a UTC epoch second timestamp into a local America/New_York YYYY-MM-DD string. */
function epochToNyDay(epochSeconds: number): string {
  return localDate(new Date(epochSeconds * 1000));
}

/** Builds a contiguous list of bucket keys ('YYYY-MM-DD' days or Monday dates) ending at `today`. */
function buildBucketKeys(startDay: string, today: string, unit: InsightsBucketUnit): string[] {
  const keys: string[] = [];
  if (unit === 'day') {
    const startNum = toDayNumber(startDay);
    const endNum = toDayNumber(today);
    for (let d = startNum; d <= endNum; d += 1) {
      keys.push(fromDayNumber(d));
    }
  } else {
    const startMon = toDayNumber(mondayOfWeek(startDay));
    const endMon = toDayNumber(mondayOfWeek(today));
    for (let d = startMon; d <= endMon; d += 7) {
      keys.push(fromDayNumber(d));
    }
  }
  return keys.length > 0 ? keys : [unit === 'week' ? mondayOfWeek(today) : today];
}

function bucketForDay(day: string, unit: InsightsBucketUnit): string {
  return unit === 'week' ? mondayOfWeek(day) : day;
}

/**
 * Replays a kid's end-of-bucket balance backwards from their current cached balance.
 * Why backwards: gives exact balances across any window in O(rows_in_window) without scanning
 * older ledger history.
 */
function reconstructBalances(
  currentNetWorthCents: number,
  bucketKeys: readonly string[],
  ledgerRows: readonly LedgerRow[],
  unit: InsightsBucketUnit,
  nowEpoch: number,
): number[] {
  const netByBucket = new Map<string, number>();
  const validBuckets = new Set(bucketKeys);
  let futureDelta = 0;

  for (const row of ledgerRows) {
    // Internal moves between Spendable, Savings, and active Time Vaults do not change net worth.
    if (isInvestmentPrincipalRefType(row.ref_type) || isSavingsPointTransferRefType(row.ref_type)) {
      continue;
    }
    if (row.created_at > nowEpoch) {
      futureDelta += row.delta_cents;
      continue;
    }
    const key = bucketForDay(epochToNyDay(row.created_at), unit);
    if (!validBuckets.has(key)) continue;
    netByBucket.set(key, (netByBucket.get(key) ?? 0) + row.delta_cents);
  }

  const result = new Array<number>(bucketKeys.length);
  let running = currentNetWorthCents - futureDelta;
  for (let i = bucketKeys.length - 1; i >= 0; i -= 1) {
    result[i] = running;
    const key = bucketKeys[i]!;
    running -= netByBucket.get(key) ?? 0;
  }
  return result;
}

/** Aggregates approved chore rows by category and by individual chore template. */
function aggregateChores(
  choreRows: readonly ApprovedChoreRow[],
  topLimit: number,
): {
  choresByCategory: CategoryBreakdownItem[];
  topChores: TopChoreItem[];
  topChoresByCount: TopChoreItem[];
} {
  const catMap = new Map<ChoreCategory | 'uncategorized', { count: number; earnedCents: number }>();
  const choreMap = new Map<number, TopChoreItem>();

  for (const row of choreRows) {
    const cat = toChoreCategory(row.category);
    const catKey: ChoreCategory | 'uncategorized' = cat ?? 'uncategorized';
    const prevCat = catMap.get(catKey) ?? { count: 0, earnedCents: 0 };
    prevCat.count += 1;
    prevCat.earnedCents += row.cents_awarded;
    catMap.set(catKey, prevCat);

    const prevChore = choreMap.get(row.template_id) ?? {
      templateId: row.template_id,
      title: row.title,
      category: cat,
      count: 0,
      earnedCents: 0,
    };
    prevChore.count += 1;
    prevChore.earnedCents += row.cents_awarded;
    choreMap.set(row.template_id, prevChore);
  }

  const choresByCategory: CategoryBreakdownItem[] = [...catMap.entries()]
    .map(([category, v]) => ({ category, count: v.count, earnedCents: v.earnedCents }))
    .sort((a, b) => b.earnedCents - a.earnedCents || b.count - a.count);

  const allChores = [...choreMap.values()];
  const topChores = [...allChores]
    .sort(
      (a, b) =>
        b.earnedCents - a.earnedCents || b.count - a.count || a.title.localeCompare(b.title),
    )
    .slice(0, topLimit);

  const topChoresByCount = [...allChores]
    .sort(
      (a, b) =>
        b.count - a.count || b.earnedCents - a.earnedCents || a.title.localeCompare(b.title),
    )
    .slice(0, topLimit);

  return { choresByCategory, topChores, topChoresByCount };
}

/** Aggregates spending across approved rewards, negative adjustments (by category), and transfers. */
function aggregateSpending(
  redemptionRows: readonly ApprovedRedemptionRow[],
  adjustmentRows: readonly AdjustmentRow[],
  ledgerRows: readonly LedgerRow[],
  includeTransfers: boolean,
): SpendingBreakdownItem[] {
  const map = new Map<string, SpendingBreakdownItem>();
  const add = (key: string, label: string, kind: SpendingKind, cents: number) => {
    if (cents <= 0) return;
    const prev = map.get(key) ?? { key, label, kind, count: 0, spentCents: 0 };
    prev.count += 1;
    prev.spentCents += cents;
    map.set(key, prev);
  };

  for (const r of redemptionRows) {
    add(`reward:${r.reward_id}`, r.title, 'reward', r.cost_cents_snapshot);
  }

  for (const adj of adjustmentRows) {
    if (adj.delta_cents >= 0) continue;
    const cents = Math.abs(adj.delta_cents);
    const cat = toAdjustmentCategory(adj.category);
    if (cat === 'consequence') {
      add('adj:consequence', 'Consequences / fines', 'consequence', cents);
    } else if (cat === 'purchase') {
      add('adj:purchase', 'Off-shop purchases', 'purchase', cents);
    } else if (cat === 'correction') {
      add('adj:correction', 'Corrections', 'correction', cents);
    } else {
      add('adj:other', 'Other deductions', 'other', cents);
    }
  }

  if (includeTransfers) {
    for (const row of ledgerRows) {
      if (row.ref_type === 'transfer_out' && row.delta_cents < 0) {
        add('transfer:out', 'Sent to sibling', 'transfer', Math.abs(row.delta_cents));
      }
    }
  }

  return [...map.values()].sort(
    (a, b) => b.spentCents - a.spentCents || b.count - a.count || a.label.localeCompare(b.label),
  );
}

/** Computes current and best consecutive-day chore streaks in America/New_York calendar days. */
export function computeChoreStreaks(
  approvedTimestamps: readonly number[],
  today: string,
): { currentStreakDays: number; bestStreakDays: number; completedToday: boolean } {
  const daySet = new Set<number>();
  for (const ts of approvedTimestamps) {
    daySet.add(toDayNumber(epochToNyDay(ts)));
  }
  if (daySet.size === 0) {
    return { currentStreakDays: 0, bestStreakDays: 0, completedToday: false };
  }

  const todayNum = toDayNumber(today);
  const completedToday = daySet.has(todayNum);

  // Best streak across sorted unique day numbers.
  const sorted = [...daySet].sort((a, b) => a - b);
  let best = 1;
  let run = 1;
  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i]! === sorted[i - 1]! + 1) {
      run += 1;
      if (run > best) best = run;
    } else {
      run = 1;
    }
  }

  // Current streak stays active through today until midnight even if today's first chore is pending.
  let current = 0;
  let cursor = completedToday ? todayNum : todayNum - 1;
  while (daySet.has(cursor)) {
    current += 1;
    cursor -= 1;
  }

  return { currentStreakDays: current, bestStreakDays: best, completedToday };
}

/** Lists active kids with their current cached spendable, savings, and active investing totals. */
async function listActiveKidsForInsights(db: D1Database): Promise<InsightsKidRef[]> {
  const [{ results }, investingByKid] = await Promise.all([
    db
      .prepare(
        `SELECT u.id, u.display_name, a.updated_at AS avatar_version,
                u.balance_cents, u.reserved_cents, u.savings_cents
         FROM users u
         LEFT JOIN user_avatars a ON a.user_id = u.id
         WHERE u.role = 'kid' AND u.active = 1
         ORDER BY u.id`,
      )
      .all<ActiveKidRow>(),
    getInvestingTotalsByKid(db),
  ]);
  return results.map((r) => ({
    id: r.id,
    displayName: r.display_name,
    avatarVersion: r.avatar_version,
    balanceCents: r.balance_cents,
    reservedCents: r.reserved_cents,
    savingsCents: r.savings_cents,
    investingCents: investingByKid.get(r.id) ?? 0,
  }));
}

/**
 * Computes the parent "Chores & money" Insights overview across all active kids or one kid.
 * Uses strictly kid-indexed queries batched into a single D1 round trip after reading active kids.
 */
export async function getParentInsightsOverview(
  db: D1Database,
  options: { range: ParentInsightsRange; kidId?: number; now?: Date },
): Promise<ParentInsightsOverview> {
  const now = options.now ?? new Date();
  const nowEpoch = Math.floor(now.getTime() / 1000);
  const today = localDate(now);

  const allKids = await listActiveKidsForInsights(db);
  const scopedKids =
    options.kidId === undefined ? allKids : allKids.filter((k) => k.id === options.kidId);
  const filterSingleKid = options.kidId !== undefined;

  const rangeStartDay =
    options.range === '1'
      ? today
      : options.range === 'yesterday'
        ? shiftYmd(today, -1)
        : options.range === '7'
          ? shiftYmd(today, -6)
          : options.range === '30'
            ? shiftYmd(today, -29)
            : options.range === '90'
              ? shiftYmd(today, -89)
              : null;
  const rangeEndDay = options.range === 'yesterday' ? shiftYmd(today, -1) : today;
  const startEpoch = rangeStartDay ? (nyDayStartEpoch(rangeStartDay) ?? 0) : 0;
  const endEpoch =
    options.range === '1'
      ? nyDayStartEpoch(shiftYmd(today, 1))
      : options.range === 'yesterday'
        ? nyDayStartEpoch(today)
        : null;

  const ledgerByKid = new Map<number, LedgerRow[]>();
  const allLedger: LedgerRow[] = [];
  const allChores: ApprovedChoreRow[] = [];
  const allRedemptions: ApprovedRedemptionRow[] = [];
  const allAdjustments: AdjustmentRow[] = [];

  if (scopedKids.length > 0) {
    const statements: D1PreparedStatement[] = [];
    for (const kid of scopedKids) {
      const choreStmt =
        endEpoch !== null
          ? db
              .prepare(
                `SELECT s.kid_id, t.id AS template_id, t.title, t.category,
                        COALESCE(s.cents_awarded, 0) AS cents_awarded, s.submitted_at
                 FROM chore_submissions s
                 JOIN chore_occurrences o ON o.id = s.occurrence_id
                 JOIN chore_assignments a ON a.id = o.assignment_id
                 JOIN chore_templates t ON t.id = a.template_id
                 WHERE s.kid_id = ? AND s.submitted_at >= ? AND s.submitted_at < ? AND s.status = 'approved'
                 ORDER BY s.submitted_at DESC
                 LIMIT ${MAX_ROWS_PER_KID}`,
              )
              .bind(kid.id, startEpoch, endEpoch)
          : db
              .prepare(
                `SELECT s.kid_id, t.id AS template_id, t.title, t.category,
                        COALESCE(s.cents_awarded, 0) AS cents_awarded, s.submitted_at
                 FROM chore_submissions s
                 JOIN chore_occurrences o ON o.id = s.occurrence_id
                 JOIN chore_assignments a ON a.id = o.assignment_id
                 JOIN chore_templates t ON t.id = a.template_id
                 WHERE s.kid_id = ? AND s.submitted_at >= ? AND s.status = 'approved'
                 ORDER BY s.submitted_at DESC
                 LIMIT ${MAX_ROWS_PER_KID}`,
              )
              .bind(kid.id, startEpoch);

      const redemptionStmt =
        endEpoch !== null
          ? db
              .prepare(
                `SELECT r.kid_id, rw.id AS reward_id, rw.title, r.cost_cents_snapshot, r.requested_at
                 FROM reward_redemptions r
                 JOIN rewards rw ON rw.id = r.reward_id
                 WHERE r.kid_id = ? AND r.requested_at >= ? AND r.requested_at < ? AND r.status = 'approved'
                 ORDER BY r.requested_at DESC
                 LIMIT ${MAX_ROWS_PER_KID}`,
              )
              .bind(kid.id, startEpoch, endEpoch)
          : db
              .prepare(
                `SELECT r.kid_id, rw.id AS reward_id, rw.title, r.cost_cents_snapshot, r.requested_at
                 FROM reward_redemptions r
                 JOIN rewards rw ON rw.id = r.reward_id
                 WHERE r.kid_id = ? AND r.requested_at >= ? AND r.status = 'approved'
                 ORDER BY r.requested_at DESC
                 LIMIT ${MAX_ROWS_PER_KID}`,
              )
              .bind(kid.id, startEpoch);

      const adjustmentStmt =
        endEpoch !== null
          ? db
              .prepare(
                `SELECT kid_id, delta_cents, category, created_at
                 FROM adjustments
                 WHERE kid_id = ? AND created_at >= ? AND created_at < ?
                 ORDER BY created_at DESC
                 LIMIT ${MAX_ROWS_PER_KID}`,
              )
              .bind(kid.id, startEpoch, endEpoch)
          : db
              .prepare(
                `SELECT kid_id, delta_cents, category, created_at
                 FROM adjustments
                 WHERE kid_id = ? AND created_at >= ?
                 ORDER BY created_at DESC
                 LIMIT ${MAX_ROWS_PER_KID}`,
              )
              .bind(kid.id, startEpoch);

      // Ledger queries stay unbounded above so `reconstructBalances` sees post-window movements
      // (e.g. today's entries when viewing Yesterday) and backs them out of current net worth.
      statements.push(
        db
          .prepare(
            `SELECT kid_id, delta_cents, type, ref_type, created_at
             FROM point_ledger
             WHERE kid_id = ? AND created_at >= ?
             ORDER BY created_at DESC
             LIMIT ${MAX_ROWS_PER_KID}`,
          )
          .bind(kid.id, startEpoch),
        choreStmt,
        redemptionStmt,
        adjustmentStmt,
        // Savings interest rows (earned directly inside Savings, never written to point_ledger).
        db
          .prepare(
            `SELECT kid_id, delta_cents, 'adjustment' AS type, 'savings_interest' AS ref_type, created_at
             FROM savings_ledger
             WHERE kid_id = ? AND type = 'interest' AND created_at >= ?
             ORDER BY created_at DESC
             LIMIT ${MAX_ROWS_PER_KID}`,
          )
          .bind(kid.id, startEpoch),
        // Time Vault bonuses redeemed straight into Savings (never written to point_ledger).
        db
          .prepare(
            `SELECT kid_id, bonus_cents AS delta_cents, 'adjustment' AS type,
                    'investment_bonus' AS ref_type, resolved_at AS created_at
             FROM investments
             WHERE kid_id = ? AND status = 'redeemed' AND payout_destination = 'savings'
               AND resolved_at >= ?
             ORDER BY resolved_at DESC
             LIMIT ${MAX_ROWS_PER_KID}`,
          )
          .bind(kid.id, startEpoch),
        // Parent-gifted Time Vault principal counts as earned when gifted (ADR 0045); the gift
        // itself never writes a ledger row, so it is synthesized here.
        db
          .prepare(
            `SELECT kid_id, principal_cents AS delta_cents, 'adjustment' AS type,
                    'investment_gift' AS ref_type, created_at
             FROM investments
             WHERE kid_id = ? AND is_gift = 1 AND created_at >= ?
             ORDER BY created_at DESC
             LIMIT ${MAX_ROWS_PER_KID}`,
          )
          .bind(kid.id, startEpoch),
      );
    }

    const batchResults = await db.batch(statements);
    for (let i = 0; i < scopedKids.length; i += 1) {
      const kid = scopedKids[i]!;
      const base = i * 7;
      const kidLedger = (batchResults[base]?.results ?? []) as LedgerRow[];
      const kidChores = (batchResults[base + 1]?.results ?? []) as ApprovedChoreRow[];
      const kidRedemptions = (batchResults[base + 2]?.results ?? []) as ApprovedRedemptionRow[];
      const kidAdjustments = (batchResults[base + 3]?.results ?? []) as AdjustmentRow[];
      const kidSavingsInterest = (batchResults[base + 4]?.results ?? []) as LedgerRow[];
      const kidSavingsCdBonuses = (batchResults[base + 5]?.results ?? []) as LedgerRow[];
      const kidGifts = (batchResults[base + 6]?.results ?? []) as LedgerRow[];

      const combinedLedger = [
        ...kidLedger,
        ...kidSavingsInterest,
        ...kidSavingsCdBonuses,
        ...kidGifts,
      ];
      const windowLedger =
        endEpoch === null ? combinedLedger : combinedLedger.filter((r) => r.created_at < endEpoch);
      ledgerByKid.set(kid.id, combinedLedger);
      allLedger.push(...windowLedger);
      allChores.push(...kidChores);
      allRedemptions.push(...kidRedemptions);
      allAdjustments.push(...kidAdjustments);
    }
  }

  // Decide bucket span & unit. On 'all', use daily buckets while total span <= 31 days so
  // newer households still get crisp day-by-day bars.
  let effectiveStartDay = rangeStartDay;
  if (!effectiveStartDay) {
    let earliest = rangeEndDay;
    for (const r of allLedger) {
      const d = epochToNyDay(r.created_at);
      if (d < earliest) earliest = d;
    }
    for (const c of allChores) {
      const d = epochToNyDay(c.submitted_at);
      if (d < earliest) earliest = d;
    }
    effectiveStartDay = earliest;
  }

  const spanDays = toDayNumber(rangeEndDay) - toDayNumber(effectiveStartDay) + 1;
  const bucketUnit: InsightsBucketUnit =
    options.range === '1' ||
    options.range === 'yesterday' ||
    options.range === '7' ||
    options.range === '30'
      ? 'day'
      : options.range === '90'
        ? 'week'
        : spanDays <= 31
          ? 'day'
          : 'week';

  const bucketKeys = buildBucketKeys(effectiveStartDay, rangeEndDay, bucketUnit);
  const flowMap = new Map<string, { earnedCents: number; spentCents: number }>(
    bucketKeys.map((k) => [k, { earnedCents: 0, spentCents: 0 }]),
  );

  // Exclude internal sibling transfers from the combined "All kids" household cash flow so
  // household totals reflect external inflows/outflows. Include them when viewing one kid.
  const includeTransfers = filterSingleKid;
  let totalEarned = 0;
  let totalSpent = 0;

  for (const row of allLedger) {
    if (isInvestmentPrincipalRefType(row.ref_type) || isSavingsPointTransferRefType(row.ref_type)) {
      continue;
    }
    if (!includeTransfers && (row.ref_type === 'transfer_in' || row.ref_type === 'transfer_out')) {
      continue;
    }
    const key = bucketForDay(epochToNyDay(row.created_at), bucketUnit);
    const bucket = flowMap.get(key);
    if (row.delta_cents > 0) {
      totalEarned += row.delta_cents;
      if (bucket) bucket.earnedCents += row.delta_cents;
    } else if (row.delta_cents < 0) {
      const spent = Math.abs(row.delta_cents);
      totalSpent += spent;
      if (bucket) bucket.spentCents += spent;
    }
  }

  const cashFlow: CashFlowBucket[] = bucketKeys.map((key) => {
    const v = flowMap.get(key) ?? { earnedCents: 0, spentCents: 0 };
    return {
      key,
      earnedCents: v.earnedCents,
      spentCents: v.spentCents,
      netCents: v.earnedCents - v.spentCents,
    };
  });

  const balanceCutoffEpoch = endEpoch !== null ? Math.min(nowEpoch, endEpoch - 1) : nowEpoch;
  const balanceSeries: BalanceSeries[] = scopedKids.map((kid) => ({
    kidId: kid.id,
    displayName: kid.displayName,
    balancesCents: reconstructBalances(
      kid.balanceCents + kid.savingsCents + kid.investingCents,
      bucketKeys,
      ledgerByKid.get(kid.id) ?? [],
      bucketUnit,
      balanceCutoffEpoch,
    ),
  }));

  const { choresByCategory, topChores, topChoresByCount } = aggregateChores(allChores, 10);
  const spendingBreakdown = aggregateSpending(
    allRedemptions,
    allAdjustments,
    allLedger,
    includeTransfers,
  );

  return {
    range: options.range,
    kidId: options.kidId ?? null,
    bucketUnit,
    kids: allKids,
    totals: {
      earnedCents: totalEarned,
      spentCents: totalSpent,
      netCents: totalEarned - totalSpent,
      choresDone: allChores.length,
      currentBalanceCents: scopedKids.reduce((sum, k) => sum + k.balanceCents, 0),
      savingsCents: scopedKids.reduce((sum, k) => sum + k.savingsCents, 0),
      investingCents: scopedKids.reduce((sum, k) => sum + k.investingCents, 0),
    },
    cashFlow,
    balanceSeries,
    choresByCategory,
    topChores,
    topChoresByCount,
    spendingBreakdown,
  };
}

/**
 * Computes one kid's private "My progress" summary (ADR 0003, ADR 0031).
 * Always scoped to a single `kidId` and never touches sibling data.
 */
export async function getKidInsights(
  db: D1Database,
  kidId: number,
  options: { range: KidInsightsRange; now?: Date },
): Promise<KidInsightsSummary> {
  const now = options.now ?? new Date();
  const nowEpoch = Math.floor(now.getTime() / 1000);
  const today = localDate(now);

  const rangeDays = options.range === '7' ? 7 : options.range === '30' ? 30 : 90;
  const rangeStartDay = shiftYmd(today, -(rangeDays - 1));
  const rangeStartEpoch = nyDayStartEpoch(rangeStartDay) ?? 0;

  // Monday-start weeks for "Earned this week vs. last week".
  const thisWeekMonday = mondayOfWeek(today);
  const lastWeekMonday = shiftYmd(thisWeekMonday, -7);
  const thisWeekStartEpoch = nyDayStartEpoch(thisWeekMonday) ?? 0;
  const lastWeekStartEpoch = nyDayStartEpoch(lastWeekMonday) ?? 0;

  // Fetch enough ledger rows to cover both the selected chart range and last week's delta in 1 query.
  const ledgerFetchStart = Math.min(rangeStartEpoch, lastWeekStartEpoch);

  const kidRow = await db
    .prepare(
      `SELECT balance_cents, savings_cents FROM users WHERE id = ? AND role = 'kid' AND active = 1`,
    )
    .bind(kidId)
    .first<{ balance_cents: number; savings_cents: number }>();

  const bucketUnit: InsightsBucketUnit = options.range === '90' ? 'week' : 'day';
  const bucketKeys = buildBucketKeys(rangeStartDay, today, bucketUnit);

  if (!kidRow) {
    return {
      range: options.range,
      bucketUnit,
      motivation: {
        currentStreakDays: 0,
        bestStreakDays: 0,
        completedToday: false,
        thisWeekEarnedCents: 0,
        lastWeekEarnedCents: 0,
        weekDeltaCents: 0,
        earnedCents: 0,
        spentCents: 0,
        savedCents: 0,
        savingsRatePct: null,
        choresDone: 0,
      },
      balanceHistory: {
        buckets: bucketKeys,
        balancesCents: bucketKeys.map(() => 0),
      },
      choresByCategory: [],
      topChores: [],
      topChoresByCount: [],
      spendingBreakdown: [],
    };
  }

  const [
    ledgerRes,
    choresRes,
    redemptionsRes,
    adjustmentsRes,
    streakRes,
    batchInvestingRes,
    savingsInterestRes,
    savingsCdBonusesRes,
    giftsRes,
  ] = await db.batch([
    db
      .prepare(
        `SELECT kid_id, delta_cents, type, ref_type, created_at
         FROM point_ledger
         WHERE kid_id = ? AND created_at >= ?
         ORDER BY created_at DESC
         LIMIT ${MAX_ROWS_PER_KID}`,
      )
      .bind(kidId, ledgerFetchStart),
    db
      .prepare(
        `SELECT s.kid_id, t.id AS template_id, t.title, t.category,
                COALESCE(s.cents_awarded, 0) AS cents_awarded, s.submitted_at
         FROM chore_submissions s
         JOIN chore_occurrences o ON o.id = s.occurrence_id
         JOIN chore_assignments a ON a.id = o.assignment_id
         JOIN chore_templates t ON t.id = a.template_id
         WHERE s.kid_id = ? AND s.submitted_at >= ? AND s.status = 'approved'
         ORDER BY s.submitted_at DESC
         LIMIT ${MAX_ROWS_PER_KID}`,
      )
      .bind(kidId, rangeStartEpoch),
    db
      .prepare(
        `SELECT r.kid_id, rw.id AS reward_id, rw.title, r.cost_cents_snapshot, r.requested_at
         FROM reward_redemptions r
         JOIN rewards rw ON rw.id = r.reward_id
         WHERE r.kid_id = ? AND r.requested_at >= ? AND r.status = 'approved'
         ORDER BY r.requested_at DESC
         LIMIT ${MAX_ROWS_PER_KID}`,
      )
      .bind(kidId, rangeStartEpoch),
    db
      .prepare(
        `SELECT kid_id, delta_cents, category, created_at
         FROM adjustments
         WHERE kid_id = ? AND created_at >= ?
         ORDER BY created_at DESC
         LIMIT ${MAX_ROWS_PER_KID}`,
      )
      .bind(kidId, rangeStartEpoch),
    db
      .prepare(
        `SELECT submitted_at
         FROM chore_submissions
         WHERE kid_id = ? AND status = 'approved'
         ORDER BY submitted_at DESC
         LIMIT ${MAX_STREAK_ROWS}`,
      )
      .bind(kidId),
    db
      .prepare(
        `SELECT COALESCE(SUM(principal_cents), 0) AS investing_cents
         FROM investments
         WHERE kid_id = ? AND status = 'active'`,
      )
      .bind(kidId),
    db
      .prepare(
        `SELECT kid_id, delta_cents, 'adjustment' AS type, 'savings_interest' AS ref_type, created_at
         FROM savings_ledger
         WHERE kid_id = ? AND type = 'interest' AND created_at >= ?
         ORDER BY created_at DESC
         LIMIT ${MAX_ROWS_PER_KID}`,
      )
      .bind(kidId, ledgerFetchStart),
    db
      .prepare(
        `SELECT kid_id, bonus_cents AS delta_cents, 'adjustment' AS type,
                'investment_bonus' AS ref_type, resolved_at AS created_at
         FROM investments
         WHERE kid_id = ? AND status = 'redeemed' AND payout_destination = 'savings'
           AND resolved_at >= ?
         ORDER BY resolved_at DESC
         LIMIT ${MAX_ROWS_PER_KID}`,
      )
      .bind(kidId, ledgerFetchStart),
    // Parent-gifted principal counts as earned at gift time (ADR 0045); no ledger row exists.
    db
      .prepare(
        `SELECT kid_id, principal_cents AS delta_cents, 'adjustment' AS type,
                'investment_gift' AS ref_type, created_at
         FROM investments
         WHERE kid_id = ? AND is_gift = 1 AND created_at >= ?
         ORDER BY created_at DESC
         LIMIT ${MAX_ROWS_PER_KID}`,
      )
      .bind(kidId, ledgerFetchStart),
  ]);

  const allLedger = [
    ...((ledgerRes?.results ?? []) as LedgerRow[]),
    ...((savingsInterestRes?.results ?? []) as LedgerRow[]),
    ...((savingsCdBonusesRes?.results ?? []) as LedgerRow[]),
    ...((giftsRes?.results ?? []) as LedgerRow[]),
  ];
  const choreRows = (choresRes?.results ?? []) as ApprovedChoreRow[];
  const redemptionRows = (redemptionsRes?.results ?? []) as ApprovedRedemptionRow[];
  const adjustmentRows = (adjustmentsRes?.results ?? []) as AdjustmentRow[];
  const streakTimestamps = ((streakRes?.results ?? []) as { submitted_at: number }[]).map(
    (r) => r.submitted_at,
  );
  const investingCents =
    (batchInvestingRes?.results?.[0] as { investing_cents: number } | undefined)?.investing_cents ??
    0;

  // Weekly earning comparison (Mon–Sun NY weeks).
  let thisWeekEarnedCents = 0;
  let lastWeekEarnedCents = 0;
  // Selected window earned/spent for savings rate.
  let earnedCents = 0;
  let spentCents = 0;
  const rangeLedger: LedgerRow[] = [];

  for (const row of allLedger) {
    if (isInvestmentPrincipalRefType(row.ref_type) || isSavingsPointTransferRefType(row.ref_type)) {
      if (row.created_at >= rangeStartEpoch) rangeLedger.push(row);
      continue;
    }
    if (row.delta_cents > 0) {
      if (row.created_at >= thisWeekStartEpoch) {
        thisWeekEarnedCents += row.delta_cents;
      } else if (row.created_at >= lastWeekStartEpoch) {
        lastWeekEarnedCents += row.delta_cents;
      }
    }
    if (row.created_at >= rangeStartEpoch) {
      rangeLedger.push(row);
      if (row.delta_cents > 0) earnedCents += row.delta_cents;
      else if (row.delta_cents < 0) spentCents += Math.abs(row.delta_cents);
    }
  }

  const savedCents = earnedCents - spentCents;
  const savingsRatePct =
    earnedCents > 0 ? Math.max(0, Math.round((savedCents / earnedCents) * 100)) : null;

  const { currentStreakDays, bestStreakDays, completedToday } = computeChoreStreaks(
    streakTimestamps,
    today,
  );
  const balancesCents = reconstructBalances(
    kidRow.balance_cents + kidRow.savings_cents + investingCents,
    bucketKeys,
    rangeLedger,
    bucketUnit,
    nowEpoch,
  );
  const { choresByCategory, topChores, topChoresByCount } = aggregateChores(choreRows, 5);
  const spendingBreakdown = aggregateSpending(redemptionRows, adjustmentRows, rangeLedger, true);

  return {
    range: options.range,
    bucketUnit,
    motivation: {
      currentStreakDays,
      bestStreakDays,
      completedToday,
      thisWeekEarnedCents,
      lastWeekEarnedCents,
      weekDeltaCents: thisWeekEarnedCents - lastWeekEarnedCents,
      earnedCents,
      spentCents,
      savedCents,
      savingsRatePct,
      choresDone: choreRows.length,
    },
    balanceHistory: {
      buckets: bucketKeys,
      balancesCents,
    },
    choresByCategory,
    topChores,
    topChoresByCount,
    spendingBreakdown,
  };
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
