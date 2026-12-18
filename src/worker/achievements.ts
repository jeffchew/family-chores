// Pure calculation engine for weekly habit streaks, per-chore achievement badges, and reusable
// countdown challenges (ADR 0036, spec section 5.14). Permanent.
//
// Why pure: keeping all calendar-week math, consecutive-day/week streak detection, badge progress,
// and challenge status logic free of D1 and free of real clocks lets unit tests verify edge cases
// (week boundaries, late approvals, starts_on cutoff, archived badges, multi-week stacking) cleanly.
import { localDate } from './recurrence';

/** Allowed weekly habit target range (distinct approved days per Mon–Sun week). */
export const MIN_WEEKLY_TARGET_DAYS = 3;
export const MAX_WEEKLY_TARGET_DAYS = 7;

/**
 * Allowed monthly streak targets for weekly chores:
 * - 0 = "Every week" (auto-adjusts to 4 in 4-week months and 5 in 5-week months)
 * - 3 or 4 = fixed minimum distinct ISO Mon–Sun weeks completed in the month
 */
export const ALLOWED_MONTHLY_TARGET_WEEKS = [0, 3, 4] as const;
export type MonthlyTargetWeeks = (typeof ALLOWED_MONTHLY_TARGET_WEEKS)[number];

/** Allowed custom streak artwork themes stored on chore_templates.streak_theme. */
export const STREAK_THEMES = ['flame', 'reading', 'piano', 'typing', 'toilet', 'sink'] as const;
export type StreakTheme = (typeof STREAK_THEMES)[number];

export function isStreakTheme(value: unknown): value is StreakTheme {
  return typeof value === 'string' && (STREAK_THEMES as readonly string[]).includes(value);
}

/** Sanity bounds for badge thresholds and challenge targets. */
export const MAX_BADGE_THRESHOLD = 3650;
export const MAX_CHALLENGE_TARGET = 500;
export const MAX_ACHIEVEMENT_BONUS_CENTS = 100_000; // $1,000.00

/** point_ledger ref_type constants for ADR 0036 instant payouts. */
export const REF_HABIT_WEEK_BONUS = 'habit_week_bonus';
export const REF_HABIT_MONTH_BONUS = 'habit_month_bonus';
export const REF_CHORE_BADGE = 'chore_badge';
export const REF_COUNTDOWN_CHALLENGE = 'countdown_challenge';

export type ChoreBadgeMetric = 'day_streak' | 'total_completions' | 'weekly_streak';

export const CHORE_BADGE_METRICS: readonly ChoreBadgeMetric[] = [
  'day_streak',
  'total_completions',
  'weekly_streak',
];

const MS_PER_DAY = 86_400_000;
const YMD_RE = /^\d{4}-\d{2}-\d{2}$/;
const ISO_WEEK_RE = /^(\d{4})-W(\d{2})$/;
const MONTH_KEY_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

/** True for a valid YYYY-MM calendar month string. */
export function isMonthKey(value: unknown): value is string {
  return typeof value === 'string' && MONTH_KEY_RE.test(value);
}

/** Converts a YYYY-MM-DD local date into whole days since 1970-01-01. */
export function ymdToDayNumber(ymd: string): number {
  const [y = 1970, m = 1, d = 1] = ymd.split('-').map(Number);
  return Date.UTC(y, m - 1, d) / MS_PER_DAY;
}

/** Converts a whole day number back into YYYY-MM-DD. */
export function dayNumberToYmd(dayNum: number): string {
  return new Date(dayNum * MS_PER_DAY).toISOString().slice(0, 10);
}

/** Adds signed whole calendar days to a YYYY-MM-DD date. */
export function shiftYmd(ymd: string, deltaDays: number): string {
  return dayNumberToYmd(ymdToDayNumber(ymd) + deltaDays);
}

/** Whole calendar days from `fromYmd` to `toYmd` (positive when toYmd is later). */
export function diffYmdDays(fromYmd: string, toYmd: string): number {
  return ymdToDayNumber(toYmd) - ymdToDayNumber(fromYmd);
}

/**
 * Returns the Monday YYYY-MM-DD of the Monday-to-Sunday calendar week containing `ymd`.
 * Matches ISO week numbering used in recurrence.ts and savings.ts (Mon = 0 .. Sun = 6).
 */
export function weekStartMonday(ymd: string): string {
  const dayNum = ymdToDayNumber(ymd);
  // 1970-01-01 was Thursday (offset 3 from Monday).
  const offsetFromMonday = (((dayNum + 3) % 7) + 7) % 7;
  return dayNumberToYmd(dayNum - offsetFromMonday);
}

/** Returns the Sunday YYYY-MM-DD of the Monday-to-Sunday week starting at `mondayYmd`. */
export function weekEndSunday(mondayYmd: string): string {
  return shiftYmd(mondayYmd, 6);
}

/**
 * Returns the YYYY-MM calendar month that owns the Mon–Sun week starting at `mondayYmd`, using
 * the ISO-week Thursday rule (a week belongs to the month holding 4+ of its 7 days). Every
 * calendar month cleanly owns 4 or 5 full Mon–Sun weeks with zero overlaps or partial weeks.
 */
export function weekMonthKey(mondayYmd: string): string {
  return shiftYmd(mondayYmd, 3).slice(0, 7);
}

/** Returns all sorted Monday YYYY-MM-DD week starts belonging to `monthKey` (4 or 5 weeks). */
export function monthWeeks(monthKey: string): string[] {
  const [year = 1970, month = 1] = monthKey.split('-').map(Number);
  const firstDayNum = Date.UTC(year, month - 1, 1) / MS_PER_DAY;
  // Find the first Thursday (ISO weekday 4; 1970-01-01 = day 0 was Thursday, so dayNum % 7 === 0).
  const offsetToThu = (((0 - firstDayNum) % 7) + 7) % 7;
  let thuNum = firstDayNum + offsetToThu;
  const mondays: string[] = [];
  while (dayNumberToYmd(thuNum).slice(0, 7) === monthKey) {
    mondays.push(dayNumberToYmd(thuNum - 3));
    thuNum += 7;
  }
  return mondays;
}

/** Converts YYYY-MM to a sequential integer month index for consecutive-month streak math. */
function monthKeyToIndex(monthKey: string): number {
  const [y = 1970, m = 1] = monthKey.split('-').map(Number);
  return y * 12 + (m - 1);
}

/** Returns the previous calendar month YYYY-MM before `monthKey`. */
export function prevMonthKey(monthKey: string): string {
  const [y = 1970, m = 1] = monthKey.split('-').map(Number);
  if (m === 1) return `${String(y - 1).padStart(4, '0')}-12`;
  return `${String(y).padStart(4, '0')}-${String(m - 1).padStart(2, '0')}`;
}

/** Converts an ISO week key like "2026-W51" to its Monday YYYY-MM-DD (or null if invalid). */
export function isoWeekKeyToMonday(periodKey: string): string | null {
  const match = ISO_WEEK_RE.exec(periodKey);
  if (!match) return null;
  const year = Number(match[1]);
  const week = Number(match[2]);
  if (week < 1 || week > 53) return null;
  // ISO week 1 always contains January 4.
  const week1Monday = weekStartMonday(`${String(year).padStart(4, '0')}-01-04`);
  return shiftYmd(week1Monday, (week - 1) * 7);
}

/**
 * Determines which local calendar day an approved submission belongs to.
 * Daily and weekday occurrences carry YYYY-MM-DD in period_key, and weekly occurrences carry an
 * ISO week key YYYY-Www (resolved to that week's Monday), so late parent approvals still credit
 * the exact day/week the chore was for; monthly/adhoc occurrences fall back to submitted_at
 * converted to America/New_York.
 */
export function effectiveSubmissionDay(periodKey: string, submittedAtSeconds: number): string {
  if (YMD_RE.test(periodKey)) return periodKey;
  const isoMonday = isoWeekKeyToMonday(periodKey);
  if (isoMonday) return isoMonday;
  return localDate(new Date(submittedAtSeconds * 1000));
}

export interface ApprovedSubmissionPoint {
  templateId: number;
  effectiveDay: string;
  tierLabel?: string | null;
}

/**
 * Filters a chore's approved submissions to only those matching a badge's `qualifyingTiers`
 * (case-insensitive). When `qualifyingTiers` is null or empty, every submission day qualifies.
 */
export function filterSubmissionDaysByTiers(
  submissions: readonly { effectiveDay: string; tierLabel?: string | null }[],
  qualifyingTiers: readonly string[] | null | undefined,
): string[] {
  if (!qualifyingTiers || qualifyingTiers.length === 0) {
    return submissions.map((s) => s.effectiveDay);
  }
  const allowed = new Set(qualifyingTiers.map((t) => t.trim().toLowerCase()));
  const days: string[] = [];
  for (const s of submissions) {
    if (s.tierLabel && allowed.has(s.tierLabel.trim().toLowerCase())) {
      days.push(s.effectiveDay);
    }
  }
  return days;
}

export interface ClaimableHabitWeek {
  weekStart: string;
  weekEnd: string;
  completedDays: number;
  targetDays: number;
  bonusCents: number;
}

export interface EvaluatedWeeklyHabit {
  thisWeekStart: string;
  thisWeekEnd: string;
  thisWeekCompletedDays: number;
  /** 7 booleans for Monday..Sunday of the current calendar week. */
  thisWeekDays: boolean[];
  /** Consecutive weeks hitting targetDays (including current week if already met). */
  currentWeekStreak: number;
  /** Best consecutive-week run hitting targetDays since habitStartedOn. */
  bestWeekStreak: number;
  /** Completed prior weeks meeting targetDays with bonus > 0 that have not been claimed yet. */
  claimableWeeks: ClaimableHabitWeek[];
}

/**
 * Evaluates a kid's weekly habit progress, multi-week streak, and unclaimed completed weeks for
 * one chore template.
 *
 * Only weeks whose Monday >= mondayOf(habitStartedOn) qualify so enabling weekly tracking on an
 * existing chore never generates surprise retroactive payouts.
 */
export function evaluateWeeklyHabit(params: {
  approvedDays: readonly string[];
  weeklyTargetDays: number;
  weeklyBonusCents: number;
  habitStartedOn: string;
  claimedWeekStarts: ReadonlySet<string>;
  today: string;
}): EvaluatedWeeklyHabit {
  const {
    approvedDays,
    weeklyTargetDays,
    weeklyBonusCents,
    habitStartedOn,
    claimedWeekStarts,
    today,
  } = params;

  const currentWeekStart = weekStartMonday(today);
  const currentWeekEnd = weekEndSunday(currentWeekStart);
  const minWeekStart = weekStartMonday(habitStartedOn);

  // Deduplicate days per Monday week_start.
  const daysByWeek = new Map<string, Set<string>>();
  for (const day of approvedDays) {
    const monday = weekStartMonday(day);
    if (monday < minWeekStart || monday > currentWeekStart) continue;
    let set = daysByWeek.get(monday);
    if (!set) {
      set = new Set<string>();
      daysByWeek.set(monday, set);
    }
    set.add(day);
  }

  // Current week Mon..Sun indicators.
  const currentWeekSet = daysByWeek.get(currentWeekStart) ?? new Set<string>();
  const thisWeekDays: boolean[] = [];
  for (let i = 0; i < 7; i += 1) {
    thisWeekDays.push(currentWeekSet.has(shiftYmd(currentWeekStart, i)));
  }
  const thisWeekCompletedDays = currentWeekSet.size;

  // Weeks that met weeklyTargetDays (sorted ascending by weekStart).
  const metWeeks: string[] = [];
  const claimableWeeks: ClaimableHabitWeek[] = [];

  const allWeeksSorted = [...daysByWeek.keys()].sort();
  for (const weekStart of allWeeksSorted) {
    const count = daysByWeek.get(weekStart)!.size;
    if (count >= weeklyTargetDays) {
      metWeeks.push(weekStart);
      if (
        weekStart < currentWeekStart &&
        weeklyBonusCents > 0 &&
        !claimedWeekStarts.has(weekStart)
      ) {
        claimableWeeks.push({
          weekStart,
          weekEnd: weekEndSunday(weekStart),
          completedDays: count,
          targetDays: weeklyTargetDays,
          bonusCents: weeklyBonusCents,
        });
      }
    }
  }

  // Compute best and current consecutive-week streaks across metWeeks.
  const metSet = new Set(metWeeks);
  let bestWeekStreak = 0;
  let run = 0;
  let prevWeekNum: number | null = null;
  for (const weekStart of metWeeks) {
    const weekNum = Math.floor(ymdToDayNumber(weekStart) / 7);
    if (prevWeekNum !== null && weekNum === prevWeekNum + 1) {
      run += 1;
    } else {
      run = 1;
    }
    if (run > bestWeekStreak) bestWeekStreak = run;
    prevWeekNum = weekNum;
  }

  let currentWeekStreak = 0;
  let cursor = metSet.has(currentWeekStart) ? currentWeekStart : shiftYmd(currentWeekStart, -7);
  while (metSet.has(cursor)) {
    currentWeekStreak += 1;
    cursor = shiftYmd(cursor, -7);
  }

  return {
    thisWeekStart: currentWeekStart,
    thisWeekEnd: currentWeekEnd,
    thisWeekCompletedDays,
    thisWeekDays,
    currentWeekStreak,
    bestWeekStreak,
    claimableWeeks,
  };
}

export interface ClaimableHabitMonth {
  monthKey: string;
  completedWeeks: number;
  targetWeeks: number;
  totalWeeks: number;
  bonusCents: number;
}

export interface EvaluatedMonthlyHabit {
  thisMonthKey: string;
  thisMonthTotalWeeks: number;
  thisMonthTargetWeeks: number;
  thisMonthCompletedWeeks: number;
  /** 4 or 5 booleans for each Mon–Sun week belonging to the current calendar month. */
  thisMonthWeeks: boolean[];
  /** 0-based index of the current Mon–Sun week inside `thisMonthWeeks`. */
  thisMonthCurrentWeekIndex: number;
  /** Consecutive months meeting the monthly target (including current month if already met). */
  currentMonthStreak: number;
  /** Best consecutive-month run meeting the target since habitStartedOn. */
  bestMonthStreak: number;
  /** Completed prior months meeting target with bonus > 0 not yet claimed. */
  claimableMonths: ClaimableHabitMonth[];
}

/**
 * Evaluates a kid's monthly streak progress (for weekly chores), multi-month streak, and unclaimed
 * completed months for one chore template.
 *
 * `monthlyTargetWeeks === 0` means "Every week" and automatically resolves to 4 in 4-week months
 * and 5 in 5-week months. Only months >= monthOf(habitStartedOn) qualify (no retroactive back-pay).
 */
export function evaluateMonthlyHabit(params: {
  approvedDays: readonly string[];
  monthlyTargetWeeks: MonthlyTargetWeeks;
  monthlyBonusCents: number;
  habitStartedOn: string;
  claimedMonthKeys: ReadonlySet<string>;
  today: string;
}): EvaluatedMonthlyHabit {
  const {
    approvedDays,
    monthlyTargetWeeks,
    monthlyBonusCents,
    habitStartedOn,
    claimedMonthKeys,
    today,
  } = params;

  const currentWeekStart = weekStartMonday(today);
  const currentMonthKey = weekMonthKey(currentWeekStart);
  const minMonthKey = weekMonthKey(weekStartMonday(habitStartedOn));

  // Deduplicate completed week Mondays per calendar month.
  const weeksByMonth = new Map<string, Set<string>>();
  for (const day of approvedDays) {
    const monday = weekStartMonday(day);
    const month = weekMonthKey(monday);
    if (month < minMonthKey || month > currentMonthKey) continue;
    let set = weeksByMonth.get(month);
    if (!set) {
      set = new Set<string>();
      weeksByMonth.set(month, set);
    }
    set.add(monday);
  }

  const currentMonthMondays = monthWeeks(currentMonthKey);
  const thisMonthTotalWeeks = currentMonthMondays.length;
  const thisMonthTargetWeeks =
    monthlyTargetWeeks === 0
      ? thisMonthTotalWeeks
      : Math.min(monthlyTargetWeeks, thisMonthTotalWeeks);
  const currentMonthSet = weeksByMonth.get(currentMonthKey) ?? new Set<string>();
  const thisMonthWeeks = currentMonthMondays.map((m) => currentMonthSet.has(m));
  const thisMonthCompletedWeeks = currentMonthSet.size;
  const thisMonthCurrentWeekIndex = currentMonthMondays.indexOf(currentWeekStart);

  const metMonths: string[] = [];
  const claimableMonths: ClaimableHabitMonth[] = [];
  const allMonthsSorted = [...weeksByMonth.keys()].sort();
  for (const m of allMonthsSorted) {
    const totalWeeks = monthWeeks(m).length;
    const targetWeeks =
      monthlyTargetWeeks === 0 ? totalWeeks : Math.min(monthlyTargetWeeks, totalWeeks);
    const completedWeeks = weeksByMonth.get(m)!.size;
    if (completedWeeks >= targetWeeks) {
      metMonths.push(m);
      if (m < currentMonthKey && monthlyBonusCents > 0 && !claimedMonthKeys.has(m)) {
        claimableMonths.push({
          monthKey: m,
          completedWeeks,
          targetWeeks,
          totalWeeks,
          bonusCents: monthlyBonusCents,
        });
      }
    }
  }

  const metSet = new Set(metMonths);
  let bestMonthStreak = 0;
  let run = 0;
  let prevIdx: number | null = null;
  for (const m of metMonths) {
    const idx = monthKeyToIndex(m);
    if (prevIdx !== null && idx === prevIdx + 1) {
      run += 1;
    } else {
      run = 1;
    }
    if (run > bestMonthStreak) bestMonthStreak = run;
    prevIdx = idx;
  }

  let currentMonthStreak = 0;
  let cursor = metSet.has(currentMonthKey) ? currentMonthKey : prevMonthKey(currentMonthKey);
  while (metSet.has(cursor)) {
    currentMonthStreak += 1;
    cursor = prevMonthKey(cursor);
  }

  return {
    thisMonthKey: currentMonthKey,
    thisMonthTotalWeeks,
    thisMonthTargetWeeks,
    thisMonthCompletedWeeks,
    thisMonthWeeks,
    thisMonthCurrentWeekIndex,
    currentMonthStreak,
    bestMonthStreak,
    claimableMonths,
  };
}

/**
 * Computes best and current consecutive-day streak across unique local calendar days on or after
 * `startsOn`. Current streak remains active through `today` until midnight even if today has not
 * been completed yet.
 */
export function computeDayStreakSince(
  approvedDays: readonly string[],
  startsOn: string,
  today: string,
): { currentDayStreak: number; bestDayStreak: number } {
  const uniqueNums = new Set<number>();
  const minNum = ymdToDayNumber(startsOn);
  const todayNum = ymdToDayNumber(today);
  for (const day of approvedDays) {
    const num = ymdToDayNumber(day);
    if (num >= minNum && num <= todayNum) uniqueNums.add(num);
  }
  if (uniqueNums.size === 0) return { currentDayStreak: 0, bestDayStreak: 0 };

  const sorted = [...uniqueNums].sort((a, b) => a - b);
  let bestDayStreak = 1;
  let run = 1;
  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i]! === sorted[i - 1]! + 1) {
      run += 1;
      if (run > bestDayStreak) bestDayStreak = run;
    } else {
      run = 1;
    }
  }

  let currentDayStreak = 0;
  let cursor = uniqueNums.has(todayNum) ? todayNum : todayNum - 1;
  while (uniqueNums.has(cursor)) {
    currentDayStreak += 1;
    cursor -= 1;
  }
  return { currentDayStreak, bestDayStreak };
}

/**
 * Evaluates a kid's progress toward one per-chore achievement badge, counting ONLY approved
 * completions within [startsOn, min(today, endsOn)] (ADR 0036).
 */
export function evaluateChoreBadgeProgress(params: {
  metric: ChoreBadgeMetric;
  threshold: number;
  startsOn: string;
  /** Optional inclusive end date for seasonal badges (null = open-ended). */
  endsOn?: string | null;
  today: string;
  /** All approved submission effective days for this chore template (may contain duplicates). */
  submissionDays: readonly string[];
  /** Needed only when metric === 'weekly_streak'. */
  weeklyTargetDays: number | null;
}): { progress: number; qualified: boolean } {
  const {
    metric,
    threshold,
    startsOn,
    endsOn = null,
    today,
    submissionDays,
    weeklyTargetDays,
  } = params;

  if (today < startsOn) return { progress: 0, qualified: false };
  const effectiveEnd = endsOn !== null && endsOn < today ? endsOn : today;

  if (metric === 'total_completions') {
    // At most 1 completion credit per chore per calendar day (prevents multi-submit farming).
    const uniqueDays = new Set<string>();
    for (const day of submissionDays) {
      if (day >= startsOn && day <= effectiveEnd) uniqueDays.add(day);
    }
    return { progress: uniqueDays.size, qualified: uniqueDays.size >= threshold };
  }

  if (metric === 'day_streak') {
    const { bestDayStreak } = computeDayStreakSince(submissionDays, startsOn, effectiveEnd);
    return { progress: bestDayStreak, qualified: bestDayStreak >= threshold };
  }

  // weekly_streak: requires a weekly target (if removed, cannot qualify further).
  if (!weeklyTargetDays || weeklyTargetDays < MIN_WEEKLY_TARGET_DAYS) {
    return { progress: 0, qualified: false };
  }
  const boundedDays = submissionDays.filter((d) => d >= startsOn && d <= effectiveEnd);
  const { bestWeekStreak } = evaluateWeeklyHabit({
    approvedDays: boundedDays,
    weeklyTargetDays,
    weeklyBonusCents: 0,
    habitStartedOn: startsOn,
    claimedWeekStarts: new Set(),
    today: effectiveEnd,
  });
  return { progress: bestWeekStreak, qualified: bestWeekStreak >= threshold };
}

export type CountdownChallengeStatus = 'upcoming' | 'active' | 'claimable' | 'claimed' | 'ended';

/** Evaluates a kid's progress and status for one dated Countdown Challenge. */
export function evaluateCountdownChallenge(params: {
  startsOn: string;
  endsOn: string;
  targetCount: number;
  /** Empty set means any approved chore counts; non-empty means only those templateIds count. */
  qualifyingTemplateIds: ReadonlySet<number>;
  submissions: readonly ApprovedSubmissionPoint[];
  claimed: boolean;
  today: string;
}): {
  completedCount: number;
  daysLeft: number;
  status: CountdownChallengeStatus;
} {
  const { startsOn, endsOn, targetCount, qualifyingTemplateIds, submissions, claimed, today } =
    params;

  // Deduplicate by (templateId, effectiveDay): doing the same chore twice in one day counts once,
  // while doing different qualifying chores on the same day counts once per chore.
  const counted = new Set<string>();
  for (const s of submissions) {
    if (s.effectiveDay < startsOn || s.effectiveDay > endsOn) continue;
    if (qualifyingTemplateIds.size > 0 && !qualifyingTemplateIds.has(s.templateId)) continue;
    counted.add(`${s.templateId}:${s.effectiveDay}`);
  }
  const completedCount = counted.size;

  const rawDaysLeft = diffYmdDays(today, endsOn);
  const daysLeft = Math.max(0, rawDaysLeft);

  let status: CountdownChallengeStatus;
  if (claimed) {
    status = 'claimed';
  } else if (completedCount >= targetCount) {
    status = 'claimable';
  } else if (today < startsOn) {
    status = 'upcoming';
  } else if (today > endsOn) {
    status = 'ended';
  } else {
    status = 'active';
  }

  return { completedCount, daysLeft, status };
}
