// Web-side Kid Savings Account UI presets and projected interest helpers (ADR 0035). Permanent.
// Canonical Savings rates, caps, Auto-Save types, and exact math live in `src/shared/savings.ts`.
import {
  SAVINGS_INTEREST_CAP_CENTS,
  SAVINGS_MAX_TRANSFER_CENTS,
  SAVINGS_WEEKLY_RATE_BPS,
  computeAutoSaveCents,
  computeWeeklySavingsInterestCents,
  type AutoSaveConfig,
  type AutoSaveMode,
} from '../../shared/savings';

export {
  SAVINGS_INTEREST_CAP_CENTS,
  SAVINGS_MAX_TRANSFER_CENTS,
  SAVINGS_WEEKLY_RATE_BPS,
  computeAutoSaveCents as previewAutoSaveCents,
  type AutoSaveConfig,
  type AutoSaveMode,
};

/** Pre-canned quick-select transfer amounts in integer cents: $1, $5, $10, $20. */
export const SAVINGS_TRANSFER_PRESETS_CENTS = [100, 500, 1000, 2000] as const;

export const AUTO_SAVE_PERCENT_PRESETS = [25, 50, 75, 100] as const;
export const AUTO_SAVE_KEEP_PRESETS_CENTS = [0, 100, 200, 500, 1000] as const;

/** Exact integer-cent preview of weekly interest for a given Mon–Sun average qualifying balance. */
export function previewWeeklySavingsInterestCents(averageBalanceCents: number): number {
  return computeWeeklySavingsInterestCents(averageBalanceCents).interestCents;
}

/**
 * Estimates the new projected Monday interest payout after moving Savings from `savingsCents`
 * to `nextSavingsCents` at `nowSec`, pro-rating the change across the remaining seconds of the
 * current Mon–Sun ET week.
 */
export function previewAdjustedWeeklyInterestCents(params: {
  savingsCents: number;
  nextSavingsCents: number;
  currentWeekAvgCents: number;
  currentWeekStart: number;
  nextPayoutAt: number;
  nowSec: number;
}): number {
  const weekDuration = Math.max(1, params.nextPayoutAt - params.currentWeekStart);
  const remainingSec = Math.max(0, Math.min(weekDuration, params.nextPayoutAt - params.nowSec));
  const beforeCapped = Math.min(Math.max(0, params.savingsCents), SAVINGS_INTEREST_CAP_CENTS);
  const afterCapped = Math.min(Math.max(0, params.nextSavingsCents), SAVINGS_INTEREST_CAP_CENTS);
  const deltaAvg = Math.trunc(((afterCapped - beforeCapped) * remainingSec) / weekDuration);
  const nextAvg = Math.max(
    0,
    Math.min(SAVINGS_INTEREST_CAP_CENTS, params.currentWeekAvgCents + deltaAvg),
  );
  return previewWeeklySavingsInterestCents(nextAvg);
}

/** Canned question submitted to the assistant from the Savings pane explainer link. */
export const SAVINGS_EXPLAINER_PROMPT = 'How does Savings work?';
