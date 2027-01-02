// Dialog for creating or editing a kid's savings goal (ADR 0041 step 4). Permanent.
//
// Why it exists: a kid sets a goal through one dialog with a two-choice switch at the top:
// "A money amount" (a dollar field + optional name) or "A reward from the shop" (a list of the
// kid's active rewards). Both choices share a date picker and a live forecast preview.
// The dialog also handles editing (amount goal: title, target, date; reward goal: date only).
// The reward list comes from the kid's own shop (GET /api/me/rewards), loaded when the dialog opens.
// Run by: Investments.tsx (Goal pane) and Shop.tsx ("Save for this" button on a reward).

import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Button,
  ContentSwitcher,
  InlineLoading,
  InlineNotification,
  Modal,
  preview__DatePicker as NextDatePicker,
  Switch,
  Tag,
  TextInput,
} from '@carbon/react';
import {
  ApiError,
  createGoal,
  getKidRewards,
  updateGoal,
  type KidGoal,
  type KidReward,
} from '../../api';
import {
  formatDate,
  formatDollars,
  fromPickerDate,
  householdToday,
  parseDollars,
  toPickerDate,
} from '../../lib/format';
import { projectPlan } from '../../../shared/goalPlanner';
import type { PlannerInput, PlannerPlan } from '../../../shared/goalPlanner';
import { hasRewardMedia, RewardMedia } from '../../components/RewardMedia';
import type { PreviewKid } from '../../hooks/useActiveKids';

// Quick-pick chips for the amount field.
const AMOUNT_CHIPS_CENTS = [2500, 5000, 10_000, 20_000];

// Minimum and maximum goal amounts.
const MIN_CENTS = 100;
const MAX_CENTS = 1_000_000;

// Max days out for the goal date.
const MAX_DAYS = 1095;

type GoalKindChoice = 'amount' | 'reward';

export interface GoalSetDialogProps {
  /** Set when editing an existing goal. */
  existingGoal?: KidGoal;
  /** Pre-selected reward id when opened from "Save for this" on a reward. */
  initialRewardId?: number;
  /** Current Savings + Vaults already counted toward the goal. */
  countedCents: number;
  /** Preview kid (parent View-as-kid). */
  preview?: PreviewKid;
  /** Planner inputs for the live date preview (from the last getKidGoal response). */
  plannerInputs?: {
    todayYmd: string;
    savingsCents: number;
    vaults: { maturesOn: string; principalCents: number; payoutCents: number }[];
    incomeCents: number;
    slowIncomeCents: number;
    choreValueCents: number;
    activeWeeks: number;
    baselinePlan: {
      savingsCents: number;
      vaultCents: number;
      vaultTermDays: 14 | 30 | 90;
      extraChoresPerWeek: number;
      spendingCents: number;
    };
  };
  onClose: () => void;
  onDone: () => void;
}

/** Generates a UUID-style client id. */
function newClientId(): string {
  return crypto.randomUUID();
}

/** How many days until the plan would reach `targetCents`, or null when it never does. */
function estimatedDate(
  plannerInputs: GoalSetDialogProps['plannerInputs'],
  targetCents: number,
): string | null {
  if (!plannerInputs || targetCents <= 0) return null;
  try {
    const input: PlannerInput = {
      todayYmd: plannerInputs.todayYmd,
      targetCents,
      targetDate: householdToday(MAX_DAYS),
      savingsCents: plannerInputs.savingsCents,
      vaults: plannerInputs.vaults,
      incomeCents: plannerInputs.incomeCents,
      slowIncomeCents: plannerInputs.slowIncomeCents,
      choreValueCents: plannerInputs.choreValueCents,
      activeWeeks: plannerInputs.activeWeeks,
    };
    const plan: PlannerPlan = {
      ...plannerInputs.baselinePlan,
    };
    const proj = projectPlan(input, plan);
    return proj.projectedDate ?? null;
  } catch {
    return null;
  }
}

/** Returns a sensible default target date: projected date, or 90 days if never. */
function defaultTargetDate(
  plannerInputs: GoalSetDialogProps['plannerInputs'],
  targetCents: number,
): string {
  const proj = estimatedDate(plannerInputs, targetCents);
  return proj ?? householdToday(90);
}

function goalErrorMessage(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === 'goal_exists') return 'You already have an active goal. Cancel it first.';
    if (e.code === 'reward_unavailable')
      return 'That reward is no longer in your shop. Pick a different one.';
    if (e.code === 'client_id_conflict')
      return 'That goal may have already been created. Close and check your Goal pane.';
  }
  return 'Could not save your goal. Try again.';
}

/**
 * Modal for creating or editing a kid savings goal. Handles amount goals (dollar target + optional
 * name + date) and reward goals (pick a reward + date). Pre-fills the date with the estimated
 * date from the baseline plan.
 */
export function GoalSetDialog({
  existingGoal,
  initialRewardId,
  countedCents,
  preview,
  plannerInputs,
  onClose,
  onDone,
}: GoalSetDialogProps) {
  const isEditing = !!existingGoal;
  const initialKind: GoalKindChoice =
    existingGoal?.kind ?? (initialRewardId !== undefined ? 'reward' : 'amount');

  const [kindChoice, setKindChoice] = useState<GoalKindChoice>(
    isEditing ? (existingGoal.kind as GoalKindChoice) : initialKind,
  );
  const [amountText, setAmountText] = useState(() =>
    existingGoal?.kind === 'amount' ? String(existingGoal.targetCents / 100) : '',
  );
  const [goalName, setGoalName] = useState(
    existingGoal?.kind === 'amount' && existingGoal.title !== 'Savings goal'
      ? existingGoal.title
      : '',
  );
  const [selectedRewardId, setSelectedRewardId] = useState<number | null>(
    existingGoal?.reward?.id ?? initialRewardId ?? null,
  );
  // A date the kid picked by hand, with the target it was picked for. A new target drops it, so the
  // suggested date follows the amount or reward.
  const [pickedDate, setPickedDate] = useState<{ date: string; forCents: number } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const clientIdRef = useRef(newClientId());

  // The kid's shop, loaded once. `null` while loading. A failed read shows an empty shop.
  // One-time rewards already requested or purchased are excluded from new goals (ADR 0044).
  const [shopRewards, setShopRewards] = useState<KidReward[] | null>(null);
  const previewId = preview?.id;
  useEffect(() => {
    let cancelled = false;
    getKidRewards(previewId)
      .then((res) => {
        if (cancelled) return;
        const claimed = new Set<number>([
          ...(res.pending ?? []).map((p) => p.rewardId),
          ...(res.bought ?? []).map((b) => b.rewardId),
        ]);
        setShopRewards(
          res.rewards.filter(
            (r) => !r.oneTime || !claimed.has(r.id) || r.id === existingGoal?.reward?.id,
          ),
        );
      })
      .catch(() => {
        if (!cancelled) setShopRewards([]);
      });
    return () => {
      cancelled = true;
    };
  }, [previewId, existingGoal?.reward?.id]);

  // Most expensive first. A reward over the goal cap cannot be a goal, so it is not listed.
  const rewards = useMemo(
    () =>
      (shopRewards ?? [])
        .filter((r) => r.priceCents <= MAX_CENTS)
        .sort((a, b) => b.priceCents - a.priceCents || a.title.localeCompare(b.title)),
    [shopRewards],
  );

  const amountCents = useMemo(() => parseDollars(amountText), [amountText]);
  const selectedReward = useMemo(
    () => rewards.find((r) => r.id === selectedRewardId) ?? null,
    [rewards, selectedRewardId],
  );

  // An existing reward goal keeps working at its stored price when its reward left the shop.
  const rewardGoalCents = existingGoal?.kind === 'reward' ? existingGoal.targetCents : 0;
  const targetCents =
    kindChoice === 'amount'
      ? (amountCents ?? 0)
      : (selectedReward?.priceCents ?? (isEditing ? rewardGoalCents : 0));

  // Live date estimate from the baseline plan.
  const liveEstimate = useMemo(
    () => estimatedDate(plannerInputs, targetCents),
    [plannerInputs, targetCents],
  );

  // Editing keeps the saved date. Creating suggests the date the plan reaches the target (or 90
  // days), using a $100 placeholder target until the kid has typed or picked one.
  const suggestedDate = defaultTargetDate(plannerInputs, targetCents > 0 ? targetCents : 10_000);
  const targetDate = existingGoal
    ? (pickedDate?.date ?? existingGoal.targetDate)
    : pickedDate?.forCents === targetCents
      ? pickedDate.date
      : suggestedDate;
  const minDate = householdToday(1);
  const maxDate = householdToday(MAX_DAYS);

  // Validation.
  const amountError =
    kindChoice === 'amount' && amountText.trim() !== ''
      ? amountCents === null
        ? 'Enter a valid dollar amount, e.g. $20.00'
        : amountCents < MIN_CENTS
          ? `Minimum is ${formatDollars(MIN_CENTS)}`
          : amountCents > MAX_CENTS
            ? `Maximum is ${formatDollars(MAX_CENTS)}`
            : null
      : null;
  const rewardError =
    kindChoice === 'reward' && selectedRewardId === null ? 'Pick a reward to save for' : null;
  const dateError =
    targetDate < minDate
      ? 'Target date must be at least tomorrow'
      : targetDate > maxDate
        ? `Target date can be at most ${MAX_DAYS} days from today`
        : null;

  const canSubmit =
    !submitting &&
    !amountError &&
    !rewardError &&
    !dateError &&
    targetDate !== '' &&
    (kindChoice === 'reward'
      ? selectedRewardId !== null
      : amountCents !== null && amountCents >= MIN_CENTS);

  async function handleSubmit() {
    if (!canSubmit) return;
    setSubmitting(true);
    setError(null);
    try {
      if (isEditing) {
        // Edit existing goal.
        const patch: { title?: string; targetCents?: number; targetDate?: string } = {};
        if (existingGoal.kind === 'amount') {
          if (amountCents !== null && amountCents !== existingGoal.targetCents)
            patch.targetCents = amountCents;
          const newTitle = goalName.trim() || 'Savings goal';
          if (newTitle !== existingGoal.title) patch.title = newTitle;
        }
        if (targetDate !== existingGoal.targetDate) patch.targetDate = targetDate;
        if (Object.keys(patch).length > 0) {
          await updateGoal(existingGoal.id, patch, preview?.id);
        }
      } else {
        // Create new goal.
        if (kindChoice === 'amount' && amountCents !== null) {
          await createGoal(
            {
              kind: 'amount',
              title: goalName.trim() || undefined,
              targetCents: amountCents,
              targetDate,
              clientId: clientIdRef.current,
            },
            preview?.id,
          );
        } else if (kindChoice === 'reward' && selectedRewardId !== null) {
          await createGoal(
            {
              kind: 'reward',
              rewardId: selectedRewardId,
              targetDate,
              clientId: clientIdRef.current,
            },
            preview?.id,
          );
        }
      }
      onDone();
    } catch (e) {
      setError(goalErrorMessage(e));
      // Rotate the client id so a retry is a fresh request, not a replay.
      clientIdRef.current = newClientId();
    } finally {
      setSubmitting(false);
    }
  }

  const heading = isEditing ? 'Edit your goal' : 'Set a savings goal';
  const submitLabel = submitting
    ? isEditing
      ? 'Saving…'
      : 'Setting goal…'
    : isEditing
      ? 'Save changes'
      : 'Set goal';

  return (
    <Modal
      open
      size="sm"
      modalHeading={heading}
      primaryButtonText={submitLabel}
      primaryButtonDisabled={!canSubmit}
      secondaryButtonText="Cancel"
      onRequestClose={onClose}
      onRequestSubmit={handleSubmit}
    >
      <div className="goal-dialog-body">
        {error && (
          <InlineNotification
            kind="error"
            lowContrast
            hideCloseButton
            title={error}
            className="goal-dialog-error"
          />
        )}

        {/* Kind switch — hidden when editing (kind cannot change) */}
        {!isEditing && (
          <fieldset className="goal-dialog-kind">
            <legend className="cds--label">What are you saving for?</legend>
            <ContentSwitcher
              size="md"
              selectedIndex={kindChoice === 'amount' ? 0 : 1}
              onChange={({ index }) => setKindChoice(index === 0 ? 'amount' : 'reward')}
            >
              <Switch name="amount" text="A money amount" />
              <Switch name="reward" text="A reward from the shop" />
            </ContentSwitcher>
          </fieldset>
        )}

        {/* Amount kind */}
        {kindChoice === 'amount' && (
          <>
            <div className="goal-dialog-field">
              <TextInput
                id="goal-amount"
                labelText="Target amount"
                placeholder="$20.00"
                value={amountText}
                onChange={(e) => setAmountText(e.target.value)}
                invalid={amountError !== null}
                invalidText={amountError ?? ''}
                disabled={isEditing ? false : false}
              />
              <div
                className="invest-preset-group goal-amount-chips"
                role="group"
                aria-label="Quick amounts"
              >
                {AMOUNT_CHIPS_CENTS.map((cents) => (
                  <Button
                    key={cents}
                    kind={amountCents === cents ? 'primary' : 'tertiary'}
                    size="sm"
                    type="button"
                    aria-pressed={amountCents === cents}
                    onClick={() => setAmountText(String(cents / 100))}
                  >
                    {formatDollars(cents)}
                  </Button>
                ))}
              </div>
            </div>
            <TextInput
              id="goal-name"
              className="goal-dialog-field"
              labelText="Goal name (optional)"
              placeholder="Savings goal"
              value={goalName}
              maxLength={40}
              onChange={(e) => setGoalName(e.target.value)}
            />
          </>
        )}

        {/* Reward kind */}
        {kindChoice === 'reward' && (
          <div className="goal-dialog-field">
            {shopRewards === null ? (
              <InlineLoading description="Loading your shop" />
            ) : rewards.length === 0 ? (
              <p className="chore-meta">Ask a parent to add a reward you want</p>
            ) : (
              <fieldset>
                <legend className="cds--label">Pick a reward</legend>
                <div className="goal-reward-list">
                  {rewards.map((r) => {
                    const sel = selectedRewardId === r.id;
                    const alreadyHas = countedCents >= r.priceCents;
                    const haveCents = Math.min(countedCents, r.priceCents);
                    return (
                      <button
                        key={r.id}
                        type="button"
                        className={`goal-reward-item${sel ? ' goal-reward-item--selected' : ''}`}
                        aria-pressed={sel}
                        onClick={() => setSelectedRewardId(r.id)}
                        disabled={isEditing}
                      >
                        <span className="goal-reward-lead">
                          {hasRewardMedia(r.icon, r.imageVersion) && (
                            <RewardMedia
                              rewardId={r.id}
                              icon={r.icon}
                              imageVersion={r.imageVersion}
                              size="sm"
                            />
                          )}
                          <span className="goal-reward-title">{r.title}</span>
                          {r.oneTime && (
                            <Tag size="sm" type="purple" className="goal-reward-tag">
                              One-time
                            </Tag>
                          )}
                        </span>
                        <span className="goal-reward-price">
                          <strong>{formatDollars(r.priceCents)}</strong>
                          {alreadyHas ? (
                            <Tag size="sm" type="green" className="goal-reward-tag">
                              Have it!
                            </Tag>
                          ) : (
                            <span className="chore-meta">
                              You have {formatDollars(haveCents)} saved
                            </span>
                          )}
                        </span>
                      </button>
                    );
                  })}
                </div>
                {rewardError && (
                  <p className="cds--form-requirement" role="alert">
                    {rewardError}
                  </p>
                )}
              </fieldset>
            )}
          </div>
        )}

        {/* Target date */}
        <div className="goal-dialog-field">
          {/* Keyed by target so switching amount chips or rewards refreshes the suggested date. */}
          <NextDatePicker.DatePicker
            key={`${existingGoal?.id ?? 'new'}-${kindChoice}-${targetCents}`}
            dateFormat="m/d/Y"
            datePickerType="single"
            minDate={toPickerDate(minDate)}
            maxDate={toPickerDate(maxDate)}
            onChange={([d]) => {
              if (!(d instanceof Date)) return;
              const next = fromPickerDate(d);
              // NextDatePicker emits its starting value on mount; only record deliberate changes.
              if (next !== targetDate) {
                setPickedDate({ date: next, forCents: targetCents });
              }
            }}
          >
            <NextDatePicker.DatePickerInput
              id="goal-target-date"
              labelText="Target date"
              placeholder="mm/dd/yyyy"
              value={toPickerDate(targetDate)}
              invalid={dateError !== null}
              invalidText={dateError ?? ''}
            />
          </NextDatePicker.DatePicker>
          {liveEstimate && liveEstimate !== targetDate && (
            <p className="chore-meta goal-date-hint">
              At your current saving pace you'd reach this by{' '}
              <strong>{formatDate(liveEstimate)}</strong>.
            </p>
          )}
        </div>
      </div>
    </Modal>
  );
}
