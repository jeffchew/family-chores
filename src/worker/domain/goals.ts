// Limits and defaults for kid savings goals (ADR 0041). Permanent.
//
// Why a separate file: the route input checks and the goal repository share these numbers, and
// the planner added later reads the same horizon. Pure constants, no database or clock.

export type GoalKind = 'amount' | 'reward';
export type GoalStatus = 'active' | 'completed' | 'cancelled';
/** What the kid's shop history says about a reward goal's reward, since the goal was set. */
export type GoalPurchase = 'none' | 'pending' | 'approved';

/** Largest goal target: $10,000.00. Matches the savings_goals CHECK. */
export const MAX_GOAL_CENTS = 1_000_000;

/** Smallest amount goal: $1.00. Reward goals follow the reward's own price. */
export const MIN_AMOUNT_GOAL_CENTS = 100;

/** Longest goal title in characters. Matches the savings_goals CHECK. */
export const MAX_GOAL_TITLE = 40;

/** Title used when a kid sets an amount goal without naming it. */
export const DEFAULT_AMOUNT_GOAL_TITLE = 'Savings goal';

/** Furthest target date, in days from today (3 years). It is also the planner's horizon. */
export const MAX_GOAL_DAYS = 1095;

/** How many finished goals the Goal screen lists. */
export const RECENT_GOALS_LIMIT = 5;
