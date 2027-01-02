// "Send money" dialog on the kid's Home. Permanent.
// Why it exists: a kid can ask a parent to move some of their money to the other kid (spec 5.9,
// ADR 0021). The dialog asks who to send to, how much and an optional comment. Nothing moves until
// a parent approves; the amount is only held, so it cannot be spent twice meanwhile. The Worker
// owns the rules (enough available money, the recipient is another active kid), so the checks here
// only save a round trip. The kid sees the other kids' names only, never their money.
// Run by: KidScreens.tsx, which mounts it when a kid taps "Send money" and removes it when it
// closes, so every opening starts empty. It reads GET /api/me/transfer-recipients and posts to
// POST /api/me/transfers. In a parent's "View as kid" preview (`preview` set) it uses the
// parent-only /api/admin/kids/:id/... twins instead, which record who acted (ADR 0022).

import { useEffect, useRef, useState } from 'react';
import {
  InlineLoading,
  InlineNotification,
  Modal,
  Select,
  SelectItem,
  TextArea,
  TextInput,
} from '@carbon/react';
import { api, ApiError, isDefiniteRefusal, type TransferRecipient } from '../../api';
import { parseDollars } from '../../lib/format';

// The longest comment, the same limit as the Worker.
const MAX_COMMENT = 500;

// What went wrong, in words for a kid. insufficient means more than the kid has available (some
// money may be held for a reward or another transfer). not_found means the recipient is gone.
function errorMessage(e: unknown): string {
  if (e instanceof ApiError && e.code === 'insufficient') {
    return 'You do not have that much available. Money held for a reward or another transfer cannot be sent.';
  }
  if (e instanceof ApiError && e.code === 'not_found') {
    return 'That person cannot be sent money right now. Pick someone else.';
  }
  if (e instanceof ApiError && e.code === 'client_id_conflict') {
    return 'That transfer may have already gone through. Close this and check your balance before trying again.';
  }
  return 'Could not send that. Try again.';
}

/**
 * The dialog. It stays open on an error so the kid can fix the amount.
 *
 * @param preview Set when a parent is previewing a kid: the money is sent for that kid.
 * @param onDone Called after a successful send, so Home reloads the balance and the list and
 *   closes the dialog.
 * @param onClose Called when the kid cancels.
 */
export function SendMoneyModal({
  preview,
  onDone,
  onClose,
}: {
  preview?: { id: number; displayName: string };
  onDone: () => void;
  onClose: () => void;
}) {
  // The kid's own routes, or the parent-only twins that take the kid id in the URL.
  const base = preview ? `/api/admin/kids/${preview.id}` : '/api/me';
  // The kids to choose from, or null until they load.
  const [recipients, setRecipients] = useState<TransferRecipient[] | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [toKidId, setToKidId] = useState('');
  const [amount, setAmount] = useState('');
  const [comment, setComment] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // Made up once per attempt, so a retry after a dropped connection sends once (ADR 0021). It is
  // forgotten after a definite answer, so the next attempt is a fresh one.
  const clientId = useRef<string | null>(null);

  // Loads the people this kid may send to. With exactly one choice it is picked already.
  useEffect(() => {
    let cancelled = false;
    api<{ recipients: TransferRecipient[] }>('GET', `${base}/transfer-recipients`).then(
      (data) => {
        if (cancelled) return;
        setRecipients(data.recipients);
        if (data.recipients.length === 1) setToKidId(String(data.recipients[0]?.id));
      },
      () => {
        if (!cancelled) setLoadFailed(true);
      },
    );
    return () => {
      cancelled = true;
    };
  }, [base]);

  const cents = parseDollars(amount);
  const valid = toKidId !== '' && cents !== null && cents >= 1;

  // Sends the request. A failure keeps the dialog open with the reason shown.
  async function submit() {
    if (!valid || cents === null || saving) return;
    setSaving(true);
    setError(null);
    clientId.current ??= crypto.randomUUID();
    try {
      await api('POST', `${base}/transfers`, {
        clientId: clientId.current,
        toKidId: Number(toKidId),
        amountCents: cents,
        comment: comment.trim() === '' ? undefined : comment.trim(),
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

  const nobody = recipients !== null && recipients.length === 0;

  return (
    <Modal
      open
      size="sm"
      modalHeading="Send money"
      primaryButtonText="Send money"
      secondaryButtonText="Cancel"
      primaryButtonDisabled={!valid || saving}
      onRequestClose={onClose}
      onRequestSubmit={() => void submit()}
    >
      <p className="send-intro">
        {preview ? `Sending for ${preview.displayName}. ` : ''}A parent may need to approve it
        before the money moves.
      </p>
      {(error || loadFailed) && (
        <InlineNotification
          className="adjust-error"
          kind="error"
          lowContrast
          hideCloseButton
          title={error ?? 'Could not load who you can send to. Close this and try again.'}
        />
      )}
      {recipients === null && !loadFailed && <InlineLoading description="Loading" />}
      {nobody && <p className="chore-empty">There is nobody else to send money to.</p>}
      {recipients !== null && !nobody && (
        <>
          <Select
            id="send-to"
            labelText="Send to"
            value={toKidId}
            onChange={(e) => {
              clientId.current = null;
              setToKidId(e.target.value);
            }}
          >
            <SelectItem value="" text="Choose a person" />
            {recipients.map((r) => (
              <SelectItem key={r.id} value={String(r.id)} text={r.displayName} />
            ))}
          </Select>
          <TextInput
            id="send-amount"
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
          <TextArea
            id="send-comment"
            labelText="Comment (optional)"
            maxLength={MAX_COMMENT}
            rows={2}
            value={comment}
            onChange={(e) => {
              clientId.current = null;
              setComment(e.target.value);
            }}
          />
        </>
      )}
    </Modal>
  );
}
