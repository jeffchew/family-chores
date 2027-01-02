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
} from '../domain/goalNudge';
import {
  findExtraNudge,
  findWeeklyPace,
  LOW_CONFIDENCE_WEEKS,
  type ExtraNudge,
} from '../../shared/goalPlanner';
import { INVESTMENT_REF_BUY, INVESTMENT_REF_CANCEL } from '../domain/investments';
import {
  mondayOfWeek,
  nyMidnightEpoch,
  SAVINGS_POINT_REF_DEPOSIT,
  SAVINGS_POINT_REF_WITHDRAW,
} from '../domain/savings';
import {
  getKidGoalState,
  loadCorePlannerInputsWithExtra,
  loadKidActiveVaults,
  type GoalKind,
} from './goals';

/** The Home card for a kid with an active goal. */
export interface GoalNudge {
  state: Exclude<GoalNudgeState, 'none'>;
  goalId: number;
  goalKind: GoalKind;
  /** The reward's title for a reward goal, else the goal's name. */
  goalTitle: string;
  /** Linked reward details for rendering the photo/icon and one-time status on Home. */
  rewardId: number | null;
  rewardIcon: string | null;
  rewardImageVersion: number | null;
  rewardOneTime: boolean;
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
 * Statement for money the kid moved from Spendable into Savings or Time Vaults since `sinceEpoch`,
 * minus money moved back to Spendable (withdrawals and early cancels). Auto-save counts; Savings
 * interest and Time Vault bonuses do not.
 */
function prepareAddedSinceStatement(
  db: D1Database,
  kidId: number,
  sinceEpoch: number,
): D1PreparedStatement {
  return db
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
    );
}

/**
 * Builds the Home card for one kid, or `{ state: 'none' }` when there is no active goal. Early
 * states (`bought`, `waiting_parent`, `reached`, `ready_to_buy`, `waiting_vault`) skip the 8-week
 * planner SQL and pace search completely; saving states batch planner inputs + `addedSince` into
 * one D1 round trip.
 */
export async function getGoalNudge(
  db: D1Database,
  kidId: number,
  now: Date = new Date(),
): Promise<GoalNudgeResponse> {
  const goalState = await getKidGoalState(db, kidId, now);
  const { goal, savingsCents, availableCents, today } = goalState;
  if (!goal) return { state: 'none' };

  const flags = {
    kind: goal.kind,
    purchase: goal.purchase,
    reached: goal.reached,
    readyToBuy: goal.readyToBuy,
  };
  const early = earlyNudgeState(flags);
  if (early !== null) {
    const vaultMaturesOn =
      early === 'waiting_vault'
        ? vaultPayoutDate(
            await loadKidActiveVaults(db, kidId),
            savingsCents,
            availableCents,
            goal.targetCents,
          )
        : null;
    return {
      state: early,
      goalId: goal.id,
      goalKind: goal.kind,
      goalTitle: goal.reward?.title ?? goal.title,
      rewardId: goal.reward?.id ?? null,
      rewardIcon: goal.reward?.icon ?? null,
      rewardImageVersion: goal.reward?.imageVersion ?? null,
      rewardOneTime: goal.reward?.oneTime ?? false,
      targetCents: goal.targetCents,
      targetDate: goal.targetDate,
      weeklyNeededCents: null,
      addedThisWeekCents: 0,
      leftToSaveCents: 0,
      availableCents,
      suggestedDepositCents: 0,
      suggestedWithdrawCents:
        early === 'ready_to_buy' ? Math.max(0, goal.targetCents - availableCents) : 0,
      vaultMaturesOn,
      extra: null,
      earlyEstimate: false,
    };
  }

  const weekStart = nyMidnightEpoch(mondayOfWeek(today));
  const { plannerInputs, extraRows } = await loadCorePlannerInputsWithExtra<{
    added_cents: number;
  }>(
    db,
    kidId,
    {
      todayYmd: today,
      targetCents: goal.targetCents,
      targetDate: goal.targetDate,
      savingsCents,
    },
    prepareAddedSinceStatement(db, kidId, weekStart),
  );
  const addedThisWeekCents = Math.max(0, extraRows[0]?.added_cents ?? 0);
  const weeklyNeededCents = findWeeklyPace(plannerInputs);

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
    rewardId: goal.reward?.id ?? null,
    rewardIcon: goal.reward?.icon ?? null,
    rewardImageVersion: goal.reward?.imageVersion ?? null,
    rewardOneTime: goal.reward?.oneTime ?? false,
    targetCents: goal.targetCents,
    targetDate: goal.targetDate,
    weeklyNeededCents,
    addedThisWeekCents,
    leftToSaveCents: left,
    availableCents,
    suggestedDepositCents: state === 'save_more' ? Math.min(left, availableCents) : 0,
    suggestedWithdrawCents: 0,
    vaultMaturesOn: null,
    extra:
      state === 'on_pace' && weeklyNeededCents !== null
        ? findExtraNudge(plannerInputs, weeklyNeededCents, availableCents)
        : null,
    earlyEstimate: plannerInputs.activeWeeks < LOW_CONFIDENCE_WEEKS,
  };
}
