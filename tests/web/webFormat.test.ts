// Tests for the display and parsing helpers in src/web/format.ts. Permanent.
//
// Why: every dollar a parent types goes through `parseDollars` on its way to whole cents, and every
// date on a chore card goes through the helpers here. A wrong amount is a wrong payout, and a date
// that shifts with the device's time zone is a chore filed under the wrong day. The helpers are
// pure apart from the household time zone they remember, so each test sets and restores it.
import { afterEach, describe, expect, it } from 'vitest';
import {
  describeCadence,
  formatChoreHistoryDescription,
  formatChorePeriod,
  formatDate,
  formatDateTime,
  formatDateTimeWithYear,
  formatDateWithYear,
  formatDollars,
  formatLongDate,
  formatMonthYear,
  formatPendingChoreDescription,
  formatTierPriceRange,
  formatTime,
  fromPickerDate,
  getHouseholdTimeZone,
  householdToday,
  isForEarlierDay,
  parseDollars,
  setHouseholdTimeZone,
  suggestCentsFromDollarsTypo,
  toPickerDate,
} from '../../src/web/lib/format';

// ICU may print a narrow no-break space before AM/PM. Compare with ordinary spaces.
const plain = (s: string): string => s.replace(/\s/g, ' ');
const epoch = (iso: string): number => Date.parse(iso) / 1000;

afterEach(() => {
  setHouseholdTimeZone(undefined);
});

describe('formatDollars', () => {
  it.each([
    [0, '$0.00'],
    [1, '$0.01'],
    [7, '$0.07'],
    [50, '$0.50'],
    [100, '$1.00'],
    [1005, '$10.05'],
    [100_000, '$1000.00'],
    [123_456, '$1234.56'],
  ])('shows %i cents as %s', (cents, text) => {
    expect(formatDollars(cents)).toBe(text);
  });

  it('rounds a fraction of a cent to the nearest cent', () => {
    expect(formatDollars(12.4)).toBe('$0.12');
    expect(formatDollars(12.6)).toBe('$0.13');
  });

  it('puts the minus sign after the dollar sign for a negative amount (current behavior)', () => {
    expect(formatDollars(-250)).toBe('$-2.50');
  });
});

describe('formatTierPriceRange', () => {
  it('shows $0.00 when there are no tiers', () => {
    expect(formatTierPriceRange([])).toBe('$0.00');
  });

  it('shows one price when every tier costs the same', () => {
    expect(formatTierPriceRange([{ valueCents: 50 }])).toBe('$0.50');
    expect(formatTierPriceRange([{ valueCents: 50 }, { valueCents: 50 }])).toBe('$0.50');
  });

  it('shows the cheapest to the dearest, whatever order the tiers are in', () => {
    expect(
      formatTierPriceRange([{ valueCents: 100 }, { valueCents: 25 }, { valueCents: 50 }]),
    ).toBe('$0.25–$1.00');
  });

  it('finds the lowest when it is the last tier and the highest when it is the first', () => {
    expect(
      formatTierPriceRange([{ valueCents: 500 }, { valueCents: 300 }, { valueCents: 100 }]),
    ).toBe('$1.00–$5.00');
    expect(
      formatTierPriceRange([{ valueCents: 100 }, { valueCents: 300 }, { valueCents: 500 }]),
    ).toBe('$1.00–$5.00');
  });
});

describe('parseDollars', () => {
  it.each([
    ['0', 0],
    ['5', 500],
    ['$5', 500],
    ['5.5', 550],
    ['5.50', 550],
    ['5.05', 505],
    ['0.07', 7],
    ['0.5', 50],
    ['  2.50  ', 250],
    ['1000', 100_000],
    ['$1000.00', 100_000],
    ['007', 700],
  ])('turns %j into %i cents', (text, cents) => {
    expect(parseDollars(text)).toBe(cents);
  });

  it.each([
    '',
    '   ',
    '$',
    'abc',
    '-1',
    '+1',
    '1.234',
    '5.',
    '.5',
    '1,50',
    '1,000',
    '1e3',
    '$$5',
    '5 0',
    '5.5.5',
  ])('refuses %j', (text) => {
    expect(parseDollars(text)).toBeNull();
  });

  it('refuses an amount too large to hold as whole cents', () => {
    expect(parseDollars('9'.repeat(20))).toBeNull();
  });
});

describe('suggestCentsFromDollarsTypo', () => {
  it.each([
    [1000, 10],
    [1500, 15],
    [6500, 65],
    [99_900, 999],
  ])('suggests %i cents is meant as %i cents', (typed, meant) => {
    expect(suggestCentsFromDollarsTypo(typed)).toBe(meant);
  });

  it.each([0, 100, 900, 999, 1050, 1250, 99_901, 100_000, 100_100])(
    'stays quiet for %i cents',
    (typed) => {
      expect(suggestCentsFromDollarsTypo(typed)).toBeNull();
    },
  );
});

describe('describeCadence', () => {
  it('reads a missing cadence as a one-time chore', () => {
    expect(describeCadence(null)).toBe('One time');
  });

  it('describes each kind of repeat', () => {
    expect(describeCadence({ type: 'daily' })).toBe('Every day');
    expect(describeCadence({ type: 'weekly' })).toBe('Every week');
    expect(describeCadence({ type: 'monthly' })).toBe('Every month');
    expect(describeCadence({ type: 'weekdays', days: [1, 3, 5] })).toBe('Mon, Wed, Fri');
    expect(describeCadence({ type: 'weekdays', days: [7, 6] })).toBe('Sun, Sat');
  });
});

describe('dates without a time zone', () => {
  it('formats a date as a short day', () => {
    expect(formatDate('2026-11-26')).toBe('Nov 26');
    expect(formatDate('2027-01-01')).toBe('Jan 1');
    expect(formatDate('2027-02-28')).toBe('Feb 28');
  });

  it('formats a date with its weekday', () => {
    expect(formatLongDate('2026-11-25')).toBe('Wed, Nov 25');
    expect(formatLongDate('2026-11-29')).toBe('Sun, Nov 29');
    expect(formatLongDate('2028-02-29')).toBe('Tue, Feb 29');
  });

  it('does not depend on the household time zone', () => {
    setHouseholdTimeZone('Pacific/Kiritimati');
    expect(formatDate('2026-11-26')).toBe('Nov 26');
    expect(formatLongDate('2026-11-26')).toBe('Thu, Nov 26');
  });

  it('converts to and from the picker text', () => {
    expect(toPickerDate('2026-11-05')).toBe('11/05/2026');
    expect(fromPickerDate(new Date(2026, 10, 5))).toBe('2026-11-05');
    expect(fromPickerDate(new Date(2027, 0, 31))).toBe('2027-01-31');
    expect(fromPickerDate(new Date(2026, 11, 9))).toBe('2026-12-09');
  });
});

describe('household time zone', () => {
  it('starts in New York', () => {
    expect(getHouseholdTimeZone()).toBe('America/New_York');
  });

  it('switches to a valid zone and reports it', () => {
    expect(setHouseholdTimeZone('Europe/London')).toBe('Europe/London');
    expect(getHouseholdTimeZone()).toBe('Europe/London');
  });

  it('trims the zone it is given', () => {
    expect(setHouseholdTimeZone('  Asia/Tokyo  ')).toBe('Asia/Tokyo');
  });

  it('keeps the same zone when it is set again', () => {
    setHouseholdTimeZone('Asia/Tokyo');
    expect(setHouseholdTimeZone('Asia/Tokyo')).toBe('Asia/Tokyo');
  });

  it.each([undefined, '', '   '])('falls back to New York for %j', (tz) => {
    setHouseholdTimeZone('Asia/Tokyo');
    expect(setHouseholdTimeZone(tz)).toBe('America/New_York');
    expect(getHouseholdTimeZone()).toBe('America/New_York');
  });

  it('falls back to New York for a zone that does not exist', () => {
    setHouseholdTimeZone('Asia/Tokyo');
    expect(setHouseholdTimeZone('Not/AZone')).toBe('America/New_York');
    expect(getHouseholdTimeZone()).toBe('America/New_York');
  });
});

describe('householdToday', () => {
  it('uses the household day, not the UTC day', () => {
    // 03:00 UTC on Jan 6 is 10 PM on Jan 5 in New York.
    expect(householdToday(0, new Date('2027-01-06T03:00:00Z'))).toBe('2027-01-05');
    setHouseholdTimeZone('Asia/Tokyo');
    expect(householdToday(0, new Date('2027-01-06T03:00:00Z'))).toBe('2027-01-06');
    expect(householdToday(0, new Date('2027-01-06T16:00:00Z'))).toBe('2027-01-07');
  });

  it('shifts by whole days in either direction', () => {
    const now = new Date('2027-01-06T17:00:00Z');
    expect(householdToday(1, now)).toBe('2027-01-07');
    expect(householdToday(-1, now)).toBe('2027-01-05');
    expect(householdToday(30, now)).toBe('2027-02-05');
  });

  it('crosses month and year ends', () => {
    expect(householdToday(1, new Date('2026-12-31T17:00:00Z'))).toBe('2027-01-01');
    expect(householdToday(-1, new Date('2027-03-01T17:00:00Z'))).toBe('2027-02-28');
    expect(householdToday(1, new Date('2028-02-28T17:00:00Z'))).toBe('2028-02-29');
  });

  it('is not skewed by daylight saving time', () => {
    // US clocks spring forward on 2027-03-14 and fall back on 2027-11-07.
    expect(householdToday(1, new Date('2027-03-13T17:00:00Z'))).toBe('2027-03-14');
    expect(householdToday(2, new Date('2027-03-13T17:00:00Z'))).toBe('2027-03-15');
    expect(householdToday(1, new Date('2027-11-06T17:00:00Z'))).toBe('2027-11-07');
    expect(householdToday(2, new Date('2027-11-06T17:00:00Z'))).toBe('2027-11-08');
  });

  it('defaults to the current moment', () => {
    expect(householdToday()).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(householdToday(1) > householdToday(0)).toBe(true);
  });
});

describe('times in the household zone', () => {
  const sent = epoch('2026-11-26T21:05:00Z'); // 4:05 PM in New York (EST)

  it('formats a date and time', () => {
    expect(plain(formatDateTime(sent))).toBe('Nov 26, 4:05 PM');
  });

  it('formats a clock time', () => {
    expect(plain(formatTime(sent))).toBe('4:05 PM');
  });

  it('formats a date and time with year, month/year, and date with year in the household zone', () => {
    expect(plain(formatDateTimeWithYear(sent))).toBe('Nov 26, 2026, 4:05 PM');
    expect(plain(formatMonthYear(sent))).toBe('Nov 2026');
    expect(plain(formatDateWithYear(sent))).toBe('Nov 26, 2026');
    setHouseholdTimeZone('Asia/Tokyo');
    expect(plain(formatDateTimeWithYear(sent))).toBe('Nov 27, 2026, 6:05 AM');
  });

  it('follows a change of household zone', () => {
    setHouseholdTimeZone('Asia/Tokyo');
    expect(plain(formatTime(sent))).toBe('6:05 AM');
    expect(plain(formatDateTime(sent))).toBe('Nov 27, 6:05 AM');
  });

  it('follows daylight saving time', () => {
    // 2027-07-01 16:05 UTC is 12:05 PM in New York (EDT).
    expect(plain(formatTime(epoch('2027-07-01T16:05:00Z')))).toBe('12:05 PM');
  });
});

describe('formatChorePeriod', () => {
  it('names the day of a daily chore', () => {
    expect(formatChorePeriod('2026-11-26', null)).toBe('Thu, Nov 26');
  });

  it('names the end of the week for a weekly chore', () => {
    expect(formatChorePeriod('2026-W48', '2026-11-29')).toBe('Week ending Sun, Nov 29');
  });

  it('names the month of a monthly chore', () => {
    expect(formatChorePeriod('2026-11', null)).toBe('November 2026');
    expect(formatChorePeriod('2027-01', '2027-01-31')).toBe('January 2027');
  });

  it('calls anything else a one-time chore, with its due date when it has one', () => {
    expect(formatChorePeriod('once', null)).toBe('One-time chore');
    expect(formatChorePeriod('once', '2026-12-24')).toBe('One-time chore, due Thu, Dec 24');
  });

  it('falls back to a one-time chore for a weekly key with no week end', () => {
    expect(formatChorePeriod('2026-W48', null)).toBe('One-time chore');
  });
});

describe('formatPendingChoreDescription', () => {
  it('shows only the time when the chore was sent on the day it is for', () => {
    const sent = epoch('2026-11-26T21:05:00Z');
    expect(plain(formatPendingChoreDescription('2026-11-26', null, sent))).toBe(
      'Thu, Nov 26 · Sent 4:05 PM',
    );
  });

  it('judges "the same day" in the household zone, not UTC', () => {
    // 03:30 UTC on Nov 27 is 10:30 PM on Nov 26 in New York.
    const sent = epoch('2026-11-27T03:30:00Z');
    expect(plain(formatPendingChoreDescription('2026-11-26', null, sent))).toBe(
      'Thu, Nov 26 · Sent 10:30 PM',
    );
  });

  it('shows the date and time when it was sent on another day', () => {
    const sent = epoch('2026-11-26T21:05:00Z');
    expect(plain(formatPendingChoreDescription('2026-11-25', null, sent))).toBe(
      'Wed, Nov 25 · Sent Nov 26, 4:05 PM',
    );
  });

  it('shows the date and time for a chore that is not for one day', () => {
    const sent = epoch('2026-11-26T21:05:00Z');
    expect(plain(formatPendingChoreDescription('2026-11', null, sent))).toBe(
      'November 2026 · Sent Nov 26, 4:05 PM',
    );
    expect(plain(formatPendingChoreDescription('once', null, sent))).toBe(
      'One-time chore · Sent Nov 26, 4:05 PM',
    );
  });
});

describe('isForEarlierDay', () => {
  const nov27Morning = epoch('2026-11-27T14:00:00Z');

  it('flags a dated chore recorded on a later day', () => {
    expect(isForEarlierDay('2026-11-26', '2026-11-26', nov27Morning)).toBe(true);
  });

  it('does not flag a chore recorded on its own day', () => {
    expect(isForEarlierDay('2026-11-27', '2026-11-27', nov27Morning)).toBe(false);
  });

  it('does not flag a chore for a day after the one it was recorded', () => {
    expect(isForEarlierDay('2026-11-28', '2026-11-28', nov27Morning)).toBe(false);
  });

  it('uses the household day of the record', () => {
    // 03:00 UTC on Nov 27 is still Nov 26 in New York.
    expect(isForEarlierDay('2026-11-26', '2026-11-26', epoch('2026-11-27T03:00:00Z'))).toBe(false);
  });

  it('never flags a chore with no due date or a key that is not a date', () => {
    expect(isForEarlierDay('2026-11-26', null, nov27Morning)).toBe(false);
    expect(isForEarlierDay('once', '2026-01-01', nov27Morning)).toBe(false);
    expect(isForEarlierDay('W48', '2026-01-01', nov27Morning)).toBe(false);
  });
});

describe('formatChoreHistoryDescription', () => {
  const approved = epoch('2026-11-27T14:00:00Z'); // 9:00 AM in New York

  it('says which day a dated chore is for, then what happened and when', () => {
    expect(plain(formatChoreHistoryDescription('2026-11-26', null, approved, 'Approved'))).toBe(
      'For Thu, Nov 26 · Approved Nov 27, 9:00 AM',
    );
  });

  it('says "For" for a weekly or monthly period too', () => {
    expect(plain(formatChoreHistoryDescription('2026-W48', '2026-11-29', approved, 'Paid'))).toBe(
      'For Week ending Sun, Nov 29 · Paid Nov 27, 9:00 AM',
    );
    expect(plain(formatChoreHistoryDescription('2026-11', null, approved, 'Sent'))).toBe(
      'For November 2026 · Sent Nov 27, 9:00 AM',
    );
  });

  it('leaves out "For" for a one-time chore', () => {
    expect(plain(formatChoreHistoryDescription('once', null, approved, 'Approved'))).toBe(
      'One-time chore · Approved Nov 27, 9:00 AM',
    );
  });
});
