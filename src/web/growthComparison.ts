// Pure growth comparison simulator for Kid Savings vs. Time Vault CDs (ADR 0034, ADR 0035).
// Permanent.
//
// Why browser-type-free pure math: lets the interactive "See how money grows" modal preview exact
// Spendable, Savings (1%/week with integer-cent flooring and $500 balance cap), and Time Vault
// (14d +4%, 30d +10%, 90d +35% packed into $5/$10/$20/$50 presets up to 10 active vaults)
// outcomes without any API call, and lets Vitest verify every scenario directly.

import {
  INVESTMENT_AMOUNT_PRESETS_CENTS,
  INVESTMENT_TERM_PRESETS,
  MAX_ACTIVE_INVESTMENTS,
  previewInvestmentBonusCents,
} from './investments';
import { previewWeeklySavingsInterestCents } from './savings';

export type GrowthTimeframeId = '30d' | '90d' | '1y';

export interface GrowthTimeframeOption {
  id: GrowthTimeframeId;
  label: string;
  days: number;
  /** Whole Mon–Sun calendar weeks that complete inside this timeframe. */
  completedWeeks: number;
}

/** Preset starting balances shown as quick-pick chips in the growth comparison modal. */
export const GROWTH_AMOUNT_PRESETS_CENTS = [500, 1000, 2000, 5000, 10_000] as const;

export const GROWTH_TIMEFRAMES: readonly GrowthTimeframeOption[] = [
  { id: '30d', label: '30 days', days: 30, completedWeeks: 4 },
  { id: '90d', label: '90 days', days: 90, completedWeeks: 12 },
  { id: '1y', label: '1 year', days: 365, completedWeeks: 52 },
] as const;

export type GrowthStrategyId = 'spendable' | 'savings' | 'vault_14' | 'vault_30' | 'vault_90';

export interface GrowthStrategyResult {
  id: GrowthStrategyId;
  label: string;
  rateLabel: string;
  accessLabel: string;
  startingCents: number;
  endingCents: number;
  earnedCents: number;
  /** Number of completed payouts (weeks for Savings, matured cycles for Time Vaults). */
  cycles: number;
  /** True when a Time Vault duration is longer than the selected timeframe (e.g. 90d in 30d view). */
  lockedBeyondTimeframe: boolean;
}

export interface GrowthComparison {
  startingCents: number;
  timeframe: GrowthTimeframeOption;
  compound: boolean;
  rows: readonly GrowthStrategyResult[];
  /** Highest ending balance among available rows (used to scale visual comparison bars). */
  maxEndingCents: number;
}

// Largest-first preset order so greedy packing maximizes invested principal within 10 active vaults.
const DESCENDING_VAULT_PRESETS_CENTS = [...INVESTMENT_AMOUNT_PRESETS_CENTS].sort((a, b) => b - a);

/**
 * Greedily packs `availableCents` into valid Time Vault presets ($50, $20, $10, $5) without
 * exceeding MAX_ACTIVE_INVESTMENTS (10), returning the total invested principal in cents.
 */
function packVaultPrincipalCents(availableCents: number): number {
  let remaining = Math.max(0, Math.trunc(availableCents));
  let invested = 0;
  let count = 0;
  for (const preset of DESCENDING_VAULT_PRESETS_CENTS) {
    while (remaining >= preset && count < MAX_ACTIVE_INVESTMENTS) {
      remaining -= preset;
      invested += preset;
      count += 1;
    }
  }
  return invested;
}

/**
 * Simulates Spendable, Savings, and all three Time Vault terms over the chosen timeframe using
 * the app's exact integer-cent rules.
 */
export function computeGrowthComparison(
  startingCents: number,
  timeframeId: GrowthTimeframeId,
  compound: boolean,
): GrowthComparison {
  const safeStart = Math.max(0, Math.trunc(startingCents));
  const timeframe =
    GROWTH_TIMEFRAMES.find((option) => option.id === timeframeId) ?? GROWTH_TIMEFRAMES[2]!;

  // 1. Spendable (0%)
  const spendableRow: GrowthStrategyResult = {
    id: 'spendable',
    label: 'Spendable',
    rateLabel: '0%',
    accessLabel: 'Spend anytime',
    startingCents: safeStart,
    endingCents: safeStart,
    earnedCents: 0,
    cycles: 0,
    lockedBeyondTimeframe: false,
  };

  // 2. Savings (1% per completed Mon–Sun week, capped at $500 interest-bearing balance)
  let savingsEnding = safeStart;
  if (compound) {
    for (let week = 0; week < timeframe.completedWeeks; week += 1) {
      savingsEnding += previewWeeklySavingsInterestCents(savingsEnding);
    }
  } else {
    savingsEnding =
      safeStart + previewWeeklySavingsInterestCents(safeStart) * timeframe.completedWeeks;
  }

  const savingsRow: GrowthStrategyResult = {
    id: 'savings',
    label: 'Savings',
    rateLabel: '1% / week',
    accessLabel: 'Withdraw anytime',
    startingCents: safeStart,
    endingCents: savingsEnding,
    earnedCents: savingsEnding - safeStart,
    cycles: timeframe.completedWeeks,
    lockedBeyondTimeframe: false,
  };

  // 3. Time Vaults (14d +4%, 30d +10%, 90d +35%)
  const vaultRows: GrowthStrategyResult[] = INVESTMENT_TERM_PRESETS.map((term) => {
    const id: GrowthStrategyId =
      term.durationDays === 14 ? 'vault_14' : term.durationDays === 30 ? 'vault_30' : 'vault_90';
    const cycles = Math.floor(timeframe.days / term.durationDays);

    if (cycles === 0) {
      return {
        id,
        label: `${term.durationDays}-day Vaults`,
        rateLabel: `+${term.bonusBps / 100}% / ${term.durationDays}d`,
        accessLabel: `Locked ${term.durationDays} days`,
        startingCents: safeStart,
        endingCents: safeStart,
        earnedCents: 0,
        cycles: 0,
        lockedBeyondTimeframe: true,
      };
    }

    let endingCents = safeStart;
    if (compound) {
      for (let cycle = 0; cycle < cycles; cycle += 1) {
        const invested = packVaultPrincipalCents(endingCents);
        if (invested > 0) {
          endingCents += previewInvestmentBonusCents(invested, term.bonusBps);
        }
      }
    } else {
      const invested = packVaultPrincipalCents(safeStart);
      const perCycleBonus = invested > 0 ? previewInvestmentBonusCents(invested, term.bonusBps) : 0;
      endingCents = safeStart + perCycleBonus * cycles;
    }

    return {
      id,
      label: `${term.durationDays}-day Vaults`,
      rateLabel: `+${term.bonusBps / 100}% / ${term.durationDays}d`,
      accessLabel: `Locked ${term.durationDays} days`,
      startingCents: safeStart,
      endingCents,
      earnedCents: endingCents - safeStart,
      cycles,
      lockedBeyondTimeframe: false,
    };
  });

  const rows: GrowthStrategyResult[] = [spendableRow, savingsRow, ...vaultRows];
  const maxEndingCents = rows.reduce(
    (max, row) => (row.lockedBeyondTimeframe ? max : Math.max(max, row.endingCents)),
    Math.max(1, safeStart),
  );

  return {
    startingCents: safeStart,
    timeframe,
    compound,
    rows,
    maxEndingCents,
  };
}
