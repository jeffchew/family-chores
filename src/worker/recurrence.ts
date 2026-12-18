// The recurrence engine: decides which chore occurrences should exist right now. Permanent.
//
// Why: an assignment says "Take out trash, every day" or "Vacuum, once a week". Something has to
// turn that into concrete, dated rows (occurrences) that a kid can tick off. Keeping that decision
// in one pure function (no database, no real clock) means it can be tested exhaustively for the
// awkward cases: daylight saving changes, month ends, leap years and the Monday week start.
// See spec section 5.3 and docs/architecture.md section 5.
//
// Used by: the occurrence generator (a later slice of Phase 3), which inserts what this returns
// with INSERT OR IGNORE so running it twice never creates duplicates.
//
// Design note: only the "what is today's date in New York" step needs a time zone. After that
// every calculation is on plain YYYY-MM-DD strings turned into whole day numbers, so a 23-hour or
// 25-hour day can never skew the maths.

/** Default household time zone when `HOUSEHOLD_TIME_ZONE` is not configured. */
export const DEFAULT_TIME_ZONE = 'America/New_York';

/** Backward-compatible default time zone constant. Prefer `getTimeZone()` for live config. */
export const TIME_ZONE = DEFAULT_TIME_ZONE;

let activeTimeZone = DEFAULT_TIME_ZONE;

/** Returns the active household IANA time zone (configured from `HOUSEHOLD_TIME_ZONE`). */
export function getTimeZone(): string {
  return activeTimeZone;
}

/**
 * Sets the active household IANA time zone for the Worker isolate. Fast no-op when unchanged;
 * falls back to `DEFAULT_TIME_ZONE` if blank or not a valid IANA time zone identifier.
 */
export function setTimeZone(tz: string | undefined): string {
  const candidate = tz?.trim() || DEFAULT_TIME_ZONE;
  if (candidate === activeTimeZone) return activeTimeZone;
  try {
    dateFormatterFor(candidate);
    activeTimeZone = candidate;
  } catch {
    activeTimeZone = DEFAULT_TIME_ZONE;
  }
  return activeTimeZone;
}

/**
 * How often a recurring chore comes up.
 * - daily: every day.
 * - weekdays: only on the listed days. 1 = Monday ... 7 = Sunday (ISO numbering).
 * - weekly: once per Monday-to-Sunday week, on any day.
 * - monthly: once per calendar month, on any day.
 */
export type Cadence =
  | { type: 'daily' }
  | { type: 'weekdays'; days: number[] }
  | { type: 'weekly' }
  | { type: 'monthly' };

/**
 * The parts of an assignment the engine needs. Mirrors the chore_assignments columns (the
 * database layer maps `starts_on` to `startsOn` and so on). Dates are local YYYY-MM-DD strings.
 */
export interface RecurrenceInput {
  kind: 'recurring' | 'adhoc';
  /** Required when kind is 'recurring'. Ignored for ad-hoc chores. */
  cadence: Cadence | null;
  /** First local day the assignment is active. Ignored for ad-hoc chores. */
  startsOn: string;
  /** Last local day the assignment is active, or null for no end. Ignored for ad-hoc chores. */
  endsOn: string | null;
  /** Optional due date for an ad-hoc chore. Ignored for recurring chores. */
  dueOn: string | null;
}

/** One occurrence that should exist. Maps onto a chore_occurrences row. */
export interface PlannedOccurrence {
  /** Deterministic key, unique per assignment, so a repeat insert is a harmless no-op. */
  periodKey: string;
  /**
   * Last local day of the period. For recurring chores the occurrence expires after this day.
   * For ad-hoc chores it is just the optional due date and never causes expiry.
   */
  dueOn: string | null;
}

/**
 * Checks and normalizes a cadence that came from outside (a request body or the cadence_json
 * column). Why here: the column comment in migrations/0003_chores.sql says cadence_json is
 * validated against the Cadence type, so the one validator lives next to the type.
 *
 * Weekday lists are de-duplicated and sorted so two equal cadences always look the same.
 *
 * @returns A clean Cadence, or null if the value is not a valid one.
 */
export function parseCadence(value: unknown): Cadence | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  const input = value as Record<string, unknown>;
  switch (input.type) {
    case 'daily':
      return { type: 'daily' };
    case 'weekly':
      return { type: 'weekly' };
    case 'monthly':
      return { type: 'monthly' };
    case 'weekdays': {
      const days = input.days;
      if (!Array.isArray(days) || days.length < 1 || days.length > 7) return null;
      const valid = days.every(
        (d) => typeof d === 'number' && Number.isInteger(d) && d >= 1 && d <= 7,
      );
      if (!valid) return null;
      return { type: 'weekdays', days: [...new Set(days as number[])].sort((a, b) => a - b) };
    }
    default:
      return null;
  }
}

const MS_PER_DAY = 86_400_000;

/** Fixed period key for the single occurrence of an ad-hoc chore. */
export const ADHOC_PERIOD_KEY = 'adhoc';

/**
 * Converts a local YYYY-MM-DD string into a whole number of days since 1970-01-01.
 * Why: adding or subtracting whole days is exact, with no clock or DST involved.
 */
function toDayNumber(ymd: string): number {
  const [y = 1970, m = 1, d = 1] = ymd.split('-').map(Number);
  return Date.UTC(y, m - 1, d) / MS_PER_DAY;
}

/** Converts a day number back into a YYYY-MM-DD string. */
function fromDayNumber(dayNumber: number): string {
  return new Date(dayNumber * MS_PER_DAY).toISOString().slice(0, 10);
}

/**
 * True for a real calendar date written as YYYY-MM-DD. Why the round trip: a regex alone would
 * accept 2026-02-31, but converting to a day number and back changes it to 2026-03-03, so the
 * strings differ and the date is rejected.
 */
export function isLocalDate(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(value) &&
    fromDayNumber(toDayNumber(value)) === value
  );
}

/**
 * ISO weekday for a day number: 1 = Monday ... 7 = Sunday.
 * 1970-01-01 (day 0) was a Thursday, hence the +3 offset.
 */
function isoWeekday(dayNumber: number): number {
  return ((((dayNumber + 3) % 7) + 7) % 7) + 1;
}

/**
 * The local calendar date (YYYY-MM-DD) for an instant in the given time zone.
 * Why: this is the one place the time zone matters. Midnight in New York is 05:00 UTC in winter
 * and 04:00 UTC in summer, so the date cannot be taken from the UTC value directly.
 *
 * @param now The instant to convert. Tests pass a fixed value, production passes the real time.
 */
// Reuse Intl.DateTimeFormat per timezone: instantiating one per row in analytics/achievements
// loops costs ~14x more CPU and risks Cloudflare Workers Free's 10 ms CPU ceiling.
const dateFormatters = new Map<string, Intl.DateTimeFormat>();

function dateFormatterFor(tz: string): Intl.DateTimeFormat {
  let fmt = dateFormatters.get(tz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    dateFormatters.set(tz, fmt);
  }
  return fmt;
}

export function localDate(now: Date, tz: string = activeTimeZone): string {
  const parts = dateFormatterFor(tz).formatToParts(now);
  const pick = (type: string): string => parts.find((p) => p.type === type)?.value ?? '';
  return `${pick('year')}-${pick('month')}-${pick('day')}`;
}

/**
 * ISO 8601 week key such as "2026-W48". Weeks start on Monday and belong to the year that holds
 * their Thursday, so 2027-01-01 (a Friday) is still in "2026-W53".
 */
function weekKey(dayNumber: number): string {
  const monday = dayNumber - (isoWeekday(dayNumber) - 1);
  const thursday = monday + 3;
  const year = Number(fromDayNumber(thursday).slice(0, 4));
  const firstOfYear = toDayNumber(`${year}-01-01`);
  const week = Math.floor((thursday - firstOfYear) / 7) + 1;
  return `${year}-W${String(week).padStart(2, '0')}`;
}

/**
 * Last day of the Monday-to-Sunday week containing the given day.
 */
function weekEnd(dayNumber: number): number {
  return dayNumber + (7 - isoWeekday(dayNumber));
}

/**
 * Last day of the calendar month containing the given local date.
 * Why: using day 0 of the next month lets the Date constructor handle 28, 29, 30 and 31 day
 * months and leap years for us.
 */
function monthEnd(ymd: string): number {
  const [y = 1970, m = 1] = ymd.split('-').map(Number);
  return Date.UTC(y, m, 0) / MS_PER_DAY;
}

/**
 * How many days back a kid (or a parent viewing as a kid) can look (ADR 0012). 30 days is a month
 * of history, enough to check "did I do it last Tuesday?" without generating rows forever.
 */
export const LOOKBACK_DAYS = 30;

/**
 * How many days back a missed chore can still be sent late (ADR 0014). A week is long enough to
 * remember a forgotten chore, short enough that old days stay settled. A kid can still look back
 * further (LOOKBACK_DAYS), but those days are view only.
 */
export const LATE_SEND_DAYS = 7;

/** Adds (or subtracts) whole days to a local YYYY-MM-DD date. Exact, no clock or DST involved. */
export function addDays(ymd: string, days: number): string {
  return fromDayNumber(toDayNumber(ymd) + days);
}

/**
 * Checks the optional `?date=` of a chores request and returns the day to show.
 *
 * Why here: both chore routes (the kid's own and the parent's "View as kid") must accept exactly
 * the same dates, so the rule lives in one place (ADR 0012). Today and the 30 days before it are
 * allowed. Future days are refused: nothing exists for them yet, and there is nothing to show.
 *
 * @param raw The query value, or undefined when the caller did not send one (means today).
 * @param now The injected clock.
 * @returns The local date to show, or null if the value is not a real date in the allowed range.
 */
export function resolveChoreDate(
  raw: string | undefined,
  now: Date,
  tz: string = activeTimeZone,
): string | null {
  const today = localDate(now, tz);
  if (raw === undefined) return today;
  if (!isLocalDate(raw)) return null;
  if (raw > today || raw < addDays(today, -LOOKBACK_DAYS)) return null;
  return raw;
}

/**
 * Checks the day a reward purchase is for and returns it (ADR 0022). A kid can buy for today or
 * for a day up to LATE_SEND_DAYS (7) back, for the case "I bought it yesterday and forgot to ask".
 * Future days are refused, and so are days older than the late window, which stay settled.
 *
 * @param raw The body value, or undefined when the caller did not send one (means today).
 * @param now The injected clock.
 * @returns The local date the purchase counts for, or null if it is not a real date in range.
 */
export function resolveBuyDate(
  raw: unknown,
  now: Date,
  tz: string = activeTimeZone,
): string | null {
  const today = localDate(now, tz);
  if (raw === undefined) return today;
  if (!isLocalDate(raw)) return null;
  if (raw > today || raw < addDays(today, -LATE_SEND_DAYS)) return null;
  return raw;
}

/**
 * The period keys an occurrence can have if its period contains the given day: the day itself
 * (daily and selected-weekdays chores), its ISO week, and its month. Why: to list "what was on
 * this day" the repository looks rows up by these keys instead of recomputing every assignment.
 */
export function periodKeysForDay(ymd: string): string[] {
  return [ymd, weekKey(toDayNumber(ymd)), ymd.slice(0, 7)];
}

/**
 * Works out the occurrence that should exist for an assignment on a given local day.
 *
 * Only the period containing that day is returned. An assignment is active for a period when
 * the period overlaps the starts_on to ends_on range, so a weekly chore that starts on a
 * Wednesday is still available that same week, and a daily chore does not exist on days before
 * it started. Ad-hoc chores have one row regardless of the day.
 *
 * Callers must skip archived assignments themselves. This function knows nothing about the
 * database, and whether an ad-hoc chore is already done is also a database matter.
 *
 * @param assignment The cadence and date range.
 * @param day The local YYYY-MM-DD day to plan for. Callers pass today, or a past day (ADR 0012).
 * @returns Zero or one planned occurrences. An array so a future cadence can return several.
 */
export function occurrencesForDate(assignment: RecurrenceInput, day: string): PlannedOccurrence[] {
  // Ad-hoc chores have exactly one occurrence, created as soon as the assignment exists.
  if (assignment.kind === 'adhoc') {
    return [{ periodKey: ADHOC_PERIOD_KEY, dueOn: assignment.dueOn }];
  }

  const cadence = assignment.cadence;
  if (!cadence) return [];

  const today = day;
  const todayNumber = toDayNumber(today);

  // Work out the period's first day, last day and key for this cadence.
  let periodStart: number;
  let periodEnd: number;
  let periodKey: string;

  switch (cadence.type) {
    case 'daily':
      periodStart = todayNumber;
      periodEnd = todayNumber;
      periodKey = today;
      break;
    case 'weekdays':
      // A selected-weekdays chore only exists on the chosen days. On other days there is nothing.
      if (!cadence.days.includes(isoWeekday(todayNumber))) return [];
      periodStart = todayNumber;
      periodEnd = todayNumber;
      periodKey = today;
      break;
    case 'weekly':
      periodStart = todayNumber - (isoWeekday(todayNumber) - 1);
      periodEnd = weekEnd(todayNumber);
      periodKey = weekKey(todayNumber);
      break;
    case 'monthly':
      periodStart = toDayNumber(`${today.slice(0, 7)}-01`);
      periodEnd = monthEnd(today);
      periodKey = today.slice(0, 7);
      break;
  }

  // The period must overlap the assignment's active range.
  if (periodEnd < toDayNumber(assignment.startsOn)) return [];
  if (assignment.endsOn !== null && periodStart > toDayNumber(assignment.endsOn)) return [];

  return [{ periodKey, dueOn: fromDayNumber(periodEnd) }];
}

/**
 * Works out the occurrences that should exist for an assignment at the given moment: the
 * occurrence for the household's current local day.
 *
 * Missed chores are ignored with no carryover (spec 5.3), so only the current period is created
 * here. Looking at an earlier day goes through occurrencesForDate (ADR 0012).
 *
 * @param assignment The cadence and date range.
 * @param now The injected clock. Pass a fixed Date in tests.
 * @param tz IANA time zone, defaulting to the household's.
 */
export function occurrencesFor(
  assignment: RecurrenceInput,
  now: Date,
  tz: string = activeTimeZone,
): PlannedOccurrence[] {
  return occurrencesForDate(assignment, localDate(now, tz));
}

/**
 * Whether an open occurrence has run out of time and should be marked expired.
 *
 * Why: a missed recurring chore simply lapses (spec 5.3). Ad-hoc chores stay open until done or
 * archived, so a passed due date never expires them.
 *
 * Note this only answers the date question. An occurrence with a pending submission must stay
 * reviewable, so the caller checks for that before changing its status.
 *
 * @param kind The assignment kind the occurrence belongs to.
 * @param dueOn The occurrence's last local day (YYYY-MM-DD), or null.
 * @param now The injected clock.
 * @param tz IANA time zone, defaulting to the household's.
 */
export function isExpired(
  kind: 'recurring' | 'adhoc',
  dueOn: string | null,
  now: Date,
  tz: string = activeTimeZone,
): boolean {
  if (kind === 'adhoc' || dueOn === null) return false;
  return dueOn < localDate(now, tz);
}
