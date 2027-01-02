// Repository for kid savings goals (migrations/0034_savings_goals.sql, ADR 0041). Permanent.
//
// Why a dedicated repository: ADR 0003 keeps all SQL inside src/worker/repositories and enforces
// sibling isolation by scoping every read and write with kid_id.
//
// A goal is a plan, not money. Nothing here writes point_ledger or savings_ledger, so invariants
// I1 to I7 are untouched. Progress is READ from users.savings_cents plus active Time Vaults, and
// "reached" is computed on every read, so a GET never writes (the same idea as ADR 0035).
import {
  DEFAULT_AMOUNT_GOAL_TITLE,
  MAX_GOAL_CENTS,
  MAX_GOAL_TITLE,
  RECENT_GOALS_LIMIT,
} from '../domain/goals';
import {
  forecastGoal,
  type GoalForecast,
  type PlannerPlan,
  type PlannerVault,
  type VaultTermDays,
} from '../domain/goalPlanner';
import { localDate } from '../domain/recurrence';
import { mondayOfWeek, nyMidnightEpoch, shiftYmd } from '../domain/savings';

export type GoalKind = 'amount' | 'reward';
export type GoalStatus = 'active' | 'completed' | 'cancelled';
// What the kid's shop history says about a reward goal's reward, since the goal was set.
export type GoalPurchase = 'none' | 'pending' | 'approved';

// The reward behind a reward goal. `offered` is false once it is archived or no longer offered to
// this kid, and the goal then falls back to the price it stored.
export interface GoalReward {
  id: number;
  title: string;
  priceCents: number;
  icon: string | null;
  imageVersion: number | null;
  oneTime: boolean;
  offered: boolean;
}

export interface KidGoal {
  id: number;
  kind: GoalKind;
  title: string;
  // The target in effect: the live reward price while the reward is offered, else the stored one.
  targetCents: number;
  targetDate: string;
  createdAt: number;
  createdBy: number;
  // Savings plus Time Vaults has covered the target. Spendable never counts.
  reached: boolean;
  // Reward goals only: Savings plus available Spendable covers the price, so the kid can Withdraw
  // and request the reward in the shop. Always false for an amount goal.
  readyToBuy: boolean;
  purchase: GoalPurchase;
  reward: GoalReward | null;
}

// A finished goal, for the short history on the Goal screen.
export interface GoalHistoryEntry {
  id: number;
  kind: GoalKind;
  title: string;
  targetCents: number;
  targetDate: string;
  status: Exclude<GoalStatus, 'active'>;
  createdAt: number;
  resolvedAt: number | null;
}

export interface GoalChoreHeadroom {
  title: string;
  valueCents: number;
  maxPerPeriod: number;
}

// What the planner needs assembled from the last 8 weeks, returned with GET /api/me/goal so the
// browser can run the what-if panel without an API call per control change (ADR 0041 section 7).
export interface GoalPlannerInputs {
  todayYmd: string;
  targetCents: number;
  targetDate: string;
  savingsCents: number;
  vaults: PlannerVault[];
  incomeCents: number;
  slowIncomeCents: number;
  choreValueCents: number;
  activeWeeks: number;
  baselinePlan: PlannerPlan;
  choreHeadroom: GoalChoreHeadroom[];
  spendingBreakdown: Array<{ title: string; weeklyMedianCents: number }>;
}

export interface KidGoalPayload {
  goal: KidGoal | null;
  // Counted toward a goal: Savings plus active Time Vaults (matured ones at their payout).
  savingsCents: number;
  vaultsCents: number;
  countedCents: number;
  // Spendable not held for a pending request. Only a reward goal's "ready to buy" uses it.
  availableCents: number;
  recent: GoalHistoryEntry[];
  // Planner inputs and baseline forecast. Null when there is no active goal, except that the
  // GET goal routes still send inputs (and no forecast) so the Set-goal dialog can suggest a date.
  plannerInputs: GoalPlannerInputs | null;
  forecast: GoalForecast | null;
  serverNow: number;
  today: string;
}

export type CreateGoalInput =
  | {
      kind: 'amount';
      kidId: number;
      actorId: number;
      title: string | null;
      targetCents: number;
      targetDate: string;
      clientId: string;
      now: Date;
    }
  | {
      kind: 'reward';
      kidId: number;
      actorId: number;
      rewardId: number;
      targetDate: string;
      clientId: string;
      now: Date;
    };

export type CreateGoalResult =
  | { ok: true; goalId: number; replay: boolean }
  | {
      ok: false;
      reason: 'not_found' | 'reward_unavailable' | 'goal_exists' | 'client_id_conflict';
    };

export type UpdateGoalResult =
  { ok: true } | { ok: false; reason: 'not_found' | 'not_active' | 'invalid_input' };

export type ResolveGoalResult =
  { ok: true } | { ok: false; reason: 'not_found' | 'not_active' | 'not_reached' };

interface UserMoneyRow {
  balance_cents: number;
  reserved_cents: number;
  savings_cents: number;
  vault_cents: number;
}

interface GoalRow {
  id: number;
  kind: GoalKind;
  reward_id: number | null;
  title: string;
  target_cents: number;
  target_date: string;
  created_at: number;
  created_by: number;
  reward_title: string | null;
  reward_price: number | null;
  reward_icon: string | null;
  reward_image_version: number | null;
  reward_one_time: number | null;
  offered: number;
}

interface HistoryRow {
  id: number;
  kind: GoalKind;
  title: string;
  target_cents: number;
  target_date: string;
  status: Exclude<GoalStatus, 'active'>;
  created_at: number;
  resolved_at: number | null;
}

/** Lightweight active-goal snapshot without recent history or 8-week planner reads. */
export interface KidGoalState {
  goal: KidGoal | null;
  savingsCents: number;
  vaultsCents: number;
  countedCents: number;
  availableCents: number;
  serverNow: number;
  today: string;
}

/** Read-only goal summary for one kid, used by Parent Insights. */
export interface KidGoalForecastSummary {
  goal: KidGoal;
  savingsCents: number;
  vaultsCents: number;
  countedCents: number;
  forecast: GoalForecast;
}

function prepareUserMoneyStatement(db: D1Database, kidId: number, at: number): D1PreparedStatement {
  return db
    .prepare(
      `SELECT u.balance_cents, u.reserved_cents, u.savings_cents,
              COALESCE((SELECT SUM(CASE WHEN i.matures_at <= ? THEN i.maturity_cents
                                        ELSE i.principal_cents END)
                        FROM investments i
                        WHERE i.kid_id = u.id AND i.status = 'active'), 0) AS vault_cents
       FROM users u WHERE u.id = ?`,
    )
    .bind(at, kidId);
}

function prepareActiveGoalStatement(db: D1Database, kidId: number): D1PreparedStatement {
  return db
    .prepare(
      `SELECT g.id, g.kind, g.reward_id, g.title, g.target_cents, g.target_date,
              g.created_at, g.created_by,
              r.title AS reward_title, r.price_cents AS reward_price, r.icon AS reward_icon,
              ri.updated_at AS reward_image_version, r.one_time AS reward_one_time,
              CASE WHEN r.id IS NOT NULL AND r.archived = 0
                        AND EXISTS (SELECT 1 FROM reward_kids rk
                                    WHERE rk.reward_id = r.id AND rk.kid_id = g.kid_id)
                   THEN 1 ELSE 0 END AS offered
       FROM savings_goals g
       LEFT JOIN rewards r ON r.id = g.reward_id
       LEFT JOIN reward_images ri ON ri.reward_id = r.id
       WHERE g.kid_id = ? AND g.status = 'active'`,
    )
    .bind(kidId);
}

function prepareGoalPurchaseStatement(
  db: D1Database,
  kidId: number,
  rewardId: number,
  since: number,
): D1PreparedStatement {
  return db
    .prepare(
      `SELECT DISTINCT status FROM reward_redemptions
       WHERE kid_id = ? AND reward_id = ? AND requested_at >= ?
         AND status IN ('pending', 'approved')`,
    )
    .bind(kidId, rewardId, since);
}

function parsePurchaseRows(rows: readonly { status: 'pending' | 'approved' }[]): GoalPurchase {
  if (rows.some((r) => r.status === 'approved')) return 'approved';
  return rows.length > 0 ? 'pending' : 'none';
}

function hydrateGoal(
  goalRow: GoalRow,
  money: { savingsCents: number; countedCents: number; availableCents: number },
  purchase: GoalPurchase,
): KidGoal {
  const offered = goalRow.offered === 1;
  const targetCents =
    goalRow.kind === 'reward' && offered && goalRow.reward_price !== null
      ? goalRow.reward_price
      : goalRow.target_cents;
  return {
    id: goalRow.id,
    kind: goalRow.kind,
    title: goalRow.title,
    targetCents,
    targetDate: goalRow.target_date,
    createdAt: goalRow.created_at,
    createdBy: goalRow.created_by,
    reached: money.countedCents >= targetCents,
    readyToBuy:
      goalRow.kind === 'reward' &&
      purchase === 'none' &&
      money.savingsCents + money.availableCents >= targetCents,
    purchase,
    reward:
      goalRow.kind === 'reward' && goalRow.reward_id !== null
        ? {
            id: goalRow.reward_id,
            title: goalRow.reward_title ?? goalRow.title,
            priceCents: goalRow.reward_price ?? goalRow.target_cents,
            icon: goalRow.reward_icon,
            imageVersion: goalRow.reward_image_version,
            oneTime: goalRow.reward_one_time === 1,
            offered,
          }
        : null,
  };
}

function extractMoney(user: UserMoneyRow | null) {
  const savingsCents = user?.savings_cents ?? 0;
  const vaultsCents = user?.vault_cents ?? 0;
  const countedCents = savingsCents + vaultsCents;
  const availableCents = Math.max(0, (user?.balance_cents ?? 0) - (user?.reserved_cents ?? 0));
  return { savingsCents, vaultsCents, countedCents, availableCents };
}

/**
 * Loads only a kid's active goal and counted/available balances (no recent history or 8-week
 * planner reads). Used by `completeGoal` and `getGoalNudge` so early states pay 1 D1 round trip.
 */
export async function getKidGoalState(
  db: D1Database,
  kidId: number,
  now: Date = new Date(),
): Promise<KidGoalState> {
  const at = Math.floor(now.getTime() / 1000);
  const [userRes, goalRes] = await db.batch([
    prepareUserMoneyStatement(db, kidId, at),
    prepareActiveGoalStatement(db, kidId),
  ]);
  const money = extractMoney((userRes?.results?.[0] ?? null) as UserMoneyRow | null);
  const goalRow = (goalRes?.results?.[0] ?? null) as GoalRow | null;
  let goal: KidGoal | null = null;
  if (goalRow) {
    const purchase =
      goalRow.kind === 'reward' && goalRow.reward_id !== null
        ? await goalPurchase(db, kidId, goalRow.reward_id, goalRow.created_at)
        : 'none';
    goal = hydrateGoal(goalRow, money, purchase);
  }
  return {
    goal,
    ...money,
    serverNow: at,
    today: localDate(now),
  };
}

/** Loads active Time Vaults for one kid (used by `waiting_vault` nudge without full planner SQL). */
export async function loadKidActiveVaults(db: D1Database, kidId: number): Promise<PlannerVault[]> {
  const { results } = await db
    .prepare(
      `SELECT matures_at, principal_cents, maturity_cents
       FROM investments
       WHERE kid_id = ? AND status = 'active'
       ORDER BY matures_at`,
    )
    .bind(kidId)
    .all<InvestmentVaultRow>();
  return results.map((v) => ({
    maturesOn: localDate(new Date(v.matures_at * 1000)),
    principalCents: v.principal_cents,
    payoutCents: v.maturity_cents,
  }));
}

/**
 * Loads everything the Goal screen needs for one kid in one D1 batch (plus one small read for a
 * reward goal's shop history): the active goal with `reached` and `readyToBuy` worked out, what
 * counts toward it, and the last few finished goals. A kid with no goal gets `goal: null`.
 *
 * With `suggestForNewGoal`, a kid with no goal still gets `plannerInputs` (and no forecast), so the
 * Set a goal dialog can suggest a date and preview when their current habit reaches a target
 * (ADR 0041 section 5). Only the two `GET goal` routes ask for it, because it costs 6 more reads.
 */
export async function getKidGoalPayload(
  db: D1Database,
  kidId: number,
  now: Date = new Date(),
  options: { suggestForNewGoal?: boolean } = {},
): Promise<KidGoalPayload> {
  const at = Math.floor(now.getTime() / 1000);
  const [userRes, goalRes, recentRes] = await db.batch([
    prepareUserMoneyStatement(db, kidId, at),
    prepareActiveGoalStatement(db, kidId),
    db
      .prepare(
        `SELECT id, kind, title, target_cents, target_date, status, created_at, resolved_at
         FROM savings_goals
         WHERE kid_id = ? AND status <> 'active'
         ORDER BY resolved_at DESC, id DESC
         LIMIT ?`,
      )
      .bind(kidId, RECENT_GOALS_LIMIT),
  ]);

  const money = extractMoney((userRes?.results?.[0] ?? null) as UserMoneyRow | null);
  const goalRow = (goalRes?.results?.[0] ?? null) as GoalRow | null;
  const historyRows = (recentRes?.results ?? []) as HistoryRow[];
  const { savingsCents, vaultsCents, countedCents, availableCents } = money;

  let goal: KidGoal | null = null;
  if (goalRow) {
    const purchase =
      goalRow.kind === 'reward' && goalRow.reward_id !== null
        ? await goalPurchase(db, kidId, goalRow.reward_id, goalRow.created_at)
        : 'none';
    goal = hydrateGoal(goalRow, money, purchase);
  }

  // Build planner inputs and baseline forecast when there is an active goal.
  let plannerInputs: GoalPlannerInputs | null = null;
  let forecast: GoalForecast | null = null;
  if (goal) {
    plannerInputs = await buildPlannerInputs(db, kidId, {
      todayYmd: localDate(now),
      targetCents: goal.targetCents,
      targetDate: goal.targetDate,
      savingsCents,
    });
    forecast = forecastGoal(plannerInputs, plannerInputs.baselinePlan);
  } else if (options.suggestForNewGoal) {
    // No goal yet, so there is no target. The dialog supplies its own target for each estimate.
    plannerInputs = await buildPlannerInputs(db, kidId, {
      todayYmd: localDate(now),
      targetCents: 0,
      targetDate: localDate(now),
      savingsCents,
    });
  }

  return {
    goal,
    savingsCents,
    vaultsCents,
    countedCents,
    availableCents,
    recent: historyRows.map((r) => ({
      id: r.id,
      kind: r.kind,
      title: r.title,
      targetCents: r.target_cents,
      targetDate: r.target_date,
      status: r.status,
      createdAt: r.created_at,
      resolvedAt: r.resolved_at,
    })),
    plannerInputs,
    forecast,
    serverNow: at,
    today: localDate(now),
  };
}

// --- Planner input assembly (ADR 0041 section 2) ---

interface InvestmentVaultRow {
  matures_at: number;
  principal_cents: number;
  maturity_cents: number;
}

// Weekly ledger rows needed to compute income and spending medians.
interface LedgerWeekRow {
  week_num: number; // 0..7 index from the oldest completed Monday-to-Sunday week
  income_cents: number;
  spending_cents: number;
}

// Chore assignment row for headroom and average payout.
interface ChoreRow {
  title: string;
  value_cents: number;
  max_per_period: number;
}

// Weekly reward spending per reward title, for the "spend less" lever.
interface RewardSpendRow {
  title: string;
  total_spent_cents: number;
  week_count: number;
}

// Weekly Savings and vault purchase totals for the baseline plan.
interface SavingsHabitRow {
  total_savings_cents: number;
  savings_weeks: number;
}

interface VaultHabitRow {
  total_vault_cents: number;
  vault_weeks: number;
  avg_vault_term: number | null;
}

function plannerWindow(todayYmd: string): { eightWeeksAgo: number; currentWeekStart: number } {
  const currentMondayYmd = mondayOfWeek(todayYmd);
  const currentWeekStart = nyMidnightEpoch(currentMondayYmd);
  const eightWeeksAgo = nyMidnightEpoch(shiftYmd(currentMondayYmd, -8 * 7));
  return { eightWeeksAgo, currentWeekStart };
}

/**
 * The 4 core SQL statements needed to compute a baseline forecast (`vaults`, 8-week `ledger`,
 * `savingsHabit`, `vaultHabit`). Shared by `buildPlannerInputs`, `getGoalNudge`, and batched
 * `getGoalsForKids` so every screen computes identical figures.
 */
function prepareCorePlannerStatements(
  db: D1Database,
  kidId: number,
  eightWeeksAgo: number,
  currentWeekStart: number,
): [D1PreparedStatement, D1PreparedStatement, D1PreparedStatement, D1PreparedStatement] {
  return [
    // Active Time Vaults: for PlannerInput.vaults (household date strings via localDate).
    db
      .prepare(
        `SELECT matures_at, principal_cents, maturity_cents
         FROM investments
         WHERE kid_id = ? AND status = 'active'
         ORDER BY matures_at`,
      )
      .bind(kidId),

    // 8 completed Mon–Sun weeks of weekly income and spending aggregated in SQL.
    // Income: positive point_ledger rows, excluding internal Savings/Vault moves and transfers.
    // Spending: negative rows with the same exclusions.
    db
      .prepare(
        `WITH weeks AS (
                SELECT
                  MIN(7, CAST((created_at - ?) / 604800 AS INTEGER)) AS week_num,
                  CASE WHEN delta_cents > 0 AND ref_type NOT IN (
                    'savings_deposit', 'savings_withdraw',
                    'investment_buy', 'investment_cancel', 'investment_principal',
                    'transfer_out', 'transfer_in', 'transfer_refund',
                    'savings_interest_week', 'investment_bonus'
                  ) THEN delta_cents ELSE 0 END AS income,
                  CASE WHEN delta_cents < 0 AND ref_type NOT IN (
                    'savings_deposit', 'savings_withdraw',
                    'investment_buy', 'investment_cancel', 'investment_principal',
                    'transfer_out', 'transfer_in', 'transfer_refund'
                  ) THEN -delta_cents ELSE 0 END AS spending
                FROM point_ledger
                WHERE kid_id = ? AND created_at >= ? AND created_at < ?
              )
         SELECT week_num,
                SUM(income)   AS income_cents,
                SUM(spending) AS spending_cents
         FROM weeks
         GROUP BY week_num
         ORDER BY week_num`,
      )
      .bind(eightWeeksAgo, kidId, eightWeeksAgo, currentWeekStart),

    // 8-week total Savings deposits across completed weeks (divided by active weeks below so
    // sparse deposits are not inflated as an every-week habit).
    db
      .prepare(
        `SELECT COALESCE(SUM(delta_cents), 0) AS total_savings_cents,
                COUNT(DISTINCT MIN(7, CAST((created_at - ?) / 604800 AS INTEGER))) AS savings_weeks
         FROM savings_ledger
         WHERE kid_id = ? AND created_at >= ? AND created_at < ?
           AND ref_type IN ('savings_transfer', 'auto_save')
           AND delta_cents > 0`,
      )
      .bind(eightWeeksAgo, kidId, eightWeeksAgo, currentWeekStart),

    // 8-week total non-cancelled vault principal purchased and typical term across completed weeks.
    // Parent-gifted vaults are excluded: they are not the kid's own saving habit (ADR 0045).
    db
      .prepare(
        `SELECT COALESCE(SUM(principal_cents), 0) AS total_vault_cents,
                COUNT(DISTINCT MIN(7, CAST((created_at - ?) / 604800 AS INTEGER))) AS vault_weeks,
                (SELECT duration_days FROM investments
                 WHERE kid_id = ? AND status IN ('active', 'redeemed') AND is_gift = 0
                   AND created_at >= ? AND created_at < ?
                 GROUP BY duration_days ORDER BY COUNT(*) DESC LIMIT 1) AS avg_vault_term
         FROM investments
         WHERE kid_id = ? AND status IN ('active', 'redeemed') AND is_gift = 0
           AND created_at >= ? AND created_at < ?`,
      )
      .bind(
        eightWeeksAgo,
        kidId,
        eightWeeksAgo,
        currentWeekStart,
        kidId,
        eightWeeksAgo,
        currentWeekStart,
      ),
  ];
}

function assemblePlannerInputs(
  opts: {
    todayYmd: string;
    targetCents: number;
    targetDate: string;
    savingsCents: number;
  },
  raw: {
    vaultRows: readonly InvestmentVaultRow[];
    ledgerRows: readonly LedgerWeekRow[];
    savingsHabit: SavingsHabitRow;
    vaultHabit: VaultHabitRow;
    choreRows?: readonly ChoreRow[];
    rewardSpendRows?: readonly RewardSpendRow[];
  },
): GoalPlannerInputs {
  const choreRows = raw.choreRows ?? [];
  const rewardSpendRows = raw.rewardSpendRows ?? [];

  // Build vault list for the planner (convert epoch seconds maturity to household YYYY-MM-DD).
  const vaults: PlannerVault[] = raw.vaultRows.map((v) => ({
    maturesOn: localDate(new Date(v.matures_at * 1000)),
    principalCents: v.principal_cents,
    payoutCents: v.maturity_cents,
  }));

  // Weekly income/spending medians over up to 8 completed weeks.
  const incomeSeries = raw.ledgerRows.map((r) => r.income_cents);
  const spendingSeries = raw.ledgerRows.map((r) => r.spending_cents);
  const incomeCents = medianOf(incomeSeries);
  const slowIncomeCents = percentileOf(incomeSeries, 25);
  const spendingCents = medianOf(spendingSeries);
  const activeWeeks = Math.min(
    raw.ledgerRows.filter((r) => r.income_cents > 0 || r.spending_cents > 0).length,
    8,
  );

  // Average payout per extra chore from repeatable chores the kid has headroom on.
  const choreValueCents =
    choreRows.length > 0
      ? Math.round(choreRows.reduce((sum, r) => sum + r.value_cents, 0) / choreRows.length)
      : 0;

  // Per-chore headroom list for lever suggestions.
  const choreHeadroom = choreRows.map((r) => ({
    title: r.title,
    valueCents: r.value_cents,
    maxPerPeriod: r.max_per_period,
  }));

  // Weekly median spending per reward title for the "skip one" lever.
  const spendingBreakdown = rewardSpendRows.map((r) => ({
    title: r.title,
    weeklyMedianCents: r.week_count > 0 ? Math.round(r.total_spent_cents / r.week_count) : 0,
  }));

  // Baseline plan: average weekly Savings deposit and vault purchases over active completed weeks.
  const savingsWeeks = Math.max(activeWeeks, raw.savingsHabit.savings_weeks);
  const vaultWeeks = Math.max(activeWeeks, raw.vaultHabit.vault_weeks);
  const baselineVaultTerm = validVaultTerm(raw.vaultHabit.avg_vault_term) ?? 14;
  const baselinePlan: PlannerPlan = {
    savingsCents:
      savingsWeeks > 0 ? Math.round(raw.savingsHabit.total_savings_cents / savingsWeeks) : 0,
    vaultCents: vaultWeeks > 0 ? Math.round(raw.vaultHabit.total_vault_cents / vaultWeeks) : 0,
    vaultTermDays: baselineVaultTerm,
    extraChoresPerWeek: 0,
    spendingCents,
  };

  return {
    todayYmd: opts.todayYmd,
    targetCents: opts.targetCents,
    targetDate: opts.targetDate,
    savingsCents: opts.savingsCents,
    vaults,
    incomeCents,
    slowIncomeCents,
    choreValueCents,
    activeWeeks,
    baselinePlan,
    choreHeadroom,
    spendingBreakdown,
  };
}

/**
 * Loads the core planner inputs plus an optional extra statement (such as `addedSince` for
 * `getGoalNudge`) in a single D1 batch, skipping chore headroom and reward breakdown reads.
 */
export async function loadCorePlannerInputsWithExtra<T>(
  db: D1Database,
  kidId: number,
  opts: {
    todayYmd: string;
    targetCents: number;
    targetDate: string;
    savingsCents: number;
  },
  extraStmt: D1PreparedStatement,
): Promise<{ plannerInputs: GoalPlannerInputs; extraRows: T[] }> {
  const { eightWeeksAgo, currentWeekStart } = plannerWindow(opts.todayYmd);
  const coreStmts = prepareCorePlannerStatements(db, kidId, eightWeeksAgo, currentWeekStart);
  const [vaultRes, ledgerRes, savingsHabitRes, vaultHabitRes, extraRes] = await db.batch([
    ...coreStmts,
    extraStmt,
  ]);

  const plannerInputs = assemblePlannerInputs(opts, {
    vaultRows: (vaultRes?.results ?? []) as InvestmentVaultRow[],
    ledgerRows: (ledgerRes?.results ?? []) as LedgerWeekRow[],
    savingsHabit: (savingsHabitRes?.results?.[0] ?? {
      total_savings_cents: 0,
      savings_weeks: 0,
    }) as SavingsHabitRow,
    vaultHabit: (vaultHabitRes?.results?.[0] ?? {
      total_vault_cents: 0,
      vault_weeks: 0,
      avg_vault_term: null,
    }) as VaultHabitRow,
  });
  return { plannerInputs, extraRows: (extraRes?.results ?? []) as T[] };
}

/**
 * Loads active goal summaries and baseline forecasts for multiple kids in at most 2 D1 batches
 * total (1 batch when no kid has an active goal), eliminating N+1 loops in Parent Insights.
 */
export async function getGoalsForKids(
  db: D1Database,
  kidIds: readonly number[],
  now: Date = new Date(),
): Promise<Map<number, KidGoalForecastSummary>> {
  const out = new Map<number, KidGoalForecastSummary>();
  if (kidIds.length === 0) return out;

  const at = Math.floor(now.getTime() / 1000);
  const todayYmd = localDate(now);
  const batch1Stmts: D1PreparedStatement[] = [];
  for (const kidId of kidIds) {
    batch1Stmts.push(
      prepareUserMoneyStatement(db, kidId, at),
      prepareActiveGoalStatement(db, kidId),
    );
  }
  const batch1 = await db.batch(batch1Stmts);

  interface ActiveKidGoal {
    kidId: number;
    money: ReturnType<typeof extractMoney>;
    goalRow: GoalRow;
  }
  const activeKids: ActiveKidGoal[] = [];
  for (let i = 0; i < kidIds.length; i += 1) {
    const goalRow = (batch1[i * 2 + 1]?.results?.[0] ?? null) as GoalRow | null;
    if (!goalRow) continue;
    const money = extractMoney((batch1[i * 2]?.results?.[0] ?? null) as UserMoneyRow | null);
    activeKids.push({ kidId: kidIds[i]!, money, goalRow });
  }
  if (activeKids.length === 0) return out;

  // Batch 2: load core planner inputs (and reward purchase status when needed) for all active kids
  // in a single D1 round trip.
  const { eightWeeksAgo, currentWeekStart } = plannerWindow(todayYmd);
  const batch2Stmts: D1PreparedStatement[] = [];
  const offsets: { coreStart: number; purchaseIdx: number | null }[] = [];
  for (const entry of activeKids) {
    const coreStart = batch2Stmts.length;
    batch2Stmts.push(
      ...prepareCorePlannerStatements(db, entry.kidId, eightWeeksAgo, currentWeekStart),
    );
    let purchaseIdx: number | null = null;
    if (entry.goalRow.kind === 'reward' && entry.goalRow.reward_id !== null) {
      purchaseIdx = batch2Stmts.length;
      batch2Stmts.push(
        prepareGoalPurchaseStatement(
          db,
          entry.kidId,
          entry.goalRow.reward_id,
          entry.goalRow.created_at,
        ),
      );
    }
    offsets.push({ coreStart, purchaseIdx });
  }
  const batch2 = await db.batch(batch2Stmts);

  for (let i = 0; i < activeKids.length; i += 1) {
    const entry = activeKids[i]!;
    const { coreStart, purchaseIdx } = offsets[i]!;
    const purchase =
      purchaseIdx !== null
        ? parsePurchaseRows(
            (batch2[purchaseIdx]?.results ?? []) as { status: 'pending' | 'approved' }[],
          )
        : 'none';
    const goal = hydrateGoal(entry.goalRow, entry.money, purchase);
    const plannerInputs = assemblePlannerInputs(
      {
        todayYmd,
        targetCents: goal.targetCents,
        targetDate: goal.targetDate,
        savingsCents: entry.money.savingsCents,
      },
      {
        vaultRows: (batch2[coreStart]?.results ?? []) as InvestmentVaultRow[],
        ledgerRows: (batch2[coreStart + 1]?.results ?? []) as LedgerWeekRow[],
        savingsHabit: (batch2[coreStart + 2]?.results?.[0] ?? {
          total_savings_cents: 0,
          savings_weeks: 0,
        }) as SavingsHabitRow,
        vaultHabit: (batch2[coreStart + 3]?.results?.[0] ?? {
          total_vault_cents: 0,
          vault_weeks: 0,
          avg_vault_term: null,
        }) as VaultHabitRow,
      },
    );
    out.set(entry.kidId, {
      goal,
      savingsCents: entry.money.savingsCents,
      vaultsCents: entry.money.vaultsCents,
      countedCents: entry.money.countedCents,
      forecast: forecastGoal(plannerInputs, plannerInputs.baselinePlan),
    });
  }
  return out;
}

/**
 * Assembles the PlannerInput and baseline PlannerPlan from the last 8 completed Monday-to-Sunday
 * weeks (America/New_York). Used by GET /api/me/goal so the what-if panel can run in the browser
 * on every control change. Bounded by per-kid indexes (ADR 0002).
 */
async function buildPlannerInputs(
  db: D1Database,
  kidId: number,
  opts: {
    todayYmd: string;
    targetCents: number;
    targetDate: string;
    savingsCents: number;
  },
): Promise<GoalPlannerInputs> {
  const { eightWeeksAgo, currentWeekStart } = plannerWindow(opts.todayYmd);
  const [vaultStmt, ledgerStmt, savingsHabitStmt, vaultHabitStmt] = prepareCorePlannerStatements(
    db,
    kidId,
    eightWeeksAgo,
    currentWeekStart,
  );

  const [vaultRes, ledgerRes, choreRes, savingsHabitRes, vaultHabitRes, rewardSpendRes] =
    await db.batch([
      vaultStmt,
      ledgerStmt,
      // Repeatable assigned chores: title, effective per-kid payout, and headroom for lever suggestions.
      db
        .prepare(
          `SELECT ct.title,
                COALESCE(ca.value_cents, ct.value_cents) AS value_cents,
                ct.max_per_period
         FROM chore_assignments ca
         JOIN chore_templates ct ON ct.id = ca.template_id
         WHERE ca.kid_id = ? AND ca.starts_on <= ? AND (ca.ends_on IS NULL OR ca.ends_on >= ?)
           AND ca.kind = 'recurring' AND ct.max_per_period > 1
           AND ca.archived = 0 AND ct.archived = 0`,
        )
        .bind(kidId, opts.todayYmd, opts.todayYmd),
      savingsHabitStmt,
      vaultHabitStmt,
      // Top reward-kind spending items over the 8 completed weeks, by total amount spent descending.
      // Used by the "skip one <reward> a week" lever. At most 5 rows returned.
      db
        .prepare(
          `SELECT r.title,
                SUM(-pl.delta_cents) AS total_spent_cents,
                COUNT(DISTINCT MIN(7, CAST((pl.created_at - ?) / 604800 AS INTEGER))) AS week_count
         FROM point_ledger pl
         JOIN reward_redemptions rr ON rr.id = pl.ref_id
         JOIN rewards r ON r.id = rr.reward_id
         WHERE pl.kid_id = ? AND pl.type = 'redemption' AND pl.ref_type = 'redemption'
           AND pl.created_at >= ? AND pl.created_at < ?
         GROUP BY r.id, r.title
         ORDER BY total_spent_cents DESC
         LIMIT 5`,
        )
        .bind(eightWeeksAgo, kidId, eightWeeksAgo, currentWeekStart),
    ]);

  return assemblePlannerInputs(opts, {
    vaultRows: (vaultRes?.results ?? []) as InvestmentVaultRow[],
    ledgerRows: (ledgerRes?.results ?? []) as LedgerWeekRow[],
    choreRows: (choreRes?.results ?? []) as ChoreRow[],
    savingsHabit: (savingsHabitRes?.results?.[0] ?? {
      total_savings_cents: 0,
      savings_weeks: 0,
    }) as SavingsHabitRow,
    vaultHabit: (vaultHabitRes?.results?.[0] ?? {
      total_vault_cents: 0,
      vault_weeks: 0,
      avg_vault_term: null,
    }) as VaultHabitRow,
    rewardSpendRows: (rewardSpendRes?.results ?? []) as RewardSpendRow[],
  });
}

/** Converts a valid VaultTermDays from an arbitrary number, returning null for invalid values. */
function validVaultTerm(raw: number | null | undefined): VaultTermDays | null {
  if (raw === 14 || raw === 30 || raw === 90) return raw;
  return null;
}

/** Returns the median of an array of numbers, or 0 for an empty array. */
function medianOf(values: number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0
    ? Math.round(((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2)
    : (sorted[mid] ?? 0);
}

/** Returns the given percentile of an array of numbers, or 0 for an empty array. */
function percentileOf(values: number[], pct: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.floor((pct / 100) * (sorted.length - 1));
  return sorted[Math.max(0, Math.min(idx, sorted.length - 1))] ?? 0;
}

/**
 * What the shop says about a reward goal's reward since the goal was set. An approved request
 * means the kid bought it, a pending one means a parent has not decided yet. The goal never buys
 * anything itself (ADR 0041), it only reads the existing redemptions.
 */
async function goalPurchase(
  db: D1Database,
  kidId: number,
  rewardId: number,
  since: number,
): Promise<GoalPurchase> {
  const { results } = await prepareGoalPurchaseStatement(db, kidId, rewardId, since).all<{
    status: 'pending' | 'approved';
  }>();
  return parsePurchaseRows(results);
}

/**
 * Creates the kid's goal. One INSERT does every check, so nothing can slip in between:
 * - the person is an active kid;
 * - for a reward goal, the reward is active, offered to this kid, and priced within the cap, and
 *   the target is that reward's price right now;
 * - the client id and the "one active goal per kid" index are both unique, and a clash on either
 *   inserts nothing.
 * A retry with the same client id and the same details is a replay and reports success.
 */
export async function createGoal(
  db: D1Database,
  input: CreateGoalInput,
): Promise<CreateGoalResult> {
  const at = Math.floor(input.now.getTime() / 1000);
  const title = input.kind === 'amount' ? (input.title ?? DEFAULT_AMOUNT_GOAL_TITLE) : null;

  const insert =
    input.kind === 'amount'
      ? db
          .prepare(
            `INSERT INTO savings_goals
               (kid_id, kind, reward_id, title, target_cents, target_date, status,
                created_at, created_by, client_id)
             SELECT u.id, 'amount', NULL, ?, ?, ?, 'active', ?, ?, ?
             FROM users u
             WHERE u.id = ? AND u.role = 'kid' AND u.active = 1
             ON CONFLICT DO NOTHING`,
          )
          .bind(
            title,
            input.targetCents,
            input.targetDate,
            at,
            input.actorId,
            input.clientId,
            input.kidId,
          )
      : db
          .prepare(
            `INSERT INTO savings_goals
               (kid_id, kind, reward_id, title, target_cents, target_date, status,
                created_at, created_by, client_id)
             SELECT u.id, 'reward', r.id, substr(r.title, 1, ?), r.price_cents, ?, 'active',
                    ?, ?, ?
             FROM users u
             JOIN rewards r ON r.id = ? AND r.archived = 0 AND r.price_cents <= ?
             JOIN reward_kids rk ON rk.reward_id = r.id AND rk.kid_id = u.id
             WHERE u.id = ? AND u.role = 'kid' AND u.active = 1
               AND (r.one_time = 0 OR NOT EXISTS (
                 SELECT 1 FROM reward_redemptions rr
                 WHERE rr.kid_id = u.id AND rr.reward_id = r.id
                   AND rr.status IN ('pending', 'approved')
               ))
             ON CONFLICT DO NOTHING`,
          )
          .bind(
            MAX_GOAL_TITLE,
            input.targetDate,
            at,
            input.actorId,
            input.clientId,
            input.rewardId,
            MAX_GOAL_CENTS,
            input.kidId,
          );

  const result = await insert.run();
  if (result.meta.changes > 0) {
    return { ok: true, goalId: result.meta.last_row_id, replay: false };
  }

  // Nothing was inserted: a replay, a client id used for something else, a missing kid, a reward
  // the kid cannot pick, or a goal that is already active.
  const earlier = await db
    .prepare(
      `SELECT id, kid_id, kind, reward_id, title, target_cents, target_date
       FROM savings_goals WHERE client_id = ?`,
    )
    .bind(input.clientId)
    .first<{
      id: number;
      kid_id: number;
      kind: GoalKind;
      reward_id: number | null;
      title: string;
      target_cents: number;
      target_date: string;
    }>();
  if (earlier) {
    const same =
      earlier.kid_id === input.kidId &&
      earlier.kind === input.kind &&
      earlier.target_date === input.targetDate &&
      (input.kind === 'amount'
        ? earlier.target_cents === input.targetCents && earlier.title === title
        : earlier.reward_id === input.rewardId);
    return same
      ? { ok: true, goalId: earlier.id, replay: true }
      : { ok: false, reason: 'client_id_conflict' };
  }

  const kid = await db
    .prepare("SELECT id FROM users WHERE id = ? AND role = 'kid' AND active = 1")
    .bind(input.kidId)
    .first<{ id: number }>();
  if (!kid) return { ok: false, reason: 'not_found' };

  if (input.kind === 'reward') {
    const offered = await db
      .prepare(
        `SELECT r.id FROM rewards r
         JOIN reward_kids rk ON rk.reward_id = r.id AND rk.kid_id = ?
         WHERE r.id = ? AND r.archived = 0 AND r.price_cents <= ?
           AND (r.one_time = 0 OR NOT EXISTS (
             SELECT 1 FROM reward_redemptions rr
             WHERE rr.kid_id = rk.kid_id AND rr.reward_id = r.id
               AND rr.status IN ('pending', 'approved')
           ))`,
      )
      .bind(input.kidId, input.rewardId, MAX_GOAL_CENTS)
      .first<{ id: number }>();
    if (!offered) return { ok: false, reason: 'reward_unavailable' };
  }
  return { ok: false, reason: 'goal_exists' };
}

/**
 * Edits the kid's active goal. An amount goal may change its name, target and date. A reward goal
 * may only change its date, because its name and target follow the reward.
 */
export async function updateGoal(
  db: D1Database,
  input: {
    goalId: number;
    kidId: number;
    title?: string;
    targetCents?: number;
    targetDate?: string;
  },
): Promise<UpdateGoalResult> {
  const row = await db
    .prepare('SELECT kind, status FROM savings_goals WHERE id = ? AND kid_id = ?')
    .bind(input.goalId, input.kidId)
    .first<{ kind: GoalKind; status: GoalStatus }>();
  if (!row) return { ok: false, reason: 'not_found' };
  if (row.status !== 'active') return { ok: false, reason: 'not_active' };
  if (row.kind === 'reward' && (input.title !== undefined || input.targetCents !== undefined)) {
    return { ok: false, reason: 'invalid_input' };
  }

  const result = await db
    .prepare(
      `UPDATE savings_goals
       SET title = COALESCE(?, title),
           target_cents = COALESCE(?, target_cents),
           target_date = COALESCE(?, target_date)
       WHERE id = ? AND kid_id = ? AND status = 'active'`,
    )
    .bind(
      input.title ?? null,
      input.targetCents ?? null,
      input.targetDate ?? null,
      input.goalId,
      input.kidId,
    )
    .run();
  return result.meta.changes > 0 ? { ok: true } : { ok: false, reason: 'not_active' };
}

/**
 * Marks the kid's active goal completed (the Celebrate or Done tap). It only works once the goal
 * is reached, or the shop shows the reward bought, so a tap cannot finish a goal early. It moves
 * no money.
 */
export async function completeGoal(
  db: D1Database,
  input: { goalId: number; kidId: number; actorId: number; now: Date },
): Promise<ResolveGoalResult> {
  const row = await db
    .prepare('SELECT status FROM savings_goals WHERE id = ? AND kid_id = ?')
    .bind(input.goalId, input.kidId)
    .first<{ status: GoalStatus }>();
  if (!row) return { ok: false, reason: 'not_found' };
  if (row.status !== 'active') return { ok: false, reason: 'not_active' };

  // One active goal per kid (unique index), so the active goal is this one.
  // Lightweight read only: skips recent goals, 8-week planner queries, and forecast simulation.
  const { goal } = await getKidGoalState(db, input.kidId, input.now);
  if (!goal || goal.id !== input.goalId) return { ok: false, reason: 'not_active' };
  if (!goal.reached && goal.purchase !== 'approved') return { ok: false, reason: 'not_reached' };

  return resolveGoal(db, { ...input, status: 'completed' });
}

/** Cancels the kid's active goal ("I changed my mind"). It moves no money. */
export async function cancelGoal(
  db: D1Database,
  input: { goalId: number; kidId: number; actorId: number; now: Date },
): Promise<ResolveGoalResult> {
  return resolveGoal(db, { ...input, status: 'cancelled' });
}

// Sets a final status on an active goal. A zero-row update means it is missing or already final.
async function resolveGoal(
  db: D1Database,
  input: {
    goalId: number;
    kidId: number;
    actorId: number;
    now: Date;
    status: 'completed' | 'cancelled';
  },
): Promise<ResolveGoalResult> {
  const at = Math.floor(input.now.getTime() / 1000);
  const result = await db
    .prepare(
      `UPDATE savings_goals
       SET status = ?, resolved_at = ?, resolved_by = ?
       WHERE id = ? AND kid_id = ? AND status = 'active'`,
    )
    .bind(input.status, at, input.actorId, input.goalId, input.kidId)
    .run();
  if (result.meta.changes > 0) return { ok: true };

  const existing = await db
    .prepare('SELECT 1 AS found FROM savings_goals WHERE id = ? AND kid_id = ?')
    .bind(input.goalId, input.kidId)
    .first<{ found: number }>();
  return { ok: false, reason: existing ? 'not_active' : 'not_found' };
}
