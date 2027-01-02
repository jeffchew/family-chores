// Modal for depositing into or withdrawing from a kid's Savings account (ADR 0035). Permanent.
//
// Why one shared modal: both Deposit (Spendable -> Savings) and Withdraw (Savings -> Spendable)
// offer the same kid-friendly quick-select chips ($1, $5, $10, $20, All) plus a Custom dollar
// input, idempotent clientId retries, and live balance & Monday interest previews based on the
// kid's time-weighted Mon–Sun average Savings balance.
// Run by: Investments.tsx (Savings pane) and KidHomeGoalCard.tsx (the weekly goal card, which
// fills in an amount through `suggestedCents`).

import { useMemo, useRef, useState } from 'react';
import { Button, InlineNotification, Modal, TextInput } from '@carbon/react';
import {
  ApiError,
  depositToSavings,
  isDefiniteRefusal,
  withdrawFromSavings,
  type SavingsTransferResponse,
} from '../../api';
import { formatDollars, parseDollars } from '../../lib/format';
import {
  previewAdjustedWeeklyInterestCents,
  previewWeeklySavingsInterestCents,
  SAVINGS_INTEREST_CAP_CENTS,
  SAVINGS_MAX_TRANSFER_CENTS,
  SAVINGS_TRANSFER_PRESETS_CENTS,
} from '../../lib/savings';
import type { PreviewKid } from '../../hooks/useActiveKids';

export type SavingsTransferMode = 'deposit' | 'withdraw';

type ChoiceKind = 'preset' | 'all' | 'custom';

interface SavingsTransferModalProps {
  mode: SavingsTransferMode;
  /** Kid's currently spendable (unreserved) balance in cents. */
  availableCents: number;
  /** Kid's current Savings balance in cents. */
  savingsCents: number;
  /** Projected Mon–Sun average qualifying balance if current balance holds through Sunday. */
  currentWeekAvgCents: number;
  /** UTC epoch second of this week's Monday 00:00:00 America/New_York. */
  currentWeekStart: number;
  /** UTC epoch second of next Monday 00:00:00 America/New_York. */
  nextPayoutAt: number;
  /** Current server-aligned UTC epoch second. */
  nowSec: number;
  /**
   * An amount to start with (the weekly goal card, ADR 0041). A preset chip when it matches one,
   * otherwise the Custom field. Capped at what the kid can move. The kid can change it.
   */
  suggestedCents?: number;
  /** Set when a parent is previewing this kid (ADR 0022). */
  preview?: PreviewKid;
  onClose: () => void;
  onDone: (result: SavingsTransferResponse) => void;
}

function transferErrorMessage(e: unknown, mode: SavingsTransferMode): string {
  if (e instanceof ApiError) {
    if (e.code === 'insufficient') {
      return mode === 'deposit'
        ? 'You do not have enough available money in your Spendable balance.'
        : 'You do not have that much in your Savings account.';
    }
    if (e.code === 'client_id_conflict') {
      return 'That move may have already gone through. Close this and check your balance.';
    }
  }
  return mode === 'deposit'
    ? 'Could not move money into Savings right now. Try again.'
    : 'Could not move money out of Savings right now. Try again.';
}

/**
 * Deposit / Withdraw dialog with pre-canned chips ($1, $5, $10, $20, All) + Custom dollar input,
 * live before/after balance preview, and live projected Monday interest change.
 */
export function SavingsTransferModal({
  mode,
  availableCents,
  savingsCents,
  currentWeekAvgCents,
  currentWeekStart,
  nextPayoutAt,
  nowSec,
  suggestedCents,
  preview,
  onClose,
  onDone,
}: SavingsTransferModalProps) {
  const isDeposit = mode === 'deposit';
  const maxSourceCents = isDeposit ? availableCents : savingsCents;
  const maxAllowedCents = Math.min(maxSourceCents, SAVINGS_MAX_TRANSFER_CENTS);

  const suggested = Math.min(Math.max(0, Math.trunc(suggestedCents ?? 0)), maxAllowedCents);

  const initialSelection = useMemo<{ kind: ChoiceKind; presetCents: number }>(() => {
    if (suggested > 0) {
      return (SAVINGS_TRANSFER_PRESETS_CENTS as readonly number[]).includes(suggested)
        ? { kind: 'preset', presetCents: suggested }
        : { kind: 'custom', presetCents: 0 };
    }
    const firstAffordable = SAVINGS_TRANSFER_PRESETS_CENTS.find((c) => c <= maxAllowedCents);
    if (firstAffordable !== undefined) {
      return { kind: 'preset', presetCents: firstAffordable };
    }
    if (maxAllowedCents > 0) {
      return { kind: 'all', presetCents: maxAllowedCents };
    }
    return { kind: 'custom', presetCents: 0 };
  }, [maxAllowedCents, suggested]);

  const [choiceKind, setChoiceKind] = useState<ChoiceKind>(initialSelection.kind);
  const [presetCents, setPresetCents] = useState<number>(initialSelection.presetCents);
  const [customInput, setCustomInput] = useState(() =>
    initialSelection.kind === 'custom' && suggested > 0 ? (suggested / 100).toFixed(2) : '',
  );
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // One idempotency key per distinct choice so double-taps or network retries never apply twice.
  const clientIdRef = useRef<string>(crypto.randomUUID());

  const customCents = parseDollars(customInput);
  const amountCents =
    choiceKind === 'preset'
      ? presetCents
      : choiceKind === 'all'
        ? maxAllowedCents
        : (customCents ?? 0);

  const customError =
    choiceKind === 'custom' && customInput.trim() !== ''
      ? customCents === null || customCents <= 0
        ? 'Enter an amount like 2.50'
        : customCents > maxSourceCents
          ? `Max available is ${formatDollars(maxSourceCents)}`
          : customCents > SAVINGS_MAX_TRANSFER_CENTS
            ? `Max per move is ${formatDollars(SAVINGS_MAX_TRANSFER_CENTS)}`
            : null
      : null;

  const canSubmit =
    !submitting &&
    amountCents > 0 &&
    amountCents <= maxAllowedCents &&
    (choiceKind !== 'custom' || customError === null);

  const nextSpendableCents = isDeposit
    ? availableCents - amountCents
    : availableCents + amountCents;
  const nextSavingsCents = isDeposit ? savingsCents + amountCents : savingsCents - amountCents;

  // Live Monday interest preview pro-rated across the remaining seconds of this Mon–Sun week.
  const beforeProjectedInterest = previewWeeklySavingsInterestCents(currentWeekAvgCents);
  const afterProjectedInterest = previewAdjustedWeeklyInterestCents({
    savingsCents,
    nextSavingsCents: Math.max(0, nextSavingsCents),
    currentWeekAvgCents,
    currentWeekStart,
    nextPayoutAt,
    nowSec,
  });
  const interestRises =
    isDeposit && amountCents > 0 && afterProjectedInterest > beforeProjectedInterest;
  const interestDrops =
    !isDeposit && amountCents > 0 && afterProjectedInterest < beforeProjectedInterest;

  const handleSelectChoice = (kind: ChoiceKind, cents?: number) => {
    setChoiceKind(kind);
    if (cents !== undefined) setPresetCents(cents);
    setError(null);
    clientIdRef.current = crypto.randomUUID();
  };

  const handleSubmit = () => {
    if (!canSubmit) return;
    setSubmitting(true);
    setError(null);
    const fn = isDeposit ? depositToSavings : withdrawFromSavings;
    fn({ amountCents, clientId: clientIdRef.current }, preview?.id)
      .then((res) => onDone(res))
      .catch((e: unknown) => {
        if (isDefiniteRefusal(e)) {
          clientIdRef.current = crypto.randomUUID();
        }
        setError(transferErrorMessage(e, mode));
      })
      .finally(() => setSubmitting(false));
  };

  const heading = isDeposit
    ? preview
      ? `Deposit to ${preview.displayName}'s Savings`
      : 'Deposit to Savings'
    : preview
      ? `Withdraw from ${preview.displayName}'s Savings`
      : 'Withdraw from Savings';

  return (
    <Modal
      open
      size="sm"
      modalHeading={heading}
      primaryButtonText={
        submitting
          ? isDeposit
            ? 'Depositing...'
            : 'Withdrawing...'
          : amountCents > 0
            ? `${isDeposit ? 'Deposit' : 'Withdraw'} ${formatDollars(amountCents)}`
            : isDeposit
              ? 'Deposit'
              : 'Withdraw'
      }
      primaryButtonDisabled={!canSubmit}
      secondaryButtonText="Cancel"
      onRequestClose={() => {
        if (!submitting) onClose();
      }}
      onRequestSubmit={handleSubmit}
    >
      <div className="invest-modal-body">
        {error && <InlineNotification kind="error" lowContrast hideCloseButton title={error} />}

        <p className="chore-meta">
          {isDeposit ? (
            <>
              Available Spendable balance: <strong>{formatDollars(availableCents)}</strong>
              {availableCents === 0 && ' — complete a chore to earn money to save.'}
            </>
          ) : (
            <>
              Current Savings balance: <strong>{formatDollars(savingsCents)}</strong>
              {savingsCents === 0 && ' — nothing in Savings to withdraw yet.'}
            </>
          )}
        </p>

        <fieldset className="invest-preset-group">
          <legend className="cds--label">
            {isDeposit ? 'Amount to deposit' : 'Amount to withdraw'}
          </legend>
          <div className="savings-preset-grid">
            {SAVINGS_TRANSFER_PRESETS_CENTS.map((cents) => {
              const selected = choiceKind === 'preset' && presetCents === cents;
              const disabled = cents > maxAllowedCents || submitting;
              return (
                <Button
                  key={cents}
                  type="button"
                  kind={selected ? 'primary' : 'tertiary'}
                  size="md"
                  disabled={disabled}
                  onClick={() => handleSelectChoice('preset', cents)}
                >
                  {formatDollars(cents)}
                </Button>
              );
            })}
            <Button
              type="button"
              kind={choiceKind === 'all' ? 'primary' : 'tertiary'}
              size="md"
              disabled={maxAllowedCents <= 0 || submitting}
              onClick={() => handleSelectChoice('all', maxAllowedCents)}
            >
              All
            </Button>
            <Button
              type="button"
              kind={choiceKind === 'custom' ? 'primary' : 'tertiary'}
              size="md"
              disabled={maxAllowedCents <= 0 || submitting}
              onClick={() => handleSelectChoice('custom')}
            >
              Custom
            </Button>
          </div>
        </fieldset>

        {choiceKind === 'custom' && (
          <TextInput
            id="savings-custom-amount"
            labelText="Custom amount ($)"
            placeholder="0.00"
            inputMode="decimal"
            value={customInput}
            disabled={submitting}
            invalid={customError !== null}
            invalidText={customError ?? undefined}
            onChange={(e) => {
              setCustomInput(e.target.value);
              setError(null);
              clientIdRef.current = crypto.randomUUID();
            }}
          />
        )}

        {amountCents > 0 && amountCents <= maxAllowedCents && (
          <div className="invest-preview-box" aria-live="polite">
            <div className="invest-preview-row">
              <span>{isDeposit ? 'Moving to Savings' : 'Moving to Spendable'}</span>
              <strong>{formatDollars(amountCents)}</strong>
            </div>
            <div className="invest-preview-row">
              <span>New Savings balance</span>
              <strong>{formatDollars(Math.max(0, nextSavingsCents))}</strong>
            </div>
            <div className="invest-preview-row">
              <span>New Spendable available</span>
              <strong>{formatDollars(Math.max(0, nextSpendableCents))}</strong>
            </div>
            {interestRises && (
              <div className="invest-preview-row invest-preview-row--bonus">
                <span>Projected Monday payout</span>
                <strong>
                  +{formatDollars(beforeProjectedInterest)} → +
                  {formatDollars(afterProjectedInterest)}
                </strong>
              </div>
            )}
          </div>
        )}

        {interestDrops && (
          <InlineNotification
            kind="warning"
            lowContrast
            hideCloseButton
            title="This withdrawal lowers this week's interest"
            subtitle={`Your projected Monday payout will change from ${formatDollars(beforeProjectedInterest)} to ${formatDollars(afterProjectedInterest)} (1% of your Mon–Sun average Savings balance).`}
          />
        )}

        {isDeposit && nextSavingsCents > SAVINGS_INTEREST_CAP_CENTS && (
          <InlineNotification
            kind="info"
            lowContrast
            hideCloseButton
            title="Above the $500.00 interest cap"
            subtitle="You can save as much as you want, and weekly 1% interest is calculated on up to $500.00 ($5.00/week max)."
          />
        )}

        <p className="chore-meta">
          {isDeposit
            ? 'Moves right away with no parent approval. Starts earning 1% per week right away based on your Mon–Sun average balance.'
            : 'Moves right away with no penalty and no parent approval.'}
        </p>
      </div>
    </Modal>
  );
}
