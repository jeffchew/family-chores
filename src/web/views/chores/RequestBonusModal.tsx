// "Request bonus" dialog on the kid's Chores view. Permanent.
// Why it exists: kids can ask a parent for an ad-hoc bonus amount (for example cashing in real
// coins they found). The dialog asks for an amount and a required explanation of what the bonus is
// for. Nothing is added until a parent approves it on Home. The Worker owns the rules, so the
// checks here only save a round trip.
// Run by: KidScreens.tsx, which mounts it when a kid taps "Request bonus" and removes it when it
// closes, so every opening starts empty. It posts to POST /api/me/bonus-requests, or to the
// parent-only /api/admin/kids/:id/bonus-requests twin in a parent's "View as kid" preview
// (ADR 0022).

import { useRef, useState } from 'react';
import {
  Button,
  Checkbox,
  InlineNotification,
  Modal,
  SelectableTag,
  TextArea,
  TextInput,
} from '@carbon/react';
import { api, ApiError, isDefiniteRefusal } from '../../api';
import { BONUS_CATEGORY_LIST, type BonusRequestCategory } from '../../lib/categories';
import { formatDollars, parseDollars, suggestCentsFromDollarsTypo } from '../../lib/format';

// The longest comment and largest single bonus, matching the Worker limits.
const MAX_COMMENT = 500;
const MAX_VALUE_CENTS = 100_000;
// Threshold ($10.00) where kids must double-check the decimal point before submitting (#29).
const LARGE_BONUS_CONFIRM_CENTS = 1000;

const COIN_CHIPS: readonly { label: string; cents: number }[] = [
  { label: '+1¢', cents: 1 },
  { label: '+5¢', cents: 5 },
  { label: '+10¢', cents: 10 },
  { label: '+25¢', cents: 25 },
  { label: '+$1', cents: 100 },
];

const QUICK_AMOUNT_CHIPS: readonly { label: string; cents: number }[] = [
  { label: '25¢', cents: 25 },
  { label: '50¢', cents: 50 },
  { label: '$1.00', cents: 100 },
  { label: '$2.00', cents: 200 },
];

function errorMessage(e: unknown): string {
  if (e instanceof ApiError && e.code === 'client_id_conflict') {
    return 'That request may have already gone through. Close this and check your activity before trying again.';
  }
  return 'Could not send that. Try again.';
}

/**
 * The dialog for requesting an ad-hoc bonus. Stays open on an error so the kid can fix the input.
 *
 * @param preview Set when a parent is previewing a kid: the request is made for that kid.
 * @param onDone Called after a successful request, so the screen shows confirmation and closes
 *   the dialog.
 * @param onClose Called when the kid cancels.
 */
export function RequestBonusModal({
  preview,
  onDone,
  onClose,
}: {
  preview?: { id: number; displayName: string };
  onDone: () => void;
  onClose: () => void;
}) {
  const path = preview ? `/api/admin/kids/${preview.id}/bonus-requests` : '/api/me/bonus-requests';
  const [category, setCategory] = useState<BonusRequestCategory | null>(null);
  const [amount, setAmount] = useState('');
  const [comment, setComment] = useState('');
  const [confirmedLarge, setConfirmedLarge] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // Made up once per attempt, so a retry after a dropped connection sends once. Forgotten after a
  // definite answer, so the next attempt is a fresh one.
  const clientId = useRef<string | null>(null);

  const cents = parseDollars(amount);
  const amountValid = cents !== null && cents >= 1 && cents <= MAX_VALUE_CENTS;
  const needsLargeConfirm = amountValid && cents >= LARGE_BONUS_CONFIRM_CENTS;
  const suggestedCents = needsLargeConfirm ? suggestCentsFromDollarsTypo(cents) : null;
  const valid =
    category !== null &&
    amountValid &&
    (!needsLargeConfirm || confirmedLarge) &&
    comment.trim().length > 0;
  const activeMeta = BONUS_CATEGORY_LIST.find((c) => c.key === category);

  function updateAmountCents(nextCents: number) {
    clientId.current = null;
    setConfirmedLarge(false);
    setAmount(nextCents <= 0 ? '' : (Math.min(nextCents, MAX_VALUE_CENTS) / 100).toFixed(2));
  }

  // Sends the request. A failure keeps the dialog open with the reason shown.
  async function submit() {
    if (!valid || cents === null || category === null || saving) return;
    setSaving(true);
    setError(null);
    clientId.current ??= crypto.randomUUID();
    try {
      await api('POST', path, {
        clientId: clientId.current,
        amountCents: cents,
        category,
        comment: comment.trim(),
      });
      onDone();
    } catch (e) {
      // A 4xx refusal from the Worker is final, so the next try is new. A lost connection or 5xx
      // is not (the write may have committed), so the same clientId is kept and a retry cannot
      // send twice.
      if (isDefiniteRefusal(e)) clientId.current = null;
      setError(errorMessage(e));
      setSaving(false);
    }
  }

  const amountHelperText = amountValid
    ? `That's ${cents.toLocaleString()} ${cents === 1 ? 'pt' : 'pts'} (${formatDollars(cents)})`
    : 'Enter dollars and cents, like 0.65 for 65¢ or 1.50 for $1.50.';

  return (
    <Modal
      open={true}
      size="sm"
      modalHeading="Request bonus"
      primaryButtonText="Request bonus"
      secondaryButtonText="Cancel"
      primaryButtonDisabled={!valid || saving}
      onRequestClose={onClose}
      onRequestSubmit={() => void submit()}
    >
      <div className="invest-modal-body">
        <p>
          {preview ? `Requesting for ${preview.displayName}. ` : ''}A parent needs to approve it
          before the money is added.
        </p>
        {error && <InlineNotification kind="error" lowContrast hideCloseButton title={error} />}
        <fieldset className="chip-group">
          <legend className="cds--label">Category</legend>
          <div className="chip-row">
            {BONUS_CATEGORY_LIST.map((choice) => (
              <SelectableTag
                key={choice.key}
                text={choice.label}
                selected={category === choice.key}
                onChange={() => {
                  clientId.current = null;
                  setConfirmedLarge(false);
                  setCategory(choice.key);
                }}
              />
            ))}
          </div>
        </fieldset>
        {category === 'coins_cash' ? (
          <fieldset className="chip-group">
            <legend className="cds--label">Tap coins to add</legend>
            <div className="chip-row">
              {COIN_CHIPS.map((coin) => (
                <Button
                  key={coin.label}
                  type="button"
                  kind="tertiary"
                  size="sm"
                  disabled={saving || (cents ?? 0) >= MAX_VALUE_CENTS}
                  onClick={() => updateAmountCents((cents ?? 0) + coin.cents)}
                >
                  {coin.label}
                </Button>
              ))}
              {(cents ?? 0) > 0 && (
                <Button
                  type="button"
                  kind="ghost"
                  size="sm"
                  disabled={saving}
                  onClick={() => updateAmountCents(0)}
                >
                  Clear
                </Button>
              )}
            </div>
          </fieldset>
        ) : (
          <fieldset className="chip-group">
            <legend className="cds--label">Quick amounts</legend>
            <div className="chip-row">
              {QUICK_AMOUNT_CHIPS.map((preset) => (
                <Button
                  key={preset.label}
                  type="button"
                  kind={cents === preset.cents ? 'primary' : 'tertiary'}
                  size="sm"
                  disabled={saving}
                  onClick={() => updateAmountCents(preset.cents)}
                >
                  {preset.label}
                </Button>
              ))}
            </div>
          </fieldset>
        )}
        <TextInput
          id="bonus-amount"
          labelText="Amount ($)"
          inputMode="decimal"
          placeholder="0.00"
          value={amount}
          helperText={amountHelperText}
          invalid={amount.trim() !== '' && !amountValid}
          invalidText="Enter an amount from $0.01 to $1,000.00."
          onChange={(e) => {
            clientId.current = null;
            setConfirmedLarge(false);
            setAmount(e.target.value);
          }}
        />
        {needsLargeConfirm && (
          <div className="bonus-large-guard" role="status">
            <InlineNotification
              kind="warning"
              lowContrast
              hideCloseButton
              title={`Double-check: ${formatDollars(cents)} (${cents.toLocaleString()} pts)`}
              subtitle={
                suggestedCents !== null
                  ? `Did you mean ${formatDollars(suggestedCents)} (${suggestedCents}¢) instead?`
                  : 'That is a large bonus request. Check that the decimal point is in the right place.'
              }
            />
            {suggestedCents !== null && (
              <Button
                type="button"
                kind="tertiary"
                size="sm"
                disabled={saving}
                onClick={() => updateAmountCents(suggestedCents)}
              >
                Use {formatDollars(suggestedCents)} ({suggestedCents}¢) instead
              </Button>
            )}
            <Checkbox
              id="bonus-confirm-large"
              labelText={`Yes, I really mean ${formatDollars(cents)} (${cents.toLocaleString()} pts)`}
              checked={confirmedLarge}
              disabled={saving}
              onChange={(_, { checked }) => setConfirmedLarge(checked)}
            />
          </div>
        )}
        <TextArea
          id="bonus-comment"
          labelText="What is this bonus for?"
          placeholder={activeMeta?.placeholder ?? 'For example: found coins to cash in'}
          maxCount={MAX_COMMENT}
          enableCounter
          rows={3}
          value={comment}
          onChange={(e) => {
            clientId.current = null;
            setComment(e.target.value);
          }}
        />
      </div>
    </Modal>
  );
}
