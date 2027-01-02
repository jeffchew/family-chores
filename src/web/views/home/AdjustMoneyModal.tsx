// "Add money" and "Deduct money" dialog on the parent's Home. Permanent.
// Why it exists: a parent can add or take money at any time, outside any chore or purchase
// (spec 5.6, ADR 0020): a bonus, a fine, a fix. The dialog asks for an amount, a mandatory reason
// and an optional note, so every change says why. The Worker owns the rules (a deduct cannot take
// more than the kid has available), so the checks here only save a round trip.
// Run by: ParentHome.tsx, which mounts it when a parent taps Add or Deduct and removes it
// when it closes, so every opening starts empty. It posts to POST /api/admin/kids/:id/adjustments.

import { useRef, useState } from 'react';
import { InlineNotification, Modal, SelectableTag, TextArea, TextInput } from '@carbon/react';
import { api, ApiError, isDefiniteRefusal } from '../../api';
import {
  ADJUSTMENT_ADD_CATEGORY_LIST,
  ADJUSTMENT_DEDUCT_CATEGORY_LIST,
  type AdjustmentCategory,
} from '../../lib/categories';
import { parseDollars } from '../../lib/format';

// The longest reason and note, the same limits as the Worker.
const MAX_REASON = 100;
const MAX_NOTE = 500;

// What went wrong, in words for a parent. insufficient means the deduct is more than the kid has
// available (some money may be held for a reward request, ADR 0019).
function errorMessage(e: unknown, kidName: string): string {
  if (e instanceof ApiError && e.code === 'insufficient') {
    return `${kidName} does not have that much available. Money held for a reward request cannot be taken.`;
  }
  if (e instanceof ApiError && e.code === 'client_id_conflict') {
    return 'That change may have already gone through. Close this and check the balance before trying again.';
  }
  return 'Could not save that. Try again.';
}

/**
 * The dialog for one direction of change. `direction` decides the heading, the button text and
 * the sign the Worker applies. It stays open on an error so the parent can fix the amount.
 *
 * @param onDone Called after a successful save, so Home reloads the balance and closes the dialog.
 * @param onClose Called when the parent cancels.
 */
export function AdjustMoneyModal({
  kidId,
  kidName,
  direction,
  onDone,
  onClose,
}: {
  kidId: number;
  kidName: string;
  direction: 'add' | 'deduct';
  onDone: () => void;
  onClose: () => void;
}) {
  const [category, setCategory] = useState<AdjustmentCategory | null>(null);
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // Made up once per attempt, so a retry after a dropped connection applies once (ADR 0020). It is
  // forgotten after a definite answer, so the next attempt is a fresh one.
  const clientId = useRef<string | null>(null);

  const cents = parseDollars(amount);
  const adding = direction === 'add';
  const categoryOptions = adding ? ADJUSTMENT_ADD_CATEGORY_LIST : ADJUSTMENT_DEDUCT_CATEGORY_LIST;
  const valid = category !== null && cents !== null && cents >= 1 && reason.trim().length > 0;

  // Sends the change. A failure keeps the dialog open with the reason shown.
  async function submit() {
    if (!valid || cents === null || category === null || saving) return;
    setSaving(true);
    setError(null);
    clientId.current ??= crypto.randomUUID();
    try {
      await api('POST', `/api/admin/kids/${kidId}/adjustments`, {
        clientId: clientId.current,
        direction,
        amountCents: cents,
        category,
        reason: reason.trim(),
        note: note.trim() === '' ? undefined : note.trim(),
      });
      onDone();
    } catch (e) {
      // A 4xx refusal from the Worker is final, so the next try is new. A lost connection or 5xx
      // is not (the write may have committed), so the same clientId is kept and a retry cannot
      // apply twice.
      if (isDefiniteRefusal(e)) clientId.current = null;
      setError(errorMessage(e, kidName));
      setSaving(false);
    }
  }

  return (
    <Modal
      open
      size="sm"
      modalHeading={adding ? `Add money for ${kidName}` : `Deduct money from ${kidName}`}
      primaryButtonText={adding ? 'Add money' : 'Deduct money'}
      secondaryButtonText="Cancel"
      primaryButtonDisabled={!valid || saving}
      onRequestClose={onClose}
      onRequestSubmit={() => void submit()}
    >
      {error && (
        <InlineNotification
          className="adjust-error"
          kind="error"
          lowContrast
          hideCloseButton
          title={error}
        />
      )}
      <fieldset className="chip-group modal-chip-group">
        <legend className="cds--label">Category</legend>
        <div className="chip-row">
          {categoryOptions.map((choice) => (
            <SelectableTag
              key={choice.key}
              text={choice.label}
              selected={category === choice.key}
              onChange={() => {
                clientId.current = null;
                setCategory(choice.key);
              }}
            />
          ))}
        </div>
      </fieldset>
      <TextInput
        id="adjust-amount"
        labelText="Amount ($)"
        inputMode="decimal"
        placeholder="0.00"
        value={amount}
        invalid={amount.trim() !== '' && (cents === null || cents < 1)}
        invalidText="Enter an amount like 5 or 5.50."
        onChange={(e) => {
          clientId.current = null;
          setAmount(e.target.value);
        }}
      />
      <TextInput
        id="adjust-reason"
        labelText="Reason"
        helperText="The kid sees this on Home."
        maxLength={MAX_REASON}
        value={reason}
        onChange={(e) => {
          clientId.current = null;
          setReason(e.target.value);
        }}
      />
      <TextArea
        id="adjust-note"
        labelText="Note (optional)"
        maxLength={MAX_NOTE}
        rows={2}
        value={note}
        onChange={(e) => {
          clientId.current = null;
          setNote(e.target.value);
        }}
      />
    </Modal>
  );
}
