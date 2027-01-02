// Shared Kid Savings Account constants, Auto-Save types, and exact integer-cent math (ADR 0035).
// Permanent.
//
// Why shared: both the Worker (authoritative on validation, interest payouts, and Auto-Save sweeps)
// and the web app (live previews in Savings modals, growth comparison, and the goal planner) must
// agree to the cent. Pure ES2022 with no DOM or Worker globals.

/** Weekly interest rate in basis points: 100 bps = 1% per completed Mon–Sun week (1¢ per $1). */
export const SAVINGS_WEEKLY_RATE_BPS = 100;

/** Maximum Savings balance that earns weekly interest ($500.00 = $5.00/week max payout per kid). */
export const SAVINGS_INTEREST_CAP_CENTS = 50_000;

/** Maximum single Savings deposit or withdrawal amount ($1,000.00, matching transfer bounds). */
export const SAVINGS_MAX_TRANSFER_CENTS = 100_000;

export const AUTO_SAVE_MODES = ['off', 'percent', 'keep_spendable'] as const;
export type AutoSaveMode = (typeof AUTO_SAVE_MODES)[number];
export const MAX_AUTO_SAVE_KEEP_CENTS = SAVINGS_MAX_TRANSFER_CENTS;

export interface AutoSaveConfig {
  mode: AutoSaveMode;
  /** Integer 1..100 for 'percent', integer cents 0..100_000 for 'keep_spendable', or 0 for 'off'. */
  value: number;
}

/**
 * Pure integer-cent calculation for how much to auto-sweep into Savings after crediting
 * `earnedCents` (leaving `availableAfterCreditCents` available in Spendable).
 */
export function computeAutoSaveCents(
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

/**
 * Exact integer-cent weekly interest formula (ADR 0035):
 * 1% per completed Mon–Sun week on the time-weighted average qualifying balance, capped at $500.
 */
export function computeWeeklySavingsInterestCents(averageBalanceCents: number): {
  qualifyingCents: number;
  interestCents: number;
} {
  const safeAvg = Math.max(0, Math.trunc(averageBalanceCents));
  const qualifyingCents = Math.min(safeAvg, SAVINGS_INTEREST_CAP_CENTS);
  // 100 bps = 1% = 1 cent per full 100 cents ($1.00). Floor guarantees exact integer cents.
  const interestCents = Math.floor((qualifyingCents * SAVINGS_WEEKLY_RATE_BPS) / 10_000);
  return { qualifyingCents, interestCents };
}
