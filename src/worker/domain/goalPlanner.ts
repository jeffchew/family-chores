// Savings goal planner: the deterministic forecast behind kid goals (ADR 0041 sections 2 to 4).
// Permanent.
//
// Why a pure module: the same inputs must always give the same plan, every figure is an integer
// cent, and a wrong number in a kid's money plan costs trust, so this is plain arithmetic that
// Vitest can check exactly. No database, clock, `fetch` or Gemini: the caller passes today's New
// York date as text and everything else as numbers.
//
// Mirrored in src/web/goalPlanner.ts so the what-if panel can rerun it in the browser on every
// control change. The web bundle cannot import from src/worker, so there are two copies. They are
// identical from the first `import` line down, and only this comment differs.
// tests/goalPlanner.test.ts runs the same fixtures through both and also compares that code, so
// they cannot drift. The Worker copy is authoritative for anything it returns or stores.
import {
  INVESTMENT_AMOUNT_PRESETS_CENTS,
  INVESTMENT_TERM_PRESETS,
  MAX_ACTIVE_INVESTMENTS,
} from './investments';
import { SAVINGS_INTEREST_CAP_CENTS, SAVINGS_WEEKLY_RATE_BPS } from './savings';

/** Longest run, in days: 3 years. Also the furthest a goal's target date can be. */
export const PLANNER_HORIZON_DAYS = 1095;

/** Fewer completed weeks with any activity than this makes the forecast an "early estimate". */
export const LOW_CONFIDENCE_WEEKS = 4;

/** A projected date this many days (or more) before the target date is `ahead`. */
export const AHEAD_DAYS = 7;

export type VaultTermDays = 14 | 30 | 90;
export type GoalStatus = 'reached' | 'ahead' | 'on_track' | 'behind';
export type GoalConfidence = 'low' | 'normal';

/** A Time Vault the kid already has running. Dates are America/New_York `YYYY-MM-DD`. */
export interface PlannerVault {
  maturesOn: string;
  principalCents: number;
  /** Principal plus bonus, paid when the vault matures. */
  payoutCents: number;
}

/** What the Worker knows about the kid and the goal. */
export interface PlannerInput {
  /** Today in America/New_York. */
  todayYmd: string;
  targetCents: number;
  targetDate: string;
  /** `users.savings_cents`. */
  savingsCents: number;
  /** Active Time Vaults. */
  vaults: readonly PlannerVault[];
  /** Median weekly income: positive money, minus internal moves, transfers and interest. */
  incomeCents: number;
  /** 25th percentile weekly income, for the slow-weeks line. */
  slowIncomeCents: number;
  /** Average payout of one extra chore, used when the plan adds chores. */
  choreValueCents: number;
  /** Completed weeks, out of the last 8, that had any activity. */
  activeWeeks: number;
}

/** The four weekly numbers being forecast (ADR 0041 section 2), plus weekly spending. */
export interface PlannerPlan {
  /** Planned deposit into Savings each Monday. */
  savingsCents: number;
  /** Planned Time Vault money each Monday, packed into $5/$10/$20/$50 vaults. */
  vaultCents: number;
  vaultTermDays: VaultTermDays;
  /** Extra chores a week, each paying `choreValueCents`. */
  extraChoresPerWeek: number;
  /** Median weekly spending. The what-if can lower it. */
  spendingCents: number;
}

export interface SeriesPoint {
  /** Days after today. */
  day: number;
  date: string;
  /** Savings plus active Time Vault principal, in cents. */
  countedCents: number;
}

export interface MaturityMarker {
  date: string;
  principalCents: number;
  bonusCents: number;
}

/** One run of the plan. */
export interface Projection {
  /** Days after today when the target is first met, or null when it never is within the run. */
  reachedDay: number | null;
  /** The date for `reachedDay`. */
  projectedDate: string | null;
  /** Counted money every 7 days, ending at the day the target is met or the run ends. */
  series: SeriesPoint[];
  /** Vault payouts that happened in the run. */
  maturities: MaturityMarker[];
  /** Counted money on the target date (or on the day the target was met, if sooner). */
  countedAtTargetCents: number;
  /** How much of the plan the week cannot afford. The run uses the affordable part. */
  overBudgetCents: number;
}

export interface GoalForecast {
  status: GoalStatus;
  confidence: GoalConfidence;
  /** Expected case, from median income. */
  expected: Projection;
  /** Same plan with 25th percentile income. Equal to `expected` when the plan is safe. */
  slow: Projection;
  /** Same deposits with no interest and no vault bonuses. */
  noGrowth: Projection;
  /** Cents still missing on the target date at the expected pace (0 unless behind). */
  gapCents: number;
  /** Smallest whole-dollar weekly Savings deposit that reaches the target by the target date. */
  weeklyNeededCents: number | null;
  overBudgetCents: number;
  /** A vault, existing or planned, pays out after the target date. */
  vaultMaturesAfterTarget: boolean;
}

interface SimOptions {
  /** Weekly income used for what the week can afford. */
  incomeCents: number;
  /** False drops Savings interest and vault bonuses. */
  growth: boolean;
  /** True deposits the plan in full, whatever the kid earns. Used to find the weekly pace. */
  ignoreBudget: boolean;
  /** Run no longer than this many days. */
  maxDays: number;
}

const MS_PER_DAY = 86_400_000;

function dayNumber(ymd: string): number {
  const [y = 1970, m = 1, d = 1] = ymd.split('-').map(Number);
  return Date.UTC(y, m - 1, d) / MS_PER_DAY;
}

function ymdOf(dayNum: number): string {
  return new Date(dayNum * MS_PER_DAY).toISOString().slice(0, 10);
}

/** True when the day number is a Monday (1970-01-01 was a Thursday). */
function isMonday(dayNum: number): boolean {
  return (((dayNum + 3) % 7) + 7) % 7 === 0;
}

/** Shifts a `YYYY-MM-DD` date by whole days. */
export function addDaysYmd(ymd: string, days: number): string {
  return ymdOf(dayNumber(ymd) + days);
}

/** Whole days from `fromYmd` to `toYmd`. Negative when `toYmd` is earlier. */
export function daysBetweenYmd(fromYmd: string, toYmd: string): number {
  return dayNumber(toYmd) - dayNumber(fromYmd);
}

function wholeCents(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0;
}

/** Savings interest for one Monday: 1% of the balance counted up to $500, floored to cents. */
function weeklyInterestCents(savingsCents: number): number {
  return Math.floor(
    (Math.min(savingsCents, SAVINGS_INTEREST_CAP_CENTS) * SAVINGS_WEEKLY_RATE_BPS) / 10_000,
  );
}

// Largest first, so packing the most money into the 10 vaults a kid can have running.
const DESCENDING_VAULT_PRESETS_CENTS = [...INVESTMENT_AMOUNT_PRESETS_CENTS].sort((a, b) => b - a);

interface RunningVault {
  maturesOn: number;
  principalCents: number;
  bonusCents: number;
}

/** Runs the plan day by day, until the target is met, the horizon or `maxDays`. */
function simulate(input: PlannerInput, plan: PlannerPlan, options: SimOptions): Projection {
  const todayNum = dayNumber(input.todayYmd);
  const targetNum = dayNumber(input.targetDate);
  const targetCents = wholeCents(input.targetCents);
  const targetDay = Math.max(0, targetNum - todayNum);
  const horizon = Math.min(PLANNER_HORIZON_DAYS, options.maxDays);

  const affordableCents = options.ignoreBudget
    ? Number.POSITIVE_INFINITY
    : Math.max(
        0,
        wholeCents(options.incomeCents) +
          wholeCents(plan.extraChoresPerWeek) * wholeCents(input.choreValueCents) -
          wholeCents(plan.spendingCents),
      );
  const plannedSavings = wholeCents(plan.savingsCents);
  const plannedVault = wholeCents(plan.vaultCents);
  const overBudgetCents = options.ignoreBudget
    ? 0
    : Math.max(0, plannedSavings + plannedVault - affordableCents);
  const weeklySavings = Math.min(plannedSavings, affordableCents);
  const weeklyVault = Math.min(plannedVault, affordableCents - weeklySavings);
  const term = INVESTMENT_TERM_PRESETS.find((t) => t.durationDays === plan.vaultTermDays);

  let savings = wholeCents(input.savingsCents);
  const vaults: RunningVault[] = input.vaults.map((v) => ({
    maturesOn: dayNumber(v.maturesOn),
    principalCents: wholeCents(v.principalCents),
    bonusCents: options.growth
      ? Math.max(0, wholeCents(v.payoutCents) - wholeCents(v.principalCents))
      : 0,
  }));
  let vaultPrincipal = vaults.reduce((sum, v) => sum + v.principalCents, 0);

  const series: SeriesPoint[] = [];
  const maturities: MaturityMarker[] = [];
  const point = (day: number, counted: number): SeriesPoint => ({
    day,
    date: ymdOf(todayNum + day),
    countedCents: counted,
  });

  let counted = savings + vaultPrincipal;
  series.push(point(0, counted));
  let countedAtTarget = counted;
  let reachedDay: number | null = counted >= targetCents ? 0 : null;

  for (let day = 1; reachedDay === null && day <= horizon; day += 1) {
    const dayNum = todayNum + day;

    // Vaults that mature today pay principal plus bonus into Savings (assumed redeemed at once).
    for (let i = vaults.length - 1; i >= 0; i -= 1) {
      const vault = vaults[i]!;
      if (vault.maturesOn > dayNum) continue;
      savings += vault.principalCents + vault.bonusCents;
      vaultPrincipal -= vault.principalCents;
      maturities.push({
        date: ymdOf(dayNum),
        principalCents: vault.principalCents,
        bonusCents: vault.bonusCents,
      });
      vaults.splice(i, 1);
    }

    if (isMonday(dayNum)) {
      // Interest first (assumed redeemed weekly), then this week's deposits.
      if (options.growth) savings += weeklyInterestCents(savings);
      savings += weeklySavings;
      if (term && weeklyVault > 0) {
        let remaining = weeklyVault;
        for (const preset of DESCENDING_VAULT_PRESETS_CENTS) {
          while (remaining >= preset && vaults.length < MAX_ACTIVE_INVESTMENTS) {
            remaining -= preset;
            vaults.push({
              maturesOn: dayNum + term.durationDays,
              principalCents: preset,
              bonusCents: options.growth ? Math.round((preset * term.bonusBps) / 10_000) : 0,
            });
            vaultPrincipal += preset;
          }
        }
      }
    }

    counted = savings + vaultPrincipal;
    if (counted >= targetCents) reachedDay = day;
    if (day <= targetDay) countedAtTarget = counted;
    if (day % 7 === 0 && reachedDay === null) series.push(point(day, counted));
  }

  // The last point is where the run stopped: the day the target was met, or the end of the run.
  const lastDay = reachedDay ?? horizon;
  if (series[series.length - 1]!.day !== lastDay && lastDay > 0)
    series.push(point(lastDay, counted));

  return {
    reachedDay,
    projectedDate: reachedDay === null ? null : ymdOf(todayNum + reachedDay),
    series,
    maturities,
    countedAtTargetCents: countedAtTarget,
    overBudgetCents,
  };
}

/** Projects the plan with the kid's own income and spending. */
export function projectPlan(
  input: PlannerInput,
  plan: PlannerPlan,
  growth = true,
  incomeCents = input.incomeCents,
): Projection {
  return simulate(input, plan, {
    incomeCents,
    growth,
    ignoreBudget: false,
    maxDays: PLANNER_HORIZON_DAYS,
  });
}

/**
 * Smallest constant weekly Savings deposit, in whole dollars, that reaches the target by the
 * target date, counting the Time Vaults the kid already has and Savings interest. It deposits on
 * every Monday after today and ignores what the kid can afford, so the caller can compare the pace
 * with what the kid usually has left over. Returns 0 when no new deposit is needed, and null when
 * no deposit can do it (the target date is today or comes before the next Monday).
 */
export function findWeeklyPace(input: PlannerInput): number | null {
  const maxDays = Math.max(0, daysBetweenYmd(input.todayYmd, input.targetDate));
  const reaches = (dollars: number): boolean =>
    simulate(
      input,
      {
        savingsCents: dollars * 100,
        vaultCents: 0,
        vaultTermDays: 14,
        extraChoresPerWeek: 0,
        spendingCents: 0,
      },
      { incomeCents: 0, growth: true, ignoreBudget: true, maxDays },
    ).reachedDay !== null;

  if (reaches(0)) return 0;
  // One deposit of the whole target always does it, if there is a Monday to deposit on.
  let high = Math.ceil(wholeCents(input.targetCents) / 100);
  if (!reaches(high)) return null;
  let low = 0;
  while (high - low > 1) {
    const mid = Math.floor((low + high) / 2);
    if (reaches(mid)) high = mid;
    else low = mid;
  }
  return high * 100;
}

/** One-time extra deposits the weekly nudge tries, smallest first (ADR 0041 section 5a). */
export const EXTRA_NUDGE_CENTS = [100, 200, 500] as const;

/** What a one-time extra deposit this week would do for the goal. */
export interface ExtraNudge {
  /** The extra deposit, in cents. */
  cents: number;
  /** Whole days sooner than the plan without it. At least 1. */
  daysSooner: number;
  /** Extra counted money on the target date beyond the deposit itself (interest it earns). */
  interestCents: number;
}

/**
 * The smallest one-time extra deposit ($1, $2 or $5) that reaches the goal at least 1 day sooner
 * than a constant weekly deposit of `weeklyPaceCents` does. An amount over half of
 * `availableSpendableCents` is skipped, so the nudge never drains the kid. Returns null when no
 * amount moves the date by a whole day, or when the plan never reaches the goal, because the app
 * never states a benefit it has not computed.
 */
export function findExtraNudge(
  input: PlannerInput,
  weeklyPaceCents: number,
  availableSpendableCents: number,
): ExtraNudge | null {
  const maxDays = Math.max(0, daysBetweenYmd(input.todayYmd, input.targetDate));
  const plan: PlannerPlan = {
    savingsCents: wholeCents(weeklyPaceCents),
    vaultCents: 0,
    vaultTermDays: 14,
    extraChoresPerWeek: 0,
    spendingCents: 0,
  };
  const run = (extraCents: number, targetCents: number): Projection =>
    simulate({ ...input, savingsCents: input.savingsCents + extraCents, targetCents }, plan, {
      incomeCents: 0,
      growth: true,
      ignoreBudget: true,
      maxDays,
    });

  const base = run(0, input.targetCents);
  if (base.reachedDay === null) return null;
  const halfAvailable = Math.floor(wholeCents(availableSpendableCents) / 2);
  for (const cents of EXTRA_NUDGE_CENTS) {
    if (cents > halfAvailable) break;
    const withExtra = run(cents, input.targetCents);
    if (withExtra.reachedDay === null) continue;
    const sooner = base.reachedDay - withExtra.reachedDay;
    if (sooner < 1) continue;
    // A target that is never met keeps both runs going to the target date, so the two can be
    // compared on that day.
    const never = Number.MAX_SAFE_INTEGER;
    const interestCents = Math.max(
      0,
      run(cents, never).countedAtTargetCents - run(0, never).countedAtTargetCents - cents,
    );
    return { cents, daysSooner: sooner, interestCents };
  }
  return null;
}

/** `reached` when already there, else by how the expected date compares with the target date. */
export function classifyStatus(
  countedCents: number,
  targetCents: number,
  projectedDate: string | null,
  targetDate: string,
): GoalStatus {
  if (countedCents >= targetCents) return 'reached';
  if (projectedDate === null) return 'behind';
  const daysEarly = daysBetweenYmd(projectedDate, targetDate);
  if (daysEarly >= AHEAD_DAYS) return 'ahead';
  return daysEarly >= 0 ? 'on_track' : 'behind';
}

/** The full goal forecast: expected, slow weeks and no growth, with status and confidence. */
export function forecastGoal(input: PlannerInput, plan: PlannerPlan): GoalForecast {
  const expected = projectPlan(input, plan);
  const slow = projectPlan(input, plan, true, Math.min(input.slowIncomeCents, input.incomeCents));
  const noGrowth = projectPlan(input, plan, false);

  const startCounted = expected.series[0]!.countedCents;
  const status = classifyStatus(
    startCounted,
    input.targetCents,
    expected.projectedDate,
    input.targetDate,
  );

  const targetDay = daysBetweenYmd(input.todayYmd, input.targetDate);
  const firstMonday = (() => {
    let day = 1;
    while (!isMonday(dayNumber(input.todayYmd) + day)) day += 1;
    return day;
  })();
  const planBuysVault = wholeCents(plan.vaultCents) > 0;
  const vaultMaturesAfterTarget =
    input.vaults.some((v) => daysBetweenYmd(input.targetDate, v.maturesOn) > 0) ||
    (planBuysVault && firstMonday + plan.vaultTermDays > targetDay);

  return {
    status,
    confidence: input.activeWeeks < LOW_CONFIDENCE_WEEKS ? 'low' : 'normal',
    expected,
    slow,
    noGrowth,
    gapCents:
      status === 'behind' ? Math.max(0, input.targetCents - expected.countedAtTargetCents) : 0,
    weeklyNeededCents: status === 'behind' ? findWeeklyPace(input) : null,
    overBudgetCents: expected.overBudgetCents,
    vaultMaturesAfterTarget,
  };
}

/**
 * Days a what-if reaches the goal sooner than the baseline (negative when later). Null when
 * either one never reaches it, because there is nothing to compare.
 */
export function daysSooner(baseline: Projection, whatIf: Projection): number | null {
  if (baseline.reachedDay === null || whatIf.reachedDay === null) return null;
  return baseline.reachedDay - whatIf.reachedDay;
}

/**
 * A reward goal is ready to buy when Savings plus available Spendable cover the price
 * (ADR 0041 section 1). Time Vault money does not count until it has matured.
 */
export function isRewardReadyToBuy(
  savingsCents: number,
  availableSpendableCents: number,
  priceCents: number,
): boolean {
  return (
    priceCents > 0 && wholeCents(savingsCents) + wholeCents(availableSpendableCents) >= priceCents
  );
}
