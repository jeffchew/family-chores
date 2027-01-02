// The three dialogs on the parent's Home (ADR 0017, #27): reject with an optional note, adjust the
// amount and approve, and confirm a batch approval. Why it exists: the note and the amount being
// typed live inside each dialog, and a dialog is mounted only while it is open, so a keystroke
// re-renders the dialog and not every card behind it, and a dialog always opens empty.
// Run by: ParentHome.tsx, which owns the decision itself (the dialogs only collect the input).

import { useState } from 'react';
import { Button, InlineNotification, Modal, TextInput } from '@carbon/react';
import { formatDollars, parseDollars, suggestCentsFromDollarsTypo } from '../../lib/format';
import { MAX_ADJUST_APPROVE_CENTS, summarizeBatchItems, type Waiting } from './parentHomeWaiting';

/** Asks for an optional note, then rejects the waiting item. */
export function RejectModal({
  item,
  onClose,
  onReject,
}: {
  item: Waiting;
  onClose: () => void;
  /** Called with the note as typed; the screen trims it and leaves it out when blank. */
  onReject: (note: string) => void;
}) {
  const [note, setNote] = useState('');
  return (
    <Modal
      open
      size="xs"
      modalHeading={
        item.kind === 'reward'
          ? 'Reject this reward?'
          : item.kind === 'transfer'
            ? 'Reject this transfer?'
            : item.kind === 'bonus'
              ? 'Reject this bonus request?'
              : 'Reject this chore?'
      }
      primaryButtonText="Reject"
      secondaryButtonText="Cancel"
      onRequestClose={onClose}
      onRequestSubmit={() => onReject(note)}
    >
      <p>
        {item.kind === 'reward'
          ? `${item.kidName} is not charged for ${item.title} and keeps the money.`
          : item.kind === 'transfer'
            ? `${item.kidName} keeps the money and nothing is sent. The other kid is not told.`
            : item.kind === 'bonus'
              ? `${item.kidName} is not paid for this bonus request.`
              : `${item.kidName} is not paid for ${item.title} and can try again.`}
      </p>
      <TextInput
        id="reject-note"
        labelText="Note for the kid (optional)"
        maxLength={500}
        value={note}
        onChange={(e) => setNote(e.target.value)}
      />
    </Modal>
  );
}

/** Lets the parent pay a chore or bonus a different amount than asked, then approves it. */
export function AdjustApproveModal({
  item,
  onClose,
  onApprove,
}: {
  item: Waiting;
  onClose: () => void;
  /** Called with the approved amount in whole cents and the note as typed. */
  onApprove: (amountCents: number, note: string) => void;
}) {
  // Starts at what the kid asked for, or the chore's standard pay.
  const [amount, setAmount] = useState((item.amountCents / 100).toFixed(2));
  const [note, setNote] = useState('');
  const minCents = item.kind === 'bonus' ? 1 : 0;
  const parsedCents = parseDollars(amount);
  const amountValid =
    parsedCents !== null && parsedCents >= minCents && parsedCents <= MAX_ADJUST_APPROVE_CENTS;
  const suggestedCents =
    item.kind === 'bonus' ? suggestCentsFromDollarsTypo(item.amountCents) : null;
  return (
    <Modal
      open
      size="xs"
      modalHeading={item.kind === 'bonus' ? 'Adjust & approve bonus' : 'Adjust & approve chore'}
      primaryButtonText={
        amountValid && parsedCents !== null ? `Approve ${formatDollars(parsedCents)}` : 'Approve'
      }
      primaryButtonDisabled={!amountValid}
      secondaryButtonText="Cancel"
      onRequestClose={onClose}
      onRequestSubmit={() => {
        if (amountValid && parsedCents !== null) onApprove(parsedCents, note);
      }}
    >
      <div className="invest-modal-body">
        <p>
          {item.kind === 'bonus'
            ? `${item.kidName} requested ${formatDollars(item.amountCents)}.`
            : `Standard pay for ${item.title}: ${formatDollars(item.amountCents)}.`}
        </p>
        {item.card.kidComment && (
          <p className="chore-meta">
            {item.kidName} wrote: &ldquo;{item.card.kidComment}&rdquo;
          </p>
        )}
        {suggestedCents !== null && (
          <Button
            type="button"
            kind="tertiary"
            size="sm"
            onClick={() => setAmount((suggestedCents / 100).toFixed(2))}
          >
            Fix decimal to {formatDollars(suggestedCents)} ({suggestedCents}¢)
          </Button>
        )}
        <TextInput
          id="adjust-approve-amount"
          labelText="Approved amount ($)"
          inputMode="decimal"
          placeholder="0.00"
          value={amount}
          helperText={
            amountValid && parsedCents !== null
              ? `Will pay ${parsedCents.toLocaleString()} ${parsedCents === 1 ? 'pt' : 'pts'} (${formatDollars(parsedCents)})`
              : undefined
          }
          invalid={amount.trim() !== '' && !amountValid}
          invalidText={
            minCents === 0
              ? 'Enter an amount from $0.00 to $1,000.00.'
              : 'Enter an amount from $0.01 to $1,000.00.'
          }
          onChange={(e) => setAmount(e.target.value)}
        />
        <TextInput
          id="adjust-approve-note"
          labelText="Note for the kid (optional)"
          maxLength={500}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </div>
    </Modal>
  );
}

/** Confirms approving several waiting items at once, with a one-line summary of what they are. */
export function BatchApproveModal({
  items,
  busy,
  onClose,
  onApprove,
}: {
  items: Waiting[];
  /** True while the batch is being sent: the buttons wait and the dialog cannot be closed. */
  busy: boolean;
  onClose: () => void;
  onApprove: () => void;
}) {
  const noun = items.length === 1 ? 'item' : 'items';
  return (
    <Modal
      open
      size="sm"
      modalHeading={`Approve ${items.length} ${noun}?`}
      primaryButtonText={busy ? 'Approving...' : `Approve ${items.length} ${noun}`}
      primaryButtonDisabled={busy || items.length === 0}
      secondaryButtonText="Cancel"
      onRequestClose={() => {
        if (!busy) onClose();
      }}
      onRequestSubmit={onApprove}
    >
      <div className="invest-modal-body">
        <p>{summarizeBatchItems(items)}</p>
        {items.some((w) => w.flagged) && (
          <InlineNotification
            kind="warning"
            lowContrast
            hideCloseButton
            title="Includes duplicate-flagged chore(s)"
            subtitle="Double-check that you meant to approve repeated submissions for the same day."
          />
        )}
        <p className="chore-meta">
          Each kid will receive one summary notification instead of separate alerts.
        </p>
      </div>
    </Modal>
  );
}
