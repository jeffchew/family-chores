// Tests for the Savings previews in src/web/savings.ts, the browser copy of the Worker's Savings
// math (ADR 0035). Permanent.
//
// Why: the Savings transfer sheet and the Auto-Save settings show a kid what a deposit will earn
// before they tap. If the preview is a cent off from what the Worker then pays, a kid sees one
// number and gets another. So each preview is pinned to exact cents and compared with the Worker
// function it mirrors over a grid of inputs.
import { describe, expect, it } from 'vitest';
import {
  AUTO_SAVE_KEEP_PRESETS_CENTS,
  AUTO_SAVE_PERCENT_PRESETS,
  SAVINGS_INTEREST_CAP_CENTS,
  SAVINGS_MAX_TRANSFER_CENTS,
  SAVINGS_TRANSFER_PRESETS_CENTS,
  SAVINGS_WEEKLY_RATE_BPS,
  previewAdjustedWeeklyInterestCents,
  previewAutoSaveCents,
  previewWeeklySavingsInterestCents,
  type AutoSaveConfig,
} from '../../src/web/lib/savings';
import * as worker from '../../src/worker/domain/savings';

describe('constants', () => {
  it('match the Worker', () => {
    expect(SAVINGS_WEEKLY_RATE_BPS).toBe(worker.SAVINGS_WEEKLY_RATE_BPS);
    expect(SAVINGS_INTEREST_CAP_CENTS).toBe(worker.SAVINGS_INTEREST_CAP_CENTS);
    expect(SAVINGS_MAX_TRANSFER_CENTS).toBe(worker.SAVINGS_MAX_TRANSFER_CENTS);
  });

  it('offer $1, $5, $10 and $20 quick amounts, all within the transfer limit', () => {
    expect([...SAVINGS_TRANSFER_PRESETS_CENTS]).toEqual([100, 500, 1000, 2000]);
    for (const c of SAVINGS_TRANSFER_PRESETS_CENTS) {
      expect(c).toBeLessThanOrEqual(SAVINGS_MAX_TRANSFER_CENTS);
    }
  });

  it('offer Auto-Save presets that the Worker accepts', () => {
    expect([...AUTO_SAVE_PERCENT_PRESETS]).toEqual([25, 50, 75, 100]);
    expect([...AUTO_SAVE_KEEP_PRESETS_CENTS]).toEqual([0, 100, 200, 500, 1000]);
    for (const pct of AUTO_SAVE_PERCENT_PRESETS) expect(pct).toBeGreaterThan(0);
    for (const c of AUTO_SAVE_KEEP_PRESETS_CENTS) {
      expect(c).toBeLessThanOrEqual(worker.MAX_AUTO_SAVE_KEEP_CENTS);
    }
  });
});

describe('previewWeeklySavingsInterestCents', () => {
  it.each([
    [0, 0],
    [99, 0],
    [100, 1],
    [199, 1],
    [200, 2],
    [10_000, 100],
    [49_999, 499],
    [50_000, 500],
    [50_100, 500],
    [1_000_000, 500],
  ])('pays interest on an average of %i cents as %i cents', (average, interest) => {
    expect(previewWeeklySavingsInterestCents(average)).toBe(interest);
  });

  it('pays nothing on a negative average', () => {
    expect(previewWeeklySavingsInterestCents(-500)).toBe(0);
  });

  it('drops a fraction of a cent from the average before working it out', () => {
    expect(previewWeeklySavingsInterestCents(199.9)).toBe(1);
    expect(previewWeeklySavingsInterestCents(100.9)).toBe(1);
    expect(previewWeeklySavingsInterestCents(99.9)).toBe(0);
  });

  it('gives the same answer as the Worker', () => {
    for (const avg of [-1, 0, 1, 99, 100, 101, 5_555, 49_999, 50_000, 50_001, 999_999]) {
      expect(previewWeeklySavingsInterestCents(avg)).toBe(
        worker.computeWeeklySavingsInterestCents(avg).interestCents,
      );
    }
  });
});

describe('previewAutoSaveCents', () => {
  const percent = (value: number): AutoSaveConfig => ({ mode: 'percent', value });
  const keep = (value: number): AutoSaveConfig => ({ mode: 'keep_spendable', value });
  const off: AutoSaveConfig = { mode: 'off', value: 0 };

  it('sweeps nothing when Auto-Save is off', () => {
    expect(previewAutoSaveCents(off, 500, 1000)).toBe(0);
    expect(previewAutoSaveCents({ mode: 'off', value: 50 }, 500, 1000)).toBe(0);
  });

  it('sweeps a share of what was just earned', () => {
    expect(previewAutoSaveCents(percent(50), 500, 1000)).toBe(250);
    expect(previewAutoSaveCents(percent(25), 500, 1000)).toBe(125);
    expect(previewAutoSaveCents(percent(100), 500, 1000)).toBe(500);
  });

  it('rounds a percent share down to a whole cent', () => {
    expect(previewAutoSaveCents(percent(50), 101, 1000)).toBe(50);
    expect(previewAutoSaveCents(percent(33), 100, 1000)).toBe(33);
    expect(previewAutoSaveCents(percent(1), 99, 1000)).toBe(0);
  });

  it('never sweeps more than is available to spend', () => {
    expect(previewAutoSaveCents(percent(100), 500, 300)).toBe(300);
    expect(previewAutoSaveCents(percent(50), 500, 100)).toBe(100);
  });

  it('keeps a percent between 0 and 100', () => {
    expect(previewAutoSaveCents(percent(150), 500, 1000)).toBe(500);
    expect(previewAutoSaveCents(percent(-20), 500, 1000)).toBe(0);
    expect(previewAutoSaveCents(percent(50.9), 500, 1000)).toBe(250);
  });

  it('sweeps whatever is above the amount to keep', () => {
    expect(previewAutoSaveCents(keep(200), 500, 1000)).toBe(800);
    expect(previewAutoSaveCents(keep(0), 500, 1000)).toBe(1000);
    expect(previewAutoSaveCents(keep(1000), 500, 1000)).toBe(0);
  });

  it('sweeps nothing when Spendable is already below the amount to keep', () => {
    expect(previewAutoSaveCents(keep(500), 100, 300)).toBe(0);
  });

  it('treats a negative amount to keep as zero', () => {
    expect(previewAutoSaveCents(keep(-50), 500, 1000)).toBe(1000);
  });

  it('sweeps nothing when nothing was earned or nothing is available', () => {
    expect(previewAutoSaveCents(percent(50), 0, 1000)).toBe(0);
    expect(previewAutoSaveCents(percent(50), -100, 1000)).toBe(0);
    expect(previewAutoSaveCents(keep(0), 0, 1000)).toBe(0);
    expect(previewAutoSaveCents(percent(50), 500, 0)).toBe(0);
    expect(previewAutoSaveCents(keep(0), 500, -10)).toBe(0);
  });

  it('gives the same answer as the Worker', () => {
    const configs: AutoSaveConfig[] = [
      off,
      { mode: 'off', value: 40 },
      ...[0, 1, 25, 33, 50, 99, 100, 150, -5].map(percent),
      ...[0, 1, 100, 250, 1000, 99_999, -5].map(keep),
    ];
    for (const config of configs) {
      for (const earned of [-10, 0, 1, 99, 101, 500, 12_345]) {
        for (const available of [-10, 0, 1, 99, 300, 1000, 50_000]) {
          expect(previewAutoSaveCents(config, earned, available)).toBe(
            worker.computeAutoSaveCents(config, earned, available),
          );
        }
      }
    }
  });
});

describe('previewAdjustedWeeklyInterestCents', () => {
  // A week that runs from second 0 to second 1000, so a move at second `now` changes the
  // average by (change × seconds left ÷ 1000).
  const week = { currentWeekStart: 0, nextPayoutAt: 1000 };
  const preview = (over: Partial<Parameters<typeof previewAdjustedWeeklyInterestCents>[0]>) =>
    previewAdjustedWeeklyInterestCents({
      savingsCents: 0,
      nextSavingsCents: 0,
      currentWeekAvgCents: 0,
      nowSec: 0,
      ...week,
      ...over,
    });

  it('counts a deposit made at the start of the week for the whole week', () => {
    expect(preview({ savingsCents: 0, nextSavingsCents: 10_000, nowSec: 0 })).toBe(100);
  });

  it('counts a deposit made half way through for half the week', () => {
    expect(preview({ savingsCents: 0, nextSavingsCents: 10_000, nowSec: 500 })).toBe(50);
  });

  it('adds to the average already earned this week', () => {
    expect(
      preview({
        savingsCents: 10_000,
        nextSavingsCents: 20_000,
        currentWeekAvgCents: 10_000,
        nowSec: 500,
      }),
    ).toBe(150);
  });

  it('counts a deposit made at the last second for nothing', () => {
    expect(
      preview({
        savingsCents: 0,
        nextSavingsCents: 10_000,
        currentWeekAvgCents: 4_000,
        nowSec: 1000,
      }),
    ).toBe(40);
  });

  it('takes a withdrawal off the average for the rest of the week', () => {
    expect(
      preview({
        savingsCents: 10_000,
        nextSavingsCents: 0,
        currentWeekAvgCents: 10_000,
        nowSec: 0,
      }),
    ).toBe(0);
    expect(
      preview({
        savingsCents: 10_000,
        nextSavingsCents: 5_000,
        currentWeekAvgCents: 10_000,
        nowSec: 500,
      }),
    ).toBe(75);
  });

  it('never lets the average go below zero', () => {
    expect(
      preview({
        savingsCents: 10_000,
        nextSavingsCents: 0,
        currentWeekAvgCents: 100,
        nowSec: 0,
      }),
    ).toBe(0);
  });

  // A week of 3 seconds with 2 left, so a $1.00 deposit moves the average by 66.67 cents.
  it('drops the fraction of a cent from the change in the average for a deposit', () => {
    // 33 + trunc(66.67) = 99 pays 0 cents. Rounding up to 67 would reach 100 and pay 1.
    expect(
      previewAdjustedWeeklyInterestCents({
        savingsCents: 0,
        nextSavingsCents: 100,
        currentWeekAvgCents: 33,
        currentWeekStart: 0,
        nextPayoutAt: 3,
        nowSec: 1,
      }),
    ).toBe(0);
  });

  it('drops the fraction of a cent toward zero for a withdrawal', () => {
    // A $1.00 withdrawal with 1 of 3 seconds left moves the average by -33.33 cents. 133 - 33 = 100
    // pays 1 cent. Flooring the change to -34 would reach 99 and pay nothing.
    expect(
      previewAdjustedWeeklyInterestCents({
        savingsCents: 100,
        nextSavingsCents: 0,
        currentWeekAvgCents: 133,
        currentWeekStart: 0,
        nextPayoutAt: 3,
        nowSec: 2,
      }),
    ).toBe(1);
  });

  it('stops counting interest on a balance above the $500 cap', () => {
    // Both balances are over the cap, so the capped balance does not change.
    expect(
      preview({
        savingsCents: 60_000,
        nextSavingsCents: 80_000,
        currentWeekAvgCents: 50_000,
        nowSec: 0,
      }),
    ).toBe(500);
    // Going from $400 to $700 only adds the $100 that is under the cap.
    expect(
      preview({
        savingsCents: 40_000,
        nextSavingsCents: 70_000,
        currentWeekAvgCents: 40_000,
        nowSec: 0,
      }),
    ).toBe(500);
    // Going from $600 down to $450 only takes off the $50 that is under the cap.
    expect(
      preview({
        savingsCents: 60_000,
        nextSavingsCents: 45_000,
        currentWeekAvgCents: 50_000,
        nowSec: 0,
      }),
    ).toBe(450);
  });

  it('never projects an average above the cap', () => {
    expect(
      preview({
        savingsCents: 0,
        nextSavingsCents: 1_000_000,
        currentWeekAvgCents: 49_000,
        nowSec: 0,
      }),
    ).toBe(500);
  });

  it('treats a negative balance as zero', () => {
    expect(
      preview({
        savingsCents: -5_000,
        nextSavingsCents: 10_000,
        currentWeekAvgCents: 0,
        nowSec: 0,
      }),
    ).toBe(100);
    expect(
      preview({
        savingsCents: 10_000,
        nextSavingsCents: -5_000,
        currentWeekAvgCents: 10_000,
        nowSec: 0,
      }),
    ).toBe(0);
  });

  it('counts a move after payout time for nothing', () => {
    expect(
      preview({
        savingsCents: 0,
        nextSavingsCents: 10_000,
        currentWeekAvgCents: 2_000,
        nowSec: 5_000,
      }),
    ).toBe(20);
  });

  it('counts a move before the week starts as the whole week, not more', () => {
    expect(
      preview({
        savingsCents: 0,
        nextSavingsCents: 10_000,
        currentWeekAvgCents: 0,
        nowSec: -5_000,
      }),
    ).toBe(100);
  });

  it('counts the whole change before payout time when the week has no length', () => {
    // The week length is treated as one second, so there is no divide by zero.
    expect(
      previewAdjustedWeeklyInterestCents({
        savingsCents: 0,
        nextSavingsCents: 10_000,
        currentWeekAvgCents: 0,
        currentWeekStart: 500,
        nextPayoutAt: 500,
        nowSec: 0,
      }),
    ).toBe(100);
    expect(
      previewAdjustedWeeklyInterestCents({
        savingsCents: 0,
        nextSavingsCents: 10_000,
        currentWeekAvgCents: 0,
        currentWeekStart: 600,
        nextPayoutAt: 500,
        nowSec: 400,
      }),
    ).toBe(100);
  });

  it('counts nothing at payout time when the week has no length', () => {
    expect(
      previewAdjustedWeeklyInterestCents({
        savingsCents: 0,
        nextSavingsCents: 10_000,
        currentWeekAvgCents: 0,
        currentWeekStart: 500,
        nextPayoutAt: 500,
        nowSec: 500,
      }),
    ).toBe(0);
  });

  it('shows no change when the balance does not move', () => {
    expect(
      preview({
        savingsCents: 10_000,
        nextSavingsCents: 10_000,
        currentWeekAvgCents: 7_777,
        nowSec: 250,
      }),
    ).toBe(77);
  });
});
