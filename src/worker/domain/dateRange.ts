// Pure calendar-day window and local-midnight epoch helpers for history, insights, and chat
// queries. Permanent.
//
// Why in `domain/`: `rangeWindow`, `rangeDays`, and `nyDayStartEpoch` are pure date math with no
// SQL or bindings, so lifting them out of `repositories/` lets multiple repositories and tests
// share one canonical implementation.
import { getTimeZone, isLocalDate, localDate } from './recurrence';
import { nyMidnightEpoch, shiftYmd } from './savings';

export type HistoryRange = '1' | 'yesterday' | '7' | '30' | '90' | 'all';

/**
 * Converts a validated household calendar date (`YYYY-MM-DD`) into the exact UTC epoch second at
 * local midnight (00:00:00), or null when `day` is not a real calendar date.
 */
export function nyDayStartEpoch(day: string, tz: string = getTimeZone()): number | null {
  if (!isLocalDate(day)) return null;
  return nyMidnightEpoch(day, tz);
}

/**
 * Returns the UTC epoch `[startEpoch, endEpoch)` window in household calendar days, or nulls when
 * unbounded:
 * - `'1'` (Today): today 00:00 through tomorrow 00:00 (exclusive).
 * - `'yesterday'`: yesterday 00:00 through today 00:00 (exclusive).
 * - `'7'` / `'30'` / `'90'`: N calendar days including today starting at 00:00.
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
 * The same window as `rangeWindow`, as household calendar days `[startDay, endDay)` (`YYYY-MM-DD`),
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
