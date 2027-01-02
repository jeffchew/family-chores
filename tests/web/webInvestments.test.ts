// Tests for the Time Vault (investment) helpers in src/web/investments.ts, the browser copy of the
// Worker's investment constants and previews (ADR 0034). Permanent.
//
// Why: the buy sheet shows the exact payout a kid will get at maturity, and each vault card shows a
// progress bar and a countdown. The payout preview must agree with the Worker to the cent, and the
// countdown must read the same way at every boundary (days, hours, minutes, seconds, ready).
import { describe, expect, it } from 'vitest';
import {
  INVESTMENT_AMOUNT_PRESETS_CENTS,
  INVESTMENT_EXPLAINER_PROMPT,
  INVESTMENT_TERM_PRESETS,
  MAX_ACTIVE_INVESTMENTS,
  formatCountdown,
  formatMaturityDateTime,
  formatShortEpochDate,
  investmentProgressPct,
  previewInvestmentBonusCents,
} from '../../src/web/lib/investments';
import * as worker from '../../src/worker/domain/investments';

const plain = (s: string): string => s.replace(/\s/g, ' ');

describe('presets', () => {
  it('match the Worker', () => {
    expect([...INVESTMENT_AMOUNT_PRESETS_CENTS]).toEqual([
      ...worker.INVESTMENT_AMOUNT_PRESETS_CENTS,
    ]);
    expect([...INVESTMENT_TERM_PRESETS]).toEqual([...worker.INVESTMENT_TERM_PRESETS]);
    expect(MAX_ACTIVE_INVESTMENTS).toBe(worker.MAX_ACTIVE_INVESTMENTS);
  });

  it('offer $5, $10, $20 and $50 for 14, 30 and 90 days', () => {
    expect([...INVESTMENT_AMOUNT_PRESETS_CENTS]).toEqual([500, 1000, 2000, 5000]);
    expect(INVESTMENT_TERM_PRESETS.map((t) => [t.durationDays, t.bonusBps])).toEqual([
      [14, 400],
      [30, 1000],
      [90, 3500],
    ]);
  });

  it('say in their label the bonus they pay', () => {
    for (const t of INVESTMENT_TERM_PRESETS) {
      expect(t.label).toContain(`${t.durationDays} days`);
      expect(t.label).toContain(`+${t.bonusBps / 100}%`);
    }
  });

  it('has a question for the assistant', () => {
    expect(INVESTMENT_EXPLAINER_PROMPT).toBe('How do Time Vaults and investing work?');
  });
});

describe('previewInvestmentBonusCents', () => {
  it.each([
    [500, 400, 20],
    [1000, 400, 40],
    [2000, 1000, 200],
    [5000, 3500, 1750],
    [10_000, 3500, 3500],
  ])('pays a bonus of %i cents at %i bps as %i cents', (principal, bps, bonus) => {
    expect(previewInvestmentBonusCents(principal, bps)).toBe(bonus);
  });

  it('pays nothing on nothing', () => {
    expect(previewInvestmentBonusCents(0, 1000)).toBe(0);
    expect(previewInvestmentBonusCents(1000, 0)).toBe(0);
  });

  it('rounds half a cent up and less than half down', () => {
    expect(previewInvestmentBonusCents(25, 1000)).toBe(3); // 2.5 -> 3
    expect(previewInvestmentBonusCents(24, 1000)).toBe(2); // 2.4 -> 2
    expect(previewInvestmentBonusCents(26, 1000)).toBe(3); // 2.6 -> 3
  });

  it('gives the same answer as the Worker for every preset pair', () => {
    for (const principal of INVESTMENT_AMOUNT_PRESETS_CENTS) {
      for (const term of INVESTMENT_TERM_PRESETS) {
        expect(previewInvestmentBonusCents(principal, term.bonusBps)).toBe(
          worker.computeInvestmentBonusCents(principal, term.bonusBps),
        );
      }
    }
  });

  it('pays a whole number of cents for every preset pair', () => {
    for (const principal of INVESTMENT_AMOUNT_PRESETS_CENTS) {
      for (const term of INVESTMENT_TERM_PRESETS) {
        const exact = (principal * term.bonusBps) / 10_000;
        expect(Number.isInteger(exact)).toBe(true);
      }
    }
  });
});

describe('investmentProgressPct', () => {
  it.each([
    [1000, 2000, 1000, 0],
    [1000, 2000, 1250, 25],
    [1000, 2000, 1500, 50],
    [1000, 2000, 1999, 99],
    [1000, 2000, 2000, 100],
  ])('from %i to %i at %i is %i%%', (created, matures, now, pct) => {
    expect(investmentProgressPct(created, matures, now)).toBe(pct);
  });

  it('rounds down, so a vault is never shown as done before it is', () => {
    expect(investmentProgressPct(0, 3, 2)).toBe(66);
    expect(investmentProgressPct(0, 3, 1)).toBe(33);
    expect(investmentProgressPct(0, 1000, 999)).toBe(99);
  });

  it('stays at 0 before the vault was opened', () => {
    expect(investmentProgressPct(1000, 2000, 500)).toBe(0);
    expect(investmentProgressPct(1000, 2000, -50)).toBe(0);
  });

  it('stays at 100 after maturity', () => {
    expect(investmentProgressPct(1000, 2000, 2001)).toBe(100);
    expect(investmentProgressPct(1000, 2000, 9_000_000)).toBe(100);
  });

  it('reads a vault that matures when it was made, or earlier, as done', () => {
    expect(investmentProgressPct(1000, 1000, 500)).toBe(100);
    expect(investmentProgressPct(1000, 900, 950)).toBe(100);
  });

  it('works over a real term', () => {
    const created = 1_800_000_000;
    const matures = created + 30 * worker.SECONDS_PER_DAY;
    expect(investmentProgressPct(created, matures, created + 15 * worker.SECONDS_PER_DAY)).toBe(50);
    expect(investmentProgressPct(created, matures, created + 3 * worker.SECONDS_PER_DAY)).toBe(10);
  });
});

describe('formatCountdown', () => {
  const m = 60;
  const h = 3600;
  const d = 86_400;

  it.each([
    [d + 1, '1d 0h 0m left'],
    [12 * d + 4 * h + 22 * m + 10, '12d 4h 22m left'],
    [90 * d, '90d 0h 0m left'],
    [d, '1d 0h 0m left'],
    [d - 1, '23h 59m 59s left'],
    [4 * h + 22 * m + 10, '4h 22m 10s left'],
    [h, '1h 0m 0s left'],
    [h - 1, '59m 59s left'],
    [22 * m + 10, '22m 10s left'],
    [m, '1m 0s left'],
    [m - 1, '59s left'],
    [45, '45s left'],
    [1, '1s left'],
  ])('reads %i seconds as "%s"', (seconds, text) => {
    expect(formatCountdown(seconds)).toBe(text);
  });

  it('drops the seconds when a day or more is left', () => {
    expect(formatCountdown(2 * d + 3 * h + 4 * m + 59)).toBe('2d 3h 4m left');
  });

  it('reads zero or less as ready to redeem', () => {
    expect(formatCountdown(0)).toBe('Ready to redeem!');
    expect(formatCountdown(-1)).toBe('Ready to redeem!');
    expect(formatCountdown(-100_000)).toBe('Ready to redeem!');
  });

  it('drops a fraction of a second', () => {
    expect(formatCountdown(59.9)).toBe('59s left');
    expect(formatCountdown(61.5)).toBe('1m 1s left');
  });

  it('shows 0s, not ready, when under a second is left', () => {
    expect(formatCountdown(0.4)).toBe('0s left');
  });
});

describe('date formatting', () => {
  // Build timestamps in the runtime's local time zone, because both formatters display local time.
  // That keeps assertions identical whether workerd runs in UTC (CI/Linux) or a local zone (Windows).
  const localEpoch = (year: number, month: number, day: number, hour: number, minute = 0) =>
    new Date(year, month, day, hour, minute).getTime() / 1000;
  const jan10 = localEpoch(2027, 0, 10, 19, 50);

  it('shows a maturity date and time', () => {
    expect(plain(formatMaturityDateTime(jan10))).toBe('Jan 10, 2027, 7:50 PM');
  });

  it('shows a short date', () => {
    expect(formatShortEpochDate(jan10)).toBe('Jan 10');
  });

  it('shows the first and last day of a month and year', () => {
    expect(formatShortEpochDate(localEpoch(2026, 11, 31, 12))).toBe('Dec 31');
    expect(formatShortEpochDate(localEpoch(2027, 0, 1, 12))).toBe('Jan 1');
  });

  it('shows midnight and noon', () => {
    expect(plain(formatMaturityDateTime(localEpoch(2027, 5, 1, 0, 5)))).toBe(
      'Jun 1, 2027, 12:05 AM',
    );
    expect(plain(formatMaturityDateTime(localEpoch(2027, 5, 1, 12, 0)))).toBe(
      'Jun 1, 2027, 12:00 PM',
    );
  });
});
