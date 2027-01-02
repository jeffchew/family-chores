// The weekly goal card at the top of kid Home (ADR 0041 section 5a). Permanent.
//
// Why it exists: the forecast on the Goal pane is a place a kid has to go to. This card turns it
// into one small action this week, with a button that opens the existing Deposit dialog. The
// Worker picks exactly one of nine states and does all the arithmetic (GET /api/me/goal/nudge, or
// the /api/admin/kids/:id twin in View as kid), so this file only chooses words and buttons.
// A kid with no active goal gets a short prompt to set one, whose button opens the Set a savings
// goal dialog right here on Home.
//
// Tone rules from the ADR: it is "this week's goal", never "you are behind". Status words such as
// Behind stay on the Goal pane. No guilt copy, no countdown pressure, and an extra-saving line is
// only ever built from numbers the Worker computed. "Dismiss" hides the card for the rest of the
// household day, on this device only (nothing is sent to the server).
// Run by: KidHome.tsx, for a kid and for a parent's View-as-kid preview. Never on a
// parent's own Home. Online only: offline, or on any failure, the card is simply not shown.
import { lazy, Suspense, useCallback, useEffect, useState, type ReactNode } from 'react';
import { Button, InlineLoading, InlineNotification, ProgressBar, Tag, Tile } from '@carbon/react';
import { Flag } from '@carbon/icons-react';
import {
  completeGoal,
  getGoalNudge,
  getKidGoal,
  getKidSavings,
  type GoalNudge,
  type GoalNudgeResponse,
  type KidGoalPayload,
  type KidSavingsResponse,
} from '../../api';
import { LazyViewErrorBoundary } from '../../components/AppErrorBoundary';
import { formatDate, formatDollars, householdToday } from '../../lib/format';
import { hasRewardMedia, RewardMedia } from '../../components/RewardMedia';
import { playSound, RANDOM_SOUND } from '../../lib/sounds';
import type { SavingsTransferMode } from '../investments/SavingsTransferModal';
import type { PreviewKid } from '../../hooks/useActiveKids';

const GoalSetDialog = lazy(() =>
  import('../goals/GoalSetDialog').then((m) => ({ default: m.GoalSetDialog })),
);
const SavingsTransferModal = lazy(() =>
  import('../investments/SavingsTransferModal').then((m) => ({ default: m.SavingsTransferModal })),
);

/** The name an amount goal gets when the kid typed none (src/worker/goals.ts). */
const DEFAULT_AMOUNT_GOAL_TITLE = 'Savings goal';

const HIDDEN_KEY_PREFIX = 'goalNudgeHidden:';

// "Dismiss" is kept per kid and per day on the device. Storage can be blocked, which only means
// the card comes back sooner.
function hiddenToday(kidKey: string): boolean {
  try {
    return localStorage.getItem(HIDDEN_KEY_PREFIX + kidKey) === householdToday();
  } catch {
    return false;
  }
}

function hideForToday(kidKey: string): void {
  try {
    localStorage.setItem(HIDDEN_KEY_PREFIX + kidKey, householdToday());
  } catch {
    // Not saved: the card shows again on the next load.
  }
}

/** The goal as it reads inside a sentence: the reward title, the typed name, or "your savings goal". */
function goalName(nudge: GoalNudge): string {
  return nudge.goalKind === 'amount' && nudge.goalTitle === DEFAULT_AMOUNT_GOAL_TITLE
    ? 'your savings goal'
    : nudge.goalTitle;
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

// Which dialog is open: Deposit or Withdraw, with the amount to start from.
interface OpenTransfer {
  mode: SavingsTransferMode;
  suggestedCents: number;
  // Set on "Get it": after the withdraw the kid goes on to the shop to request the reward.
  thenOpenRewards: boolean;
  savings: KidSavingsResponse;
}

interface KidHomeGoalCardProps {
  /** Set when a parent is previewing this kid (ADR 0022). */
  preview?: PreviewKid;
  /** Whose "Dismiss" this is, so two kids on one device do not share it. */
  kidKey: string;
  /** Changes when Home wants the card read again. */
  refresh: number;
  /** Tells the screen above that money moved, so the balance is read again. */
  onChanged: () => void;
  /** Opens Investments on the Goal pane. */
  onSeeGoal: () => void;
  /** Opens the kid's chores. */
  onOpenChores: () => void;
  /** Opens the shop, where the kid requests the reward. */
  onOpenRewards: () => void;
}

/** The weekly goal card, or a prompt to set a goal when there is no active goal. */
export function KidHomeGoalCard({
  preview,
  kidKey,
  refresh,
  onChanged,
  onSeeGoal,
  onOpenChores,
  onOpenRewards,
}: KidHomeGoalCardProps) {
  const previewId = preview?.id;
  const [nudge, setNudge] = useState<GoalNudgeResponse | null>(null);
  const [hidden, setHidden] = useState(() => hiddenToday(kidKey));
  const [transfer, setTransfer] = useState<OpenTransfer | null>(null);
  // The kid's goal data while the Set a savings goal dialog is open (from the no-goal prompt).
  const [goalSet, setGoalSet] = useState<KidGoalPayload | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Bumped after a deposit, withdraw or Done, so the card is read again.
  const [reload, setReload] = useState(0);

  const load = useCallback(() => {
    // Set when this effect is replaced or the card goes away, so a slow older answer cannot
    // overwrite a newer one.
    let cancelled = false;
    getGoalNudge(previewId).then(
      (res) => {
        if (!cancelled) setNudge(res);
      },
      () => {
        // Offline or a blip: Home stays usable without the card, and an older card stays put.
      },
    );
    return () => {
      cancelled = true;
    };
  }, [previewId]);

  useEffect(() => load(), [load, refresh, reload]);

  if (!nudge || hidden) return null;

  // No active goal: ask the kid to set one. "Dismiss" hides it for the day like the other states.
  if (nudge.state === 'none') {
    return (
      <>
        <Tile className="goal-nudge-tile">
          <div className="goal-nudge-header">
            <h2 className="goal-nudge-title">
              <Flag size={20} aria-hidden="true" />
              <span>Set a savings goal</span>
            </h2>
          </div>
          {error && <InlineNotification kind="error" lowContrast hideCloseButton title={error} />}
          <p className="goal-nudge-text">
            Pick something you want to save for and see how soon you can get it.
          </p>
          <div className="goal-nudge-actions">
            <Button kind="primary" size="md" disabled={busy} onClick={() => void openGoalSet()}>
              Set a goal
            </Button>
            <Button kind="ghost" size="md" onClick={notNow}>
              Dismiss
            </Button>
          </div>
        </Tile>
        {goalSet && (
          <LazyViewErrorBoundary
            title="Could not open goal dialog."
            offlineTitle="Setting a goal needs a connection."
            backLabel="Close"
            onBack={() => setGoalSet(null)}
            overlay
            overlayLabel="Set a savings goal"
          >
            <Suspense fallback={<InlineLoading description="Loading goal dialog" />}>
              <GoalSetDialog
                countedCents={goalSet.countedCents}
                preview={preview}
                plannerInputs={goalSet.plannerInputs ?? undefined}
                onClose={() => setGoalSet(null)}
                onDone={() => {
                  // The next read has a goal, so this prompt turns into the weekly goal card. The
                  // old answer is dropped so the prompt does not flash while that read is on its way.
                  setGoalSet(null);
                  setNudge(null);
                  setReload((n) => n + 1);
                  onChanged();
                }}
              />
            </Suspense>
          </LazyViewErrorBoundary>
        )}
      </>
    );
  }

  const name = goalName(nudge);
  const needed = nudge.weeklyNeededCents;

  // Reads the kid's goal data (the dialog needs it for the date estimate), then opens the dialog.
  async function openGoalSet() {
    setBusy(true);
    setError(null);
    try {
      setGoalSet(await getKidGoal(previewId));
    } catch {
      setError('Could not open that right now. Try again.');
    } finally {
      setBusy(false);
    }
  }

  // Opens Deposit or Withdraw with the amount filled in. Savings is read fresh, because the
  // dialog's interest preview needs this week's balance history.
  async function openTransfer(
    mode: SavingsTransferMode,
    suggestedCents: number,
    thenOpenRewards = false,
  ) {
    setBusy(true);
    setError(null);
    try {
      const savings = await getKidSavings(previewId);
      setTransfer({ mode, suggestedCents, thenOpenRewards, savings });
    } catch {
      setError('Could not open that right now. Try again.');
    } finally {
      setBusy(false);
    }
  }

  async function finishGoal() {
    if (!nudge || nudge.state === 'none') return;
    setBusy(true);
    setError(null);
    try {
      await completeGoal(nudge.goalId, previewId);
      // The goal is finished, so the next read has no card: the sound is the celebration.
      playSound(RANDOM_SOUND);
      setReload((n) => n + 1);
      onChanged();
    } catch {
      setError('Could not finish the goal right now. Try again.');
    } finally {
      setBusy(false);
    }
  }

  function notNow() {
    hideForToday(kidKey);
    setHidden(true);
  }

  const showsNumbers =
    nudge.state === 'too_big' ||
    nudge.state === 'on_pace' ||
    nudge.state === 'save_more' ||
    nudge.state === 'no_spendable';

  let body: ReactNode = null;
  let action: ReactNode = null;

  switch (nudge.state) {
    case 'reached':
      body = <p className="goal-nudge-text">You reached {name}!</p>;
      action = (
        <Button kind="primary" size="md" onClick={onSeeGoal}>
          See your goal
        </Button>
      );
      break;
    case 'ready_to_buy':
      body = <p className="goal-nudge-text">You have enough for {name}!</p>;
      action = (
        <Button
          kind="primary"
          size="md"
          disabled={busy}
          onClick={() =>
            nudge.suggestedWithdrawCents > 0
              ? void openTransfer('withdraw', nudge.suggestedWithdrawCents, true)
              : onOpenRewards()
          }
        >
          Get it
        </Button>
      );
      break;
    case 'waiting_vault': {
      const payout = nudge.vaultMaturesOn;
      body = (
        <p className="goal-nudge-text">
          {payout !== null && payout > householdToday()
            ? `Almost there! Your Time Vault pays out on ${formatDate(payout)}, then you can get ${name}.`
            : `Almost there! Your Time Vault is ready to redeem, then you can get ${name}.`}
        </p>
      );
      break;
    }
    case 'waiting_parent':
      body = <p className="goal-nudge-text">Waiting for a parent to say yes to {name}.</p>;
      break;
    case 'bought':
      body = <p className="goal-nudge-text">You got {name}!</p>;
      action = (
        <Button kind="primary" size="md" disabled={busy} onClick={() => void finishGoal()}>
          Done
        </Button>
      );
      break;
    case 'too_big':
      body = (
        <p className="goal-nudge-text">
          {needed === null
            ? `${capitalize(name)} comes up before your next deposit day. Pick a later date to see a plan.`
            : `${capitalize(name)} needs about ${formatDollars(needed)} a week, which is more than you usually have left over.`}
        </p>
      );
      // A deposit is the useful step even when the plan is a stretch. With nothing to spend, the
      // way to get some is a chore.
      action =
        nudge.availableCents > 0 ? (
          <Button
            kind="primary"
            size="md"
            disabled={busy}
            onClick={() => void openTransfer('deposit', 0)}
          >
            Deposit
          </Button>
        ) : (
          <Button kind="primary" size="md" onClick={onOpenChores}>
            Open my chores
          </Button>
        );
      break;
    case 'on_pace':
      body = (
        <>
          <p className="goal-nudge-text">
            {needed !== null && needed > 0
              ? `You saved your ${formatDollars(needed)} for the week! You're on track for ${name}.`
              : `You're on track for ${name} without saving more this week.`}
          </p>
          {nudge.extra && (
            <p className="goal-nudge-extra">
              Want to save a little extra? Saving an extra {formatDollars(nudge.extra.cents)} now
              gets you to {name} <strong>{daysText(nudge.extra.daysSooner)} sooner</strong>
              {nudge.extra.interestCents > 0
                ? `, and it earns about ${formatDollars(nudge.extra.interestCents)} in interest by ${formatDate(nudge.targetDate)}.`
                : '.'}
            </p>
          )}
        </>
      );
      if (nudge.extra) {
        const extraCents = nudge.extra.cents;
        action = (
          <Button
            kind="primary"
            size="md"
            disabled={busy}
            onClick={() => void openTransfer('deposit', extraCents)}
          >
            Save {formatDollars(extraCents)}
          </Button>
        );
      }
      break;
    case 'save_more': {
      const weekly = needed ?? 0;
      const added = Math.min(nudge.addedThisWeekCents, weekly);
      body = (
        <>
          <p className="goal-nudge-text">
            This week: save {formatDollars(weekly)} for {name}
          </p>
          <ProgressBar
            label={`${formatDollars(added)} of ${formatDollars(weekly)} saved this week`}
            value={added}
            max={weekly}
            size="small"
          />
          {nudge.suggestedDepositCents < nudge.leftToSaveCents && (
            <p className="chore-meta">
              That is all you have to spend right now, so we filled in{' '}
              {formatDollars(nudge.suggestedDepositCents)}.
            </p>
          )}
        </>
      );
      action = (
        <Button
          kind="primary"
          size="md"
          disabled={busy}
          onClick={() => void openTransfer('deposit', nudge.suggestedDepositCents)}
        >
          Save {formatDollars(nudge.suggestedDepositCents)}
        </Button>
      );
      break;
    }
    case 'no_spendable':
      body = (
        <p className="goal-nudge-text">Earn a little this week to keep going toward {name}.</p>
      );
      action = (
        <Button kind="primary" size="md" onClick={onOpenChores}>
          Open my chores
        </Button>
      );
      break;
  }

  const showRewardMedia =
    nudge.goalKind === 'reward' &&
    nudge.rewardId !== null &&
    nudge.rewardId !== undefined &&
    hasRewardMedia(nudge.rewardIcon, nudge.rewardImageVersion);

  return (
    <>
      <Tile className="goal-nudge-tile">
        <div className="goal-nudge-header">
          <h2 className="goal-nudge-title">
            <Flag size={20} aria-hidden="true" />
            <span>This week&rsquo;s goal</span>
          </h2>
          <div className="goal-nudge-tags">
            {nudge.rewardOneTime && (
              <Tag type="purple" size="sm">
                One-time
              </Tag>
            )}
            {showsNumbers && nudge.earlyEstimate && (
              <Tag type="gray" size="sm">
                Early estimate
              </Tag>
            )}
          </div>
        </div>
        {error && <InlineNotification kind="error" lowContrast hideCloseButton title={error} />}
        {showRewardMedia ? (
          <div className="goal-nudge-body-row">
            <RewardMedia
              rewardId={nudge.rewardId!}
              icon={nudge.rewardIcon ?? null}
              imageVersion={nudge.rewardImageVersion}
              size="lg"
            />
            <div className="goal-nudge-body-copy">{body}</div>
          </div>
        ) : (
          body
        )}
        <div className="goal-nudge-actions">
          {action}
          <Button kind="ghost" size="md" onClick={notNow}>
            Dismiss
          </Button>
        </div>
      </Tile>
      {transfer && (
        <LazyViewErrorBoundary
          title="Could not open transfer dialog."
          offlineTitle="Moving money needs a connection."
          backLabel="Close"
          onBack={() => setTransfer(null)}
          overlay
          overlayLabel={
            transfer.mode === 'deposit' ? 'Deposit to Savings' : 'Withdraw from Savings'
          }
        >
          <Suspense fallback={<InlineLoading description="Loading transfer dialog" />}>
            <SavingsTransferModal
              mode={transfer.mode}
              availableCents={transfer.savings.availableCents}
              savingsCents={transfer.savings.savingsCents}
              currentWeekAvgCents={transfer.savings.currentWeekAvgCents}
              currentWeekStart={transfer.savings.currentWeekStart}
              nextPayoutAt={transfer.savings.nextPayoutAt}
              nowSec={transfer.savings.serverNow}
              suggestedCents={transfer.suggestedCents}
              preview={preview}
              onClose={() => setTransfer(null)}
              onDone={() => {
                const next = transfer.thenOpenRewards;
                setTransfer(null);
                setReload((n) => n + 1);
                onChanged();
                if (next) onOpenRewards();
              }}
            />
          </Suspense>
        </LazyViewErrorBoundary>
      )}
    </>
  );
}

function daysText(days: number): string {
  return days === 1 ? '1 day' : `${days} days`;
}
