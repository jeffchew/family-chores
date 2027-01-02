// Display helpers for chores. Permanent.
// Why it exists: the API speaks cents, ISO weekday numbers and YYYY-MM-DD dates, but people read
// dollars, day names and short dates. Keeping the conversions in one place means the builder and
// the kid list show the same text.
// Run by: the browser, imported by the chore views.

// How a recurring chore repeats, as the API sends it. Weekday numbers are ISO: 1 = Monday to 7 = Sunday.
export type Cadence =
  | { type: 'daily' }
  | { type: 'weekdays'; days: number[] }
  | { type: 'weekly' }
  | { type: 'monthly' };

// Day names indexed by ISO weekday (1 = Monday). Index 0 is unused.
export const WEEKDAY_NAMES = ['', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];

/** Cents to a dollar string, for example 50 -> "$0.50". */
export function formatDollars(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

/** Formats the price range across a tiered chore's options, e.g. "$0.25–$1.00". */
export function formatTierPriceRange(tiers: readonly { valueCents: number }[]): string {
  if (tiers.length === 0) return formatDollars(0);
  let min = tiers[0]!.valueCents;
  let max = tiers[0]!.valueCents;
  for (const t of tiers) {
    if (t.valueCents < min) min = t.valueCents;
    if (t.valueCents > max) max = t.valueCents;
  }
  return min === max ? formatDollars(min) : `${formatDollars(min)}–${formatDollars(max)}`;
}

/**
 * Dollar text typed by a person to whole cents, or null when it is not a valid amount.
 * Accepts "5", "5.5", "5.50" and "$5". Rejects negatives, more than two decimals and blanks,
 * so a typo never turns into a surprise payout.
 */
export function parseDollars(text: string): number | null {
  const match = /^\$?(\d+)(?:\.(\d{1,2}))?$/.exec(text.trim());
  if (!match) return null;
  const cents = Number(match[1]) * 100 + Number((match[2] ?? '').padEnd(2, '0'));
  return Number.isSafeInteger(cents) ? cents : null;
}

/**
 * When someone types whole dollars >= $10 (for example "65" meaning 65¢), suggests the cent value
 * so they can fix the decimal point in one tap (#27, #29).
 */
export function suggestCentsFromDollarsTypo(cents: number): number | null {
  if (cents >= 1000 && cents <= 99_900 && cents % 100 === 0) {
    return cents / 100;
  }
  return null;
}

/** A cadence in words, for example "Mon, Wed, Fri". */
export function describeCadence(cadence: Cadence | null): string {
  if (!cadence) return 'One time';
  switch (cadence.type) {
    case 'daily':
      return 'Every day';
    case 'weekly':
      return 'Every week';
    case 'monthly':
      return 'Every month';
    case 'weekdays':
      return cadence.days.map((d) => WEEKDAY_NAMES[d] ?? '').join(', ');
  }
}

// Static UTC formatters for calendar dates that never shift with the household time zone.
const utcShortDateFormatter = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});
const utcLongDateFormatter = new Intl.DateTimeFormat('en-US', {
  weekday: 'short',
  month: 'short',
  day: 'numeric',
  timeZone: 'UTC',
});
const utcMonthLongYearFormatter = new Intl.DateTimeFormat('en-US', {
  month: 'long',
  year: 'numeric',
  timeZone: 'UTC',
});

/** A YYYY-MM-DD date as a short readable date, for example "Nov 26". No time zone is applied. */
export function formatDate(date: string): string {
  const [y = 0, m = 1, d = 1] = date.split('-').map(Number);
  // Built at noon UTC and printed in UTC so the day never shifts with the viewer's time zone.
  return utcShortDateFormatter.format(new Date(Date.UTC(y, m - 1, d, 12)));
}

// Default household time zone until GET /api/me reports the Worker's configured `HOUSEHOLD_TIME_ZONE`.
const DEFAULT_HOUSEHOLD_TIME_ZONE = 'America/New_York';
let householdTimeZone = DEFAULT_HOUSEHOLD_TIME_ZONE;

interface HouseholdFormatters {
  ymd: Intl.DateTimeFormat;
  dateTime: Intl.DateTimeFormat;
  dateTimeWithYear: Intl.DateTimeFormat;
  time: Intl.DateTimeFormat;
  monthYear: Intl.DateTimeFormat;
  dateWithYear: Intl.DateTimeFormat;
}

const householdFormattersCache = new Map<string, HouseholdFormatters>();

function householdFormattersFor(tz: string): HouseholdFormatters {
  let cached = householdFormattersCache.get(tz);
  if (!cached) {
    cached = {
      ymd: new Intl.DateTimeFormat('en-US', {
        timeZone: tz,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
      }),
      dateTime: new Intl.DateTimeFormat('en-US', {
        month: 'short',
        day: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        timeZone: tz,
      }),
      dateTimeWithYear: new Intl.DateTimeFormat('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        hour: 'numeric',
        minute: '2-digit',
        timeZone: tz,
      }),
      time: new Intl.DateTimeFormat('en-US', {
        hour: 'numeric',
        minute: '2-digit',
        timeZone: tz,
      }),
      monthYear: new Intl.DateTimeFormat('en-US', {
        month: 'short',
        year: 'numeric',
        timeZone: tz,
      }),
      dateWithYear: new Intl.DateTimeFormat('en-US', {
        month: 'short',
        day: 'numeric',
        year: 'numeric',
        timeZone: tz,
      }),
    };
    householdFormattersCache.set(tz, cached);
  }
  return cached;
}

/** Returns the active household IANA time zone synced from the Worker. */
export function getHouseholdTimeZone(): string {
  return householdTimeZone;
}

/** Updates the browser's household time zone from `GET /api/me` (falls back safely if invalid). */
export function setHouseholdTimeZone(tz: string | undefined): string {
  const candidate = tz?.trim() || DEFAULT_HOUSEHOLD_TIME_ZONE;
  if (candidate === householdTimeZone) return householdTimeZone;
  try {
    householdFormattersFor(candidate);
    householdTimeZone = candidate;
  } catch {
    householdTimeZone = DEFAULT_HOUSEHOLD_TIME_ZONE;
  }
  return householdTimeZone;
}

/**
 * Today's date (YYYY-MM-DD) in the household's time zone, with an optional shift in days.
 * Why the zone matters: the Worker refuses dates after its own "today", so the date picker must
 * agree with it even if a device is set to another zone.
 */
export function householdToday(offsetDays = 0, now: Date = new Date()): string {
  const parts = householdFormattersFor(householdTimeZone).ymd.formatToParts(now);
  const pick = (type: string): string => parts.find((p) => p.type === type)?.value ?? '';
  const [y, m, d] = [Number(pick('year')), Number(pick('month')), Number(pick('day'))];
  // Whole-day shift on a UTC date, so daylight saving never skews it.
  return new Date(Date.UTC(y, m - 1, d + offsetDays)).toISOString().slice(0, 10);
}

/** A YYYY-MM-DD date as the picker's mm/dd/yyyy text. */
export function toPickerDate(date: string): string {
  const [y = '', m = '', d = ''] = date.split('-');
  return `${m}/${d}/${y}`;
}

/** A Date from the picker (local midnight of the chosen day) as YYYY-MM-DD, using local parts. */
export function fromPickerDate(date: Date): string {
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** A YYYY-MM-DD date with the weekday, for example "Wed, Nov 25". */
export function formatLongDate(date: string): string {
  const [y = 0, m = 1, d = 1] = date.split('-').map(Number);
  return utcLongDateFormatter.format(new Date(Date.UTC(y, m - 1, d, 12)));
}

/** A UTC epoch-seconds time as household local text, for example "Nov 26, 4:05 PM". */
export function formatDateTime(epochSeconds: number): string {
  return householdFormattersFor(householdTimeZone).dateTime.format(new Date(epochSeconds * 1000));
}

/** A UTC epoch-seconds time with year in household local time, e.g. "Nov 26, 2026, 4:05 PM". */
export function formatDateTimeWithYear(epochSeconds: number): string {
  return householdFormattersFor(householdTimeZone).dateTimeWithYear.format(
    new Date(epochSeconds * 1000),
  );
}

/** A UTC epoch-seconds time as household local clock time, for example "4:05 PM". */
export function formatTime(epochSeconds: number): string {
  return householdFormattersFor(householdTimeZone).time.format(new Date(epochSeconds * 1000));
}

/** A UTC epoch-seconds time as month and year in household local time, e.g. "Dec 2026". */
export function formatMonthYear(epochSeconds: number): string {
  return householdFormattersFor(householdTimeZone).monthYear.format(new Date(epochSeconds * 1000));
}

/** A UTC epoch-seconds time as short date with year in household local time, e.g. "Dec 24, 2026". */
export function formatDateWithYear(epochSeconds: number): string {
  return householdFormattersFor(householdTimeZone).dateWithYear.format(
    new Date(epochSeconds * 1000),
  );
}

/**
 * Parent review card subtitle for a pending chore: the day/period the chore is for, plus when it
 * was submitted so two entries sent minutes apart stand out from morning vs evening repeats.
 */
export function formatPendingChoreDescription(
  periodKey: string,
  dueOn: string | null,
  submittedAt: number,
): string {
  const period = formatChorePeriod(periodKey, dueOn);
  const sentDay = householdToday(0, new Date(submittedAt * 1000));
  const sentText =
    /^\d{4}-\d{2}-\d{2}$/.test(periodKey) && periodKey === sentDay
      ? formatTime(submittedAt)
      : formatDateTime(submittedAt);
  return `${period} · Sent ${sentText}`;
}

/**
 * What day or period a chore is for, as short text for the Home cards (ADR 0014 amendment).
 * Why it exists: the time a request was sent is not the day the chore was done, and a late send
 * makes them differ. A daily chore reads "Thu, Nov 26"; a weekly one "Week ending Sun, Nov 29";
 * a monthly one "November 2026". A one-time chore reads "One-time chore", with its due date
 * when it has one.
 */
export function formatChorePeriod(periodKey: string, dueOn: string | null): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(periodKey)) return formatLongDate(periodKey);
  if (/^\d{4}-W\d{2}$/.test(periodKey) && dueOn) return `Week ending ${formatLongDate(dueOn)}`;
  if (/^\d{4}-\d{2}$/.test(periodKey)) {
    const [y = 0, m = 1] = periodKey.split('-').map(Number);
    return utcMonthLongYearFormatter.format(new Date(Date.UTC(y, m - 1, 1, 12)));
  }
  return dueOn ? `One-time chore, due ${formatLongDate(dueOn)}` : 'One-time chore';
}

/**
 * True when a dated chore is for a day before the day the activity was recorded (sent, approved or
 * paid). History uses it to flag entries that sit under a later day than the one they are for.
 * One-time chores have no day, so they are never flagged.
 */
export function isForEarlierDay(
  periodKey: string,
  dueOn: string | null,
  epochSeconds: number,
): boolean {
  if (!/^\d{4}-/.test(periodKey) || dueOn === null) return false;
  return dueOn < householdToday(0, new Date(epochSeconds * 1000));
}

/**
 * History card subtitle for a chore: the day it is for first, then when the recorded action
 * happened, for example "For Sun, Dec 13 · Approved Dec 14, 4:05 PM". The two dates are labelled
 * because a late send makes them differ and an unlabelled pair reads as a mistake.
 * @param action What happened at `epochSeconds`, for example "Approved", "Sent" or "Paid".
 */
export function formatChoreHistoryDescription(
  periodKey: string,
  dueOn: string | null,
  epochSeconds: number,
  action: string,
): string {
  const period = formatChorePeriod(periodKey, dueOn);
  const forText = /^\d{4}-/.test(periodKey) ? `For ${period}` : period;
  return `${forText} · ${action} ${formatDateTime(epochSeconds)}`;
}
