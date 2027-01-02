// The weekly goal nudge on kid Home: which card to show (ADR 0041 section 5a). Permanent.
//
// Why a pure module: the card shows exactly one of ten states, picked in a fixed order, and the
// copy must never promise something the numbers do not back. Plain inputs and plain output let
// Vitest check every state and every boundary without a database. The repository assembles the
// numbers (src/worker/repositories/goalNudge.ts) and the planner supplies the pace and the extra.
import type { PlannerVault } from './goalPlanner';
import type { GoalKind, GoalPurchase } from '../repositories/goals';

/** The one state the Home card shows. `none` means there is no active goal. */
export type GoalNudgeState =
  | 'none'
  | 'bought'
  | 'waiting_parent'
  | 'reached'
  | 'ready_to_buy'
  | 'waiting_vault'
  | 'too_big'
  | 'on_pace'
  | 'save_more'
  | 'no_spendable';

export interface NudgeInput {
  kind: GoalKind;
  purchase: GoalPurchase;
  /** Savings plus Time Vaults has covered the target. */
  reached: boolean;
  /** Reward goal: Savings plus available Spendable covers the price. */
  readyToBuy: boolean;
  /** Spendable not held for a pending request. */
  availableCents: number;
  /** Smallest constant weekly Savings deposit that makes the date. Null when none can. */
  weeklyNeededCents: number | null;
  addedThisWeekCents: number;
  /** Median weekly income minus median weekly spending, floored at 0. */
  usualLeftOverCents: number;
  /** Completed weeks, out of the last 8, with any activity. 0 means there is nothing to judge by. */
  activeWeeks: number;
}

/**
 * The states that need no weekly pace: `bought`, `waiting_parent`, `reached`, `ready_to_buy` and
 * `waiting_vault`. Null when the goal is still being saved for. Checked first, so the caller can
 * skip the pace search (about 25 planner runs) for them.
 */
export function earlyNudgeState(
  input: Pick<NudgeInput, 'kind' | 'purchase' | 'reached' | 'readyToBuy'>,
): Exclude<GoalNudgeState, 'none'> | null {
  if (input.kind === 'reward') {
    if (input.purchase === 'approved') return 'bought';
    if (input.purchase === 'pending') return 'waiting_parent';
    if (input.readyToBuy) return 'ready_to_buy';
    if (input.reached) return 'waiting_vault';
    return null;
  }
  return input.reached ? 'reached' : null;
}

/**
 * Picks the card state in the order the ADR fixes: `bought`, `waiting_parent`, then `reached`,
 * `ready_to_buy` or `waiting_vault`, then `too_big`, then `on_pace`, then `save_more` or
 * `no_spendable`.
 */
export function classifyNudge(input: NudgeInput): Exclude<GoalNudgeState, 'none'> {
  const early = earlyNudgeState(input);
  if (early) return early;

  const needed = input.weeklyNeededCents;
  // A date with no deposit Monday left (null) can never be met by saving, so it is "too big" for
  // the plan. A kid with no history has no "usual" to compare with, so is never called too big.
  if (needed === null) return 'too_big';
  if (needed > 0 && input.activeWeeks > 0 && needed > input.usualLeftOverCents) return 'too_big';

  if (leftToSaveCents(needed, input.addedThisWeekCents) === 0) return 'on_pace';
  return input.availableCents > 0 ? 'save_more' : 'no_spendable';
}

/** What is still to save this week: the weekly pace minus what the kid already moved. */
export function leftToSaveCents(weeklyNeededCents: number, addedThisWeekCents: number): number {
  return Math.max(0, weeklyNeededCents - Math.max(0, addedThisWeekCents));
}

/**
 * The date the Time Vaults that a reward goal is waiting on pay out. Vaults pay out soonest
 * first, and this is the date the one that makes `Savings + Spendable` cover the price pays.
 * Null when Time Vaults cannot close the gap.
 */
export function vaultPayoutDate(
  vaults: readonly PlannerVault[],
  savingsCents: number,
  availableCents: number,
  targetCents: number,
): string | null {
  let have = savingsCents + availableCents;
  const byDate = [...vaults].sort((a, b) => a.maturesOn.localeCompare(b.maturesOn));
  for (const vault of byDate) {
    have += vault.payoutCents;
    if (have >= targetCents) return vault.maturesOn;
  }
  return null;
}
