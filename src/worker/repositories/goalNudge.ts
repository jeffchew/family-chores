// Weekly goal nudge for kid Home (ADR 0041 section 5a). Permanent.
//
// Why a dedicated repository: ADR 0003 keeps SQL inside src/worker/repositories and scopes every
// read by kid_id. The nudge is a read: it never writes a goal, a ledger row or anything else, so
// invariants I1 to I7 are untouched and a GET stays free of writes.
//
// The numbers come from the same planner inputs as GET /api/me/goal, plus one small ledger read
// for "added this week". The state is picked by the pure classifier in ../goalNudge.
import {
  classifyNudge,
  earlyNudgeState,
  leftToSaveCents,
  vaultPayoutDate,
  type GoalNudgeState,
} from '../goalNudge';
import { findExtraNudge, findWeeklyPace, type ExtraNudge } from '../goalPlanner';
import { INVESTMENT_REF_BUY, INVESTMENT_REF_CANCEL } from '../investments';
import { localDate } from '../recurrence';
import {
  mondayOfWeek,
  nyMidnightEpoch,
  SAVINGS_POINT_REF_DEPOSIT,
  SAVINGS_POINT_REF_WITHDRAW,
} from '../savings';
import { getKidGoalPayload, type GoalKind } from './goals';

/** The Home card for a kid with an active goal. */
export interface GoalNudge {
  state: Exclude<GoalNudgeState, 'none'>;
  goalId: number;
  goalKind: GoalKind;
  /** The reward's title for a reward goal, else the goal's name. */
  goalTitle: string;
  targetCents: number;
  targetDate: string;
  /** Whole-dollar weekly Savings deposit that makes the date. Null when no deposit can. */
  weeklyNeededCents: number | null;
  /** Spendable moved into Savings or Time Vaults since Monday 00:00, net of moves back. */
  addedThisWeekCents: number;
  leftToSaveCents: number;
  availableCents: number;
  /** `save_more`: what the Deposit button fills in (the amount left, or all the kid has). */
  suggestedDepositCents: number;
  /** `ready_to_buy`: what the Get it button withdraws from Savings. 0 when Spendable covers it. */
  suggestedWithdrawCents: number;
  /** `waiting_vault`: the New York date the Time Vault that completes the price pays out. */
  vaultMaturesOn: string | null;
  /** `on_pace` only: a small extra deposit that moves the date by at least 1 day. */
  extra: ExtraNudge | null;
  earlyEstimate: boolean;
}

export type GoalNudgeResponse = { state: 'none' } | GoalNudge;

/**
 * Money the kid moved from Spendable into Savings or Time Vaults since `sinceEpoch`, minus money
 * moved back to Spendable (withdrawals and early cancels), never below zero. Auto-save counts.
 * Savings interest and Time Vault bonuses are not the kid's own saving, so they do not.
 */
async function addedSince(db: D1Database, kidId: number, sinceEpoch: number): Promise<number> {
  const row = await db
    .prepare(
      `SELECT COALESCE(SUM(-delta_cents), 0) AS added_cents
       FROM point_ledger
       WHERE kid_id = ? AND created_at >= ? AND ref_type IN (?, ?, ?, ?)`,
    )
    .bind(
      kidId,
      sinceEpoch,
      SAVINGS_POINT_REF_DEPOSIT,
      SAVINGS_POINT_REF_WITHDRAW,
      INVESTMENT_REF_BUY,
      INVESTMENT_REF_CANCEL,
    )
    .first<{ added_cents: number }>();
  return Math.max(0, row?.added_cents ?? 0);
}

/**
 * Builds the Home card for one kid, or `{ state: 'none' }` when there is no active goal. The
 * weekly pace is a bounded binary search over the planner, so it is only run for the states that
 * need it.
 */
export async function getGoalNudge(
  db: D1Database,
  kidId: number,
  now: Date = new Date(),
): Promise<GoalNudgeResponse> {
  const payload = await getKidGoalPayload(db, kidId, now);
  const { goal, plannerInputs, forecast, availableCents } = payload;
  if (!goal || !plannerInputs || !forecast) return { state: 'none' };

  const flags = {
    kind: goal.kind,
    purchase: goal.purchase,
    reached: goal.reached,
    readyToBuy: goal.readyToBuy,
  };
  const needsPace = earlyNudgeState(flags) === null;
  const addedThisWeekCents = needsPace
    ? await addedSince(db, kidId, nyMidnightEpoch(mondayOfWeek(localDate(now))))
    : 0;
  const weeklyNeededCents = !needsPace
    ? null
    : forecast.status === 'behind'
      ? forecast.weeklyNeededCents
      : findWeeklyPace(plannerInputs);

  const state = classifyNudge({
    ...flags,
    availableCents,
    weeklyNeededCents,
    addedThisWeekCents,
    usualLeftOverCents: Math.max(
      0,
      plannerInputs.incomeCents - plannerInputs.baselinePlan.spendingCents,
    ),
    activeWeeks: plannerInputs.activeWeeks,
  });

  const left =
    weeklyNeededCents === null ? 0 : leftToSaveCents(weeklyNeededCents, addedThisWeekCents);
  return {
    state,
    goalId: goal.id,
    goalKind: goal.kind,
    goalTitle: goal.reward?.title ?? goal.title,
    targetCents: goal.targetCents,
    targetDate: goal.targetDate,
    weeklyNeededCents,
    addedThisWeekCents,
    leftToSaveCents: left,
    availableCents,
    suggestedDepositCents: state === 'save_more' ? Math.min(left, availableCents) : 0,
    suggestedWithdrawCents:
      state === 'ready_to_buy' ? Math.max(0, goal.targetCents - availableCents) : 0,
    vaultMaturesOn:
      state === 'waiting_vault'
        ? vaultPayoutDate(
            plannerInputs.vaults,
            payload.savingsCents,
            availableCents,
            goal.targetCents,
          )
        : null,
    extra:
      state === 'on_pace' && weeklyNeededCents !== null
        ? findExtraNudge(plannerInputs, weeklyNeededCents, availableCents)
        : null,
    earlyEstimate: forecast.confidence === 'low',
  };
}
