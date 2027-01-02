// Tests for the recurrence engine (src/worker/recurrence.ts). Permanent.
// Why: this is the part of Phase 3 most likely to be quietly wrong (daylight saving, month ends,
// the Monday week start, ISO week 53), and a mistake would hand a kid a missing or duplicated
// chore. The engine is pure, so every case here is a fixed instant and an exact expected answer.
// The roadmap exit criteria for Phase 3 are "DST, month end, Monday week" and "generation is
// idempotent". The database half of idempotency is tested with the generator in a later slice.
import { describe, expect, it } from 'vitest';
import {
  ADHOC_PERIOD_KEY,
  addDays,
  isExpired,
  localDate,
  LOOKBACK_DAYS,
  occurrencesFor,
  occurrencesForDate,
  periodKeysForDay,
  resolveBuyDate,
  resolveChoreDate,
  type Cadence,
  type RecurrenceInput,
} from '../../../src/worker/domain/recurrence';

/** Builds an active recurring assignment with sensible defaults, so each test names only what matters. */
function recurring(cadence: Cadence, overrides: Partial<RecurrenceInput> = {}): RecurrenceInput {
  return {
    kind: 'recurring',
    cadence,
    startsOn: '2026-01-01',
    endsOn: null,
    dueOn: null,
    ...overrides,
  };
}

/** Shorthand for a fixed instant. All times in this file are UTC (the trailing Z). */
const at = (iso: string): Date => new Date(iso);

describe('localDate (America/New_York day boundaries)', () => {
  it('rolls over at local midnight in winter (EST, UTC-5)', () => {
    expect(localDate(at('2026-11-24T04:59:59Z'))).toBe('2026-11-23');
    expect(localDate(at('2026-11-24T05:00:00Z'))).toBe('2026-11-24');
  });

  it('rolls over at local midnight in summer (EDT, UTC-4)', () => {
    expect(localDate(at('2026-07-01T03:59:59Z'))).toBe('2026-06-30');
    expect(localDate(at('2026-07-01T04:00:00Z'))).toBe('2026-07-01');
  });

  it('keeps one date across the 23-hour spring-forward day (2026-03-08)', () => {
    expect(localDate(at('2026-03-08T04:59:59Z'))).toBe('2026-03-07');
    expect(localDate(at('2026-03-08T05:00:00Z'))).toBe('2026-03-08');
    // The clocks jump at 07:00Z. Both sides of the jump are still March 8.
    expect(localDate(at('2026-03-08T06:59:59Z'))).toBe('2026-03-08');
    expect(localDate(at('2026-03-08T07:00:00Z'))).toBe('2026-03-08');
    expect(localDate(at('2026-03-09T03:59:59Z'))).toBe('2026-03-08');
    expect(localDate(at('2026-03-09T04:00:00Z'))).toBe('2026-03-09');
  });

  it('keeps one date across the 25-hour fall-back day (2026-11-01)', () => {
    expect(localDate(at('2026-11-01T03:59:59Z'))).toBe('2026-10-31');
    expect(localDate(at('2026-11-01T04:00:00Z'))).toBe('2026-11-01');
    // The clocks repeat 01:00 at 06:00Z. The whole repeated hour is still November 1.
    expect(localDate(at('2026-11-01T05:59:59Z'))).toBe('2026-11-01');
    expect(localDate(at('2026-11-01T06:00:00Z'))).toBe('2026-11-01');
    expect(localDate(at('2026-11-02T04:59:59Z'))).toBe('2026-11-01');
    expect(localDate(at('2026-11-02T05:00:00Z'))).toBe('2026-11-02');
  });
});

describe('occurrencesFor: daily', () => {
  it('returns one occurrence keyed by the local date, due that same day', () => {
    expect(occurrencesFor(recurring({ type: 'daily' }), at('2026-11-24T15:00:00Z'))).toEqual([
      { periodKey: '2026-11-24', dueOn: '2026-11-24' },
    ]);
  });

  it('gives the same key all day, including across both DST days', () => {
    const daily = recurring({ type: 'daily' });
    for (const iso of ['2026-03-08T05:00:00Z', '2026-03-08T07:00:00Z', '2026-03-09T03:59:59Z']) {
      expect(occurrencesFor(daily, at(iso))[0]?.periodKey).toBe('2026-03-08');
    }
    for (const iso of ['2026-11-01T04:00:00Z', '2026-11-01T06:00:00Z', '2026-11-02T04:59:59Z']) {
      expect(occurrencesFor(daily, at(iso))[0]?.periodKey).toBe('2026-11-01');
    }
  });

  it('is idempotent: the same input always gives the same keys', () => {
    const daily = recurring({ type: 'daily' });
    const first = occurrencesFor(daily, at('2026-11-24T15:00:00Z'));
    const second = occurrencesFor(daily, at('2026-11-24T22:30:00Z'));
    expect(second).toEqual(first);
  });
});

describe('occurrencesFor: selected weekdays (1 = Monday ... 7 = Sunday)', () => {
  const monWed = recurring({ type: 'weekdays', days: [1, 3] });

  it('exists on a chosen day', () => {
    // 2026-11-23 is a Monday and 2026-11-25 is a Wednesday.
    expect(occurrencesFor(monWed, at('2026-11-23T15:00:00Z'))).toEqual([
      { periodKey: '2026-11-23', dueOn: '2026-11-23' },
    ]);
    expect(occurrencesFor(monWed, at('2026-11-25T15:00:00Z'))[0]?.periodKey).toBe('2026-11-25');
  });

  it('does not exist on other days', () => {
    expect(occurrencesFor(monWed, at('2026-11-24T15:00:00Z'))).toEqual([]);
    expect(occurrencesFor(monWed, at('2026-11-29T15:00:00Z'))).toEqual([]);
  });

  it('uses the local day, not the UTC day, to decide', () => {
    // 02:00Z on Tuesday Nov 24 is still Monday evening in New York.
    expect(occurrencesFor(monWed, at('2026-11-24T02:00:00Z'))[0]?.periodKey).toBe('2026-11-23');
  });

  it('treats Sunday as day 7', () => {
    const sunday = recurring({ type: 'weekdays', days: [7] });
    expect(occurrencesFor(sunday, at('2026-11-29T15:00:00Z'))[0]?.periodKey).toBe('2026-11-29');
    expect(occurrencesFor(sunday, at('2026-11-30T15:00:00Z'))).toEqual([]);
  });
});

describe('occurrencesFor: weekly (Monday to Sunday)', () => {
  const weekly = recurring({ type: 'weekly' });

  it('uses the same key and due date on every day of one week', () => {
    // Monday Nov 23 to Sunday Nov 29, 2026 is ISO week 48.
    for (const day of ['23', '24', '25', '26', '27', '28', '29']) {
      expect(occurrencesFor(weekly, at(`2026-11-${day}T15:00:00Z`))).toEqual([
        { periodKey: '2026-W48', dueOn: '2026-11-29' },
      ]);
    }
  });

  it('starts a new week on Monday, not Sunday', () => {
    expect(occurrencesFor(weekly, at('2026-11-30T05:00:00Z'))[0]?.periodKey).toBe('2026-W49');
    // Sunday evening New York time is still last week even though UTC is already Monday.
    expect(occurrencesFor(weekly, at('2026-11-30T04:59:59Z'))[0]?.periodKey).toBe('2026-W48');
  });

  it('puts the first days of January in the previous ISO year when the week demands it', () => {
    // 2026 has 53 ISO weeks. Friday 2027-01-01 is still in 2026-W53, which ends Sunday Jan 3.
    expect(occurrencesFor(weekly, at('2027-01-01T15:00:00Z'))).toEqual([
      { periodKey: '2026-W53', dueOn: '2027-01-03' },
    ]);
    expect(occurrencesFor(weekly, at('2027-01-04T15:00:00Z'))[0]?.periodKey).toBe('2027-W01');
  });

  it('puts late December in the next ISO year when the week demands it', () => {
    // Monday 2025-12-29 begins 2026-W01, which ends Sunday 2026-01-04.
    expect(occurrencesFor(weekly, at('2025-12-29T15:00:00Z'))).toEqual([
      { periodKey: '2026-W01', dueOn: '2026-01-04' },
    ]);
  });

  it('keeps one key through the DST weekends', () => {
    expect(occurrencesFor(weekly, at('2026-03-06T15:00:00Z'))[0]?.periodKey).toBe(
      occurrencesFor(weekly, at('2026-03-08T15:00:00Z'))[0]?.periodKey,
    );
    expect(occurrencesFor(weekly, at('2026-10-30T15:00:00Z'))[0]?.periodKey).toBe(
      occurrencesFor(weekly, at('2026-11-01T15:00:00Z'))[0]?.periodKey,
    );
  });
});

describe('occurrencesFor: monthly', () => {
  const monthly = recurring({ type: 'monthly' });

  it('uses one key per calendar month, due on its last day', () => {
    expect(occurrencesFor(monthly, at('2026-11-01T15:00:00Z'))).toEqual([
      { periodKey: '2026-11', dueOn: '2026-11-30' },
    ]);
    expect(occurrencesFor(monthly, at('2026-11-30T15:00:00Z'))[0]?.periodKey).toBe('2026-11');
  });

  it('handles 28, 29, 30 and 31 day months', () => {
    expect(occurrencesFor(monthly, at('2027-02-10T15:00:00Z'))[0]?.dueOn).toBe('2027-02-28');
    expect(occurrencesFor(monthly, at('2028-02-15T15:00:00Z'))[0]?.dueOn).toBe('2028-02-29');
    expect(occurrencesFor(monthly, at('2026-04-15T15:00:00Z'))[0]?.dueOn).toBe('2026-04-30');
    expect(occurrencesFor(monthly, at('2026-12-15T15:00:00Z'))[0]?.dueOn).toBe('2026-12-31');
  });

  it('rolls over at local midnight on the last day of the month', () => {
    // 03:59Z on Dec 1 is still the evening of Nov 30 in New York.
    expect(occurrencesFor(monthly, at('2026-12-01T04:59:59Z'))[0]?.periodKey).toBe('2026-11');
    expect(occurrencesFor(monthly, at('2026-12-01T05:00:00Z'))[0]?.periodKey).toBe('2026-12');
  });

  it('rolls over from December to January', () => {
    expect(occurrencesFor(monthly, at('2027-01-01T05:00:00Z'))[0]?.periodKey).toBe('2027-01');
  });
});

describe('occurrencesFor: start and end dates', () => {
  it('does not exist before the start date', () => {
    const daily = recurring({ type: 'daily' }, { startsOn: '2026-11-25' });
    expect(occurrencesFor(daily, at('2026-11-24T15:00:00Z'))).toEqual([]);
    expect(occurrencesFor(daily, at('2026-11-25T15:00:00Z'))).toHaveLength(1);
  });

  it('does not exist after the end date, but does on it', () => {
    const daily = recurring({ type: 'daily' }, { endsOn: '2026-11-24' });
    expect(occurrencesFor(daily, at('2026-11-24T15:00:00Z'))).toHaveLength(1);
    expect(occurrencesFor(daily, at('2026-11-25T15:00:00Z'))).toEqual([]);
  });

  it('lets a weekly chore that starts midweek be available that same week', () => {
    const weekly = recurring({ type: 'weekly' }, { startsOn: '2026-11-25' });
    // Sunday Nov 22 belongs to the previous week, which ends before the start date.
    expect(occurrencesFor(weekly, at('2026-11-22T15:00:00Z'))).toEqual([]);
    // The whole starting week is available, even the days before the start date, because it is
    // the period (not the day) that must overlap the active range.
    expect(occurrencesFor(weekly, at('2026-11-23T15:00:00Z'))).toHaveLength(1);
    expect(occurrencesFor(weekly, at('2026-11-25T15:00:00Z'))).toHaveLength(1);
    expect(occurrencesFor(weekly, at('2026-11-27T15:00:00Z'))).toHaveLength(1);
  });

  it('lets a weekly chore that ends midweek stay available for that week', () => {
    const weekly = recurring({ type: 'weekly' }, { endsOn: '2026-11-23' });
    expect(occurrencesFor(weekly, at('2026-11-25T15:00:00Z'))).toHaveLength(1);
    const earlier = recurring({ type: 'weekly' }, { endsOn: '2026-11-22' });
    expect(occurrencesFor(earlier, at('2026-11-25T15:00:00Z'))).toEqual([]);
  });

  it('lets a monthly chore that starts midmonth be available that month', () => {
    const monthly = recurring({ type: 'monthly' }, { startsOn: '2026-11-20' });
    expect(occurrencesFor(monthly, at('2026-11-21T15:00:00Z'))).toHaveLength(1);
    expect(occurrencesFor(monthly, at('2026-10-31T15:00:00Z'))).toEqual([]);
  });
});

describe('occurrencesFor: ad-hoc and malformed input', () => {
  it('gives an ad-hoc chore exactly one occurrence with a fixed key', () => {
    const adhoc: RecurrenceInput = {
      kind: 'adhoc',
      cadence: null,
      startsOn: '2026-11-24',
      endsOn: null,
      dueOn: '2026-12-01',
    };
    const first = occurrencesFor(adhoc, at('2026-11-24T15:00:00Z'));
    expect(first).toEqual([{ periodKey: ADHOC_PERIOD_KEY, dueOn: '2026-12-01' }]);
    // Weeks later it is the same key, so a repeat insert is a no-op.
    expect(occurrencesFor(adhoc, at('2027-03-01T15:00:00Z'))).toEqual(first);
  });

  it('allows an ad-hoc chore with no due date', () => {
    const adhoc: RecurrenceInput = {
      kind: 'adhoc',
      cadence: null,
      startsOn: '2026-11-24',
      endsOn: null,
      dueOn: null,
    };
    expect(occurrencesFor(adhoc, at('2026-11-24T15:00:00Z'))).toEqual([
      { periodKey: ADHOC_PERIOD_KEY, dueOn: null },
    ]);
  });

  it('returns nothing for a recurring assignment with no cadence', () => {
    expect(
      occurrencesFor(recurring(null as unknown as Cadence), at('2026-11-24T15:00:00Z')),
    ).toEqual([]);
  });
});

describe('isExpired', () => {
  it('expires a recurring occurrence once its last day has passed in New York', () => {
    expect(isExpired('recurring', '2026-11-23', at('2026-11-24T04:59:59Z'))).toBe(false);
    expect(isExpired('recurring', '2026-11-23', at('2026-11-24T05:00:00Z'))).toBe(true);
  });

  it('does not expire on the last day itself', () => {
    expect(isExpired('recurring', '2026-11-29', at('2026-11-29T23:00:00Z'))).toBe(false);
  });

  it('never expires an ad-hoc chore, even past its due date', () => {
    expect(isExpired('adhoc', '2026-01-01', at('2026-11-24T15:00:00Z'))).toBe(false);
  });

  it('never expires an occurrence with no due date', () => {
    expect(isExpired('recurring', null, at('2026-11-24T15:00:00Z'))).toBe(false);
  });
});

describe('occurrencesForDate (looking back, ADR 0012)', () => {
  it('plans the day it is given, not today', () => {
    expect(occurrencesForDate(recurring({ type: 'daily' }), '2026-11-10')).toEqual([
      { periodKey: '2026-11-10', dueOn: '2026-11-10' },
    ]);
  });

  it('uses the week and month of the given day for weekly and monthly chores', () => {
    expect(occurrencesForDate(recurring({ type: 'weekly' }), '2026-11-04')).toEqual([
      { periodKey: '2026-W45', dueOn: '2026-11-08' },
    ]);
    expect(occurrencesForDate(recurring({ type: 'monthly' }), '2026-10-31')).toEqual([
      { periodKey: '2026-10', dueOn: '2026-10-31' },
    ]);
  });

  it('plans nothing on a weekday the chore does not run', () => {
    expect(occurrencesForDate(recurring({ type: 'weekdays', days: [1] }), '2026-11-24')).toEqual(
      [],
    );
  });

  it('plans nothing before the chore started', () => {
    const chore = recurring({ type: 'daily' }, { startsOn: '2026-11-20' });
    expect(occurrencesForDate(chore, '2026-11-19')).toEqual([]);
    expect(occurrencesForDate(chore, '2026-11-20')).toHaveLength(1);
  });

  it('plans nothing after the chore ended', () => {
    const chore = recurring({ type: 'daily' }, { endsOn: '2026-11-10' });
    expect(occurrencesForDate(chore, '2026-11-11')).toEqual([]);
  });

  it('agrees with occurrencesFor for the current day', () => {
    const chore = recurring({ type: 'weekly' });
    const now = at('2026-11-25T17:00:00Z');
    expect(occurrencesFor(chore, now)).toEqual(occurrencesForDate(chore, '2026-11-25'));
  });
});

describe('periodKeysForDay', () => {
  it('gives the day, its ISO week and its month', () => {
    expect(periodKeysForDay('2026-11-25')).toEqual(['2026-11-25', '2026-W48', '2026-11']);
  });

  it('puts a New Year day in the ISO week of the old year', () => {
    expect(periodKeysForDay('2027-01-01')).toEqual(['2027-01-01', '2026-W53', '2027-01']);
  });
});

describe('addDays', () => {
  it('crosses month, year and leap-day boundaries', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2028-03-01', -1)).toBe('2028-02-29');
    expect(addDays('2026-11-25', -30)).toBe('2026-10-26');
  });
});

describe('resolveChoreDate', () => {
  const now = at('2026-11-25T17:00:00Z');

  it('defaults to today', () => {
    expect(resolveChoreDate(undefined, now)).toBe('2026-11-25');
  });

  it('accepts today and every day back to the look-back limit', () => {
    expect(resolveChoreDate('2026-11-25', now)).toBe('2026-11-25');
    expect(resolveChoreDate(addDays('2026-11-25', -LOOKBACK_DAYS), now)).toBe('2026-10-26');
  });

  it('refuses the day before the limit', () => {
    expect(resolveChoreDate('2026-10-25', now)).toBeNull();
  });

  it('refuses tomorrow', () => {
    expect(resolveChoreDate('2026-11-26', now)).toBeNull();
  });

  it('refuses text that is not a real date', () => {
    expect(resolveChoreDate('2026-02-31', now)).toBeNull();
    expect(resolveChoreDate('yesterday', now)).toBeNull();
    expect(resolveChoreDate('', now)).toBeNull();
  });

  it('uses the local day, not the UTC day, as today', () => {
    // 02:00 UTC on the 26th is still the evening of the 25th in New York.
    expect(resolveChoreDate('2026-11-26', at('2026-11-26T02:00:00Z'))).toBeNull();
    expect(resolveChoreDate('2026-11-25', at('2026-11-26T02:00:00Z'))).toBe('2026-11-25');
  });
});

describe('resolveBuyDate (ADR 0022)', () => {
  const now = at('2026-11-25T17:00:00Z');

  it('defaults to today', () => {
    expect(resolveBuyDate(undefined, now)).toBe('2026-11-25');
  });

  it('accepts today and every day back to the 7-day late window', () => {
    expect(resolveBuyDate('2026-11-25', now)).toBe('2026-11-25');
    expect(resolveBuyDate('2026-11-18', now)).toBe('2026-11-18');
  });

  it('refuses the day before the late window', () => {
    expect(resolveBuyDate('2026-11-17', now)).toBeNull();
  });

  it('refuses tomorrow', () => {
    expect(resolveBuyDate('2026-11-26', now)).toBeNull();
  });

  it('refuses anything that is not a real date string', () => {
    expect(resolveBuyDate('2026-02-31', now)).toBeNull();
    expect(resolveBuyDate('yesterday', now)).toBeNull();
    expect(resolveBuyDate('', now)).toBeNull();
    expect(resolveBuyDate(20261125, now)).toBeNull();
    expect(resolveBuyDate(null, now)).toBeNull();
  });
});
