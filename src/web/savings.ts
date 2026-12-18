// Web mirror of Kid Savings Account constants and preview helpers (ADR 0035). Permanent.
//
// Why mirrored: keeps the browser bundle decoupled from Worker code while letting the Savings
// transfer modal show exact pre-canned chips ($1, $5, $10, $20) and live projected Monday interest
// impact for both deposits and withdrawals. The Worker is always authoritative on validation and math.

/** Weekly interest rate in basis points (100 bps = 1% per completed Mon–Sun week). */
export const SAVINGS_WEEKLY_RATE_BPS = 100;

/** Maximum Savings balance that earns weekly interest ($500.00 = $5.00/week max payout). */
export const SAVINGS_INTEREST_CAP_CENTS = 50_000;

/** Maximum single Savings deposit or withdrawal amount ($1,000.00). */
export const SAVINGS_MAX_TRANSFER_CENTS = 100_000;

/** Pre-canned quick-select transfer amounts in integer cents: $1, $5, $10, $20. */
export const SAVINGS_TRANSFER_PRESETS_CENTS = [100, 500, 1000, 2000] as const;

export type AutoSaveMode = 'off' | 'percent' | 'keep_spendable';

export interface AutoSaveConfig {
  mode: AutoSaveMode;
  value: number;
}

export const AUTO_SAVE_PERCENT_PRESETS = [25, 50, 75, 100] as const;
export const AUTO_SAVE_KEEP_PRESETS_CENTS = [0, 100, 200, 500, 1000] as const;

/** Mirrors Worker Auto-Save math so the UI preview matches server sweeps to the cent. */
export function previewAutoSaveCents(
  config: AutoSaveConfig,
  earnedCents: number,
  availableAfterCreditCents: number,
): number {
  const safeEarned = Math.max(0, Math.trunc(earnedCents));
  const safeAvail = Math.max(0, Math.trunc(availableAfterCreditCents));
  if (safeEarned <= 0 || safeAvail <= 0) return 0;
  if (config.mode === 'percent') {
    const pct = Math.max(0, Math.min(100, Math.trunc(config.value)));
    return Math.min(safeAvail, Math.floor((safeEarned * pct) / 100));
  }
  if (config.mode === 'keep_spendable') {
    const keep = Math.max(0, Math.trunc(config.value));
    return Math.min(safeAvail, Math.max(0, safeAvail - keep));
  }
  return 0;
}

/** Exact integer-cent preview of weekly interest for a given Mon–Sun average qualifying balance. */
export function previewWeeklySavingsInterestCents(averageBalanceCents: number): number {
  const safeAvg = Math.max(0, Math.trunc(averageBalanceCents));
  const qualifying = Math.min(safeAvg, SAVINGS_INTEREST_CAP_CENTS);
  return Math.floor((qualifying * SAVINGS_WEEKLY_RATE_BPS) / 10_000);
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
