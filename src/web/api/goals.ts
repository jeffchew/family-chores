// Kid Savings Goals and weekly Home goal nudge API types and helpers (ADR 0041). Permanent.
// Why it exists: keeps goal CRUD, planner projections, and nudge contracts grouped together.
// Run by: GoalPane.tsx, GoalSetDialog.tsx, KidHomeGoalCard.tsx, Shop.tsx, and re-exported
// through src/web/api.ts.

import { api } from './client';
import type { KidShopResponse } from './core';

export type GoalKind = 'amount' | 'reward';
export type GoalStatus = 'active' | 'completed' | 'cancelled';
export type GoalPurchase = 'none' | 'pending' | 'approved';
export type GoalForecastStatus = 'reached' | 'ahead' | 'on_track' | 'behind';
export type GoalConfidence = 'low' | 'normal';

export interface GoalReward {
  id: number;
  title: string;
  priceCents: number;
  icon: string | null;
  imageVersion?: number | null;
  oneTime?: boolean;
  offered: boolean;
}

export interface KidGoal {
  id: number;
  kind: GoalKind;
  title: string;
  targetCents: number;
  targetDate: string;
  createdAt: number;
  createdBy: number;
  reached: boolean;
  readyToBuy: boolean;
  purchase: GoalPurchase;
  reward: GoalReward | null;
}

export interface GoalHistoryEntry {
  id: number;
  kind: GoalKind;
  title: string;
  targetCents: number;
  targetDate: string;
  status: 'completed' | 'cancelled';
  createdAt: number;
  resolvedAt: number | null;
}

export interface PlannerSeriesPoint {
  day: number;
  date: string;
  countedCents: number;
}

export interface PlannerMaturityMarker {
  date: string;
  principalCents: number;
  bonusCents: number;
}

export interface PlannerProjection {
  reachedDay: number | null;
  projectedDate: string | null;
  series: PlannerSeriesPoint[];
  maturities: PlannerMaturityMarker[];
  countedAtTargetCents: number;
  overBudgetCents: number;
}

export interface GoalForecastResponse {
  status: GoalForecastStatus;
  confidence: GoalConfidence;
  expected: PlannerProjection;
  slow: PlannerProjection;
  noGrowth: PlannerProjection;
  gapCents: number;
  weeklyNeededCents: number | null;
  overBudgetCents: number;
  vaultMaturesAfterTarget: boolean;
}

export interface PlannerVault {
  maturesOn: string;
  principalCents: number;
  payoutCents: number;
}

export interface PlannerPlan {
  savingsCents: number;
  vaultCents: number;
  vaultTermDays: 14 | 30 | 90;
  extraChoresPerWeek: number;
  spendingCents: number;
}

export interface GoalChoreHeadroom {
  /** Display title of the chore template. */
  title: string;
  /** Payout per completion. */
  valueCents: number;
  /** Max completions per period (e.g. 5 means up to 5 per week). */
  maxPerPeriod: number;
}

export interface GoalPlannerInputs {
  todayYmd: string;
  targetCents: number;
  targetDate: string;
  savingsCents: number;
  vaults: PlannerVault[];
  incomeCents: number;
  slowIncomeCents: number;
  choreValueCents: number;
  activeWeeks: number;
  baselinePlan: PlannerPlan;
  /** Repeatable assigned chores with more than 1 completion per period (lever data). */
  choreHeadroom: GoalChoreHeadroom[];
  /**
   * Top spending items from the last 8 weeks, by total spent descending. Used by the
   * "spend less on a reward" lever. Only reward-kind spending is included.
   */
  spendingBreakdown: Array<{ title: string; weeklyMedianCents: number }>;
}

export interface KidGoalPayload {
  goal: KidGoal | null;
  savingsCents: number;
  vaultsCents: number;
  countedCents: number;
  availableCents: number;
  recent: GoalHistoryEntry[];
  plannerInputs: GoalPlannerInputs | null;
  forecast: GoalForecastResponse | null;
  serverNow: number;
  today: string;
}

function goalBasePath(previewKidId?: number): string {
  return previewKidId !== undefined ? `/api/admin/kids/${previewKidId}/goal` : '/api/me/goal';
}

/**
 * Loads the kid's active goal, counted balance, planner inputs, baseline forecast, and history.
 * With no goal, `plannerInputs` is still set so the Set a goal dialog can suggest a date.
 */
export function getKidGoal(previewKidId?: number): Promise<KidGoalPayload> {
  return api<KidGoalPayload>('GET', goalBasePath(previewKidId));
}

/** Loads the kid's own shop (the rewards offered to them) for the reward picker in the goal dialog. */
export function getKidRewards(previewKidId?: number): Promise<KidShopResponse> {
  return api<KidShopResponse>(
    'GET',
    previewKidId !== undefined ? `/api/admin/kids/${previewKidId}/rewards` : '/api/me/rewards',
  );
}

/** Creates a new savings goal. */
export function createGoal(
  body:
    | { kind: 'amount'; title?: string; targetCents: number; targetDate: string; clientId: string }
    | { kind: 'reward'; rewardId: number; targetDate: string; clientId: string },
  previewKidId?: number,
): Promise<{ id: number; replay: boolean }> {
  return api<{ id: number; replay: boolean }>('POST', goalBasePath(previewKidId), body);
}

/** Updates the active goal's title, target, or date (amount goal) or date only (reward goal). */
export function updateGoal(
  goalId: number,
  body: { title?: string; targetCents?: number; targetDate?: string },
  previewKidId?: number,
): Promise<{ ok: true }> {
  const base = goalBasePath(previewKidId);
  return api<{ ok: true }>('PATCH', `${base}/${goalId}`, body);
}

/** Completes the active goal (the Celebrate / Done tap). */
export function completeGoal(goalId: number, previewKidId?: number): Promise<{ ok: true }> {
  const base = goalBasePath(previewKidId);
  return api<{ ok: true }>('POST', `${base}/${goalId}/complete`);
}

/** Cancels the active goal. */
export function cancelGoal(goalId: number, previewKidId?: number): Promise<{ ok: true }> {
  const base = goalBasePath(previewKidId);
  return api<{ ok: true }>('POST', `${base}/${goalId}/cancel`);
}

// The weekly goal card on kid Home (ADR 0041 section 5a). The Worker picks exactly one state.
export type GoalNudgeState =
  | 'bought'
  | 'waiting_parent'
  | 'reached'
  | 'ready_to_buy'
  | 'waiting_vault'
  | 'too_big'
  | 'on_pace'
  | 'save_more'
  | 'no_spendable';

export interface GoalNudgeExtra {
  cents: number;
  daysSooner: number;
  interestCents: number;
}

export interface GoalNudge {
  state: GoalNudgeState;
  goalId: number;
  goalKind: GoalKind;
  goalTitle: string;
  rewardId?: number | null;
  rewardIcon?: string | null;
  rewardImageVersion?: number | null;
  rewardOneTime?: boolean;
  targetCents: number;
  targetDate: string;
  weeklyNeededCents: number | null;
  addedThisWeekCents: number;
  leftToSaveCents: number;
  availableCents: number;
  suggestedDepositCents: number;
  suggestedWithdrawCents: number;
  vaultMaturesOn: string | null;
  extra: GoalNudgeExtra | null;
  earlyEstimate: boolean;
}

export type GoalNudgeResponse = { state: 'none' } | GoalNudge;

/** Loads the Home card for the kid's active goal, or `{ state: 'none' }`. Read-only. */
export function getGoalNudge(previewKidId?: number): Promise<GoalNudgeResponse> {
  return api<GoalNudgeResponse>('GET', `${goalBasePath(previewKidId)}/nudge`);
}
