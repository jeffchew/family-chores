// "Gift a Time Vault" dialog on the parent's Home (ADR 0045). Permanent.
//
// Why it exists: a parent can give a kid a ready-made Time Vault (CD) as a reward. The money is
// new to the kid, so nothing is taken from Spendable or Savings. The vault is locked until it
// matures and the kid then redeems it like any other vault. The parent picks an amount (preset or
// custom), a term and an optional message, and sees the exact payout before sending.
// Run by: ParentHome.tsx, which mounts it when a parent taps Gift and removes it when it
// closes, so every opening starts fresh. It posts to POST /api/admin/kids/:id/investments/gift.

import { useRef, useState } from 'react';
import {
  Button,
  InlineNotification,
  Modal,
  Select,
  SelectItem,
  Tag,
  TextArea,
  TextInput,
} from '@carbon/react';
import {
  ApiError,
  giftInvestment,
  isDefiniteRefusal,
  type GiftInvestmentResponse,
} from '../../api';
import { formatDollars, parseDollars } from '../../lib/format';
import {
  formatMaturityDateTime,
  INVESTMENT_AMOUNT_PRESETS_CENTS,
  INVESTMENT_TERM_PRESETS,
  MAX_ACTIVE_INVESTMENTS,
  MAX_GIFT_NOTE_LENGTH,
  MAX_GIFT_PRINCIPAL_CENTS,
  MIN_GIFT_PRINCIPAL_CENTS,
  previewInvestmentBonusCents,
} from '../../lib/investments';

// What went wrong, in words for a parent.
function giftErrorText(e: unknown, kidName: string): string {
  if (e instanceof ApiError) {
    if (e.code === 'max_active_reached') {
      return `${kidName} already has ${MAX_ACTIVE_INVESTMENTS} active Time Vaults. Try again after one is redeemed.`;
    }
    if (e.code === 'client_id_conflict') {
      return 'That gift may have already gone through. Close this and check Investments before trying again.';
    }
    if (e.code === 'invalid_input') {
      return 'Check the amount and message, then try again.';
    }
  }
  return 'Could not send that gift. Try again.';
}

/**
 * The gift dialog. It stays open on an error so the parent can fix the amount or message.
 *
 * @param onDone Called after a successful gift, so Home can confirm and close the dialog.
 * @param onClose Called when the parent cancels.
 */
export function GiftTimeVaultModal({
  kidId,
  kidName,
  onDone,
  onClose,
}: {
  kidId: number;
  kidName: string;
  onDone: (result: GiftInvestmentResponse) => void;
  onClose: () => void;
}) {
  const defaultPresetCents = INVESTMENT_AMOUNT_PRESETS_CENTS[1];
  const [amountText, setAmountText] = useState(String(defaultPresetCents / 100));
  const [durationDays, setDurationDays] = useState<number>(
    INVESTMENT_TERM_PRESETS[1]?.durationDays ?? 30,
  );
  const [note, setNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Snapshot mount time once so the preview date is stable while picking options.
  const [openedAtSec] = useState(() => Math.floor(Date.now() / 1000));
  // One idempotency key per attempt so a retry after a dropped connection cannot gift twice. It is
  // replaced after a definite refusal and whenever the parent changes any field.
  const clientIdRef = useRef<string>(crypto.randomUUID());

  const principalCents = parseDollars(amountText);
  const amountValid =
    principalCents !== null &&
    principalCents >= MIN_GIFT_PRINCIPAL_CENTS &&
    principalCents <= MAX_GIFT_PRINCIPAL_CENTS;
  const term =
    INVESTMENT_TERM_PRESETS.find((t) => t.durationDays === durationDays) ??
    INVESTMENT_TERM_PRESETS[0]!;
  const previewPrincipal = amountValid ? principalCents : 0;
  const bonusCents = amountValid ? previewInvestmentBonusCents(previewPrincipal, term.bonusBps) : 0;
  const maturityCents = previewPrincipal + bonusCents;
  const maturesAtSec = openedAtSec + term.durationDays * 86_400;

  const handleSubmit = () => {
    if (submitting || !amountValid || principalCents === null) return;
    setSubmitting(true);
    setError(null);
    const trimmedNote = note.trim();
    giftInvestment(kidId, {
      principalCents,
      durationDays: term.durationDays,
      giftNote: trimmedNote === '' ? undefined : trimmedNote,
      clientId: clientIdRef.current,
    })
      .then((res) => onDone(res))
      .catch((e: unknown) => {
        // A 4xx refusal is final, so the next try is new. A lost connection or 5xx is not (the
        // write may have committed), so the same key is kept and a retry cannot apply twice.
        if (isDefiniteRefusal(e)) clientIdRef.current = crypto.randomUUID();
        setError(giftErrorText(e, kidName));
      })
      .finally(() => setSubmitting(false));
  };

  return (
    <Modal
      open
      size="sm"
      modalHeading={`Gift a Time Vault to ${kidName}`}
      primaryButtonText={
        submitting ? 'Sending...' : amountValid ? `Gift ${formatDollars(principalCents)}` : 'Gift'
      }
      primaryButtonDisabled={submitting || !amountValid}
      secondaryButtonText="Cancel"
      onRequestClose={() => {
        if (!submitting) onClose();
      }}
      onRequestSubmit={handleSubmit}
    >
      <div className="invest-modal-body">
        {error && <InlineNotification kind="error" lowContrast hideCloseButton title={error} />}

        <fieldset className="invest-preset-group">
          <legend className="cds--label">Amount to gift</legend>
          <div className="invest-preset-grid">
            {INVESTMENT_AMOUNT_PRESETS_CENTS.map((cents) => (
              <Button
                key={cents}
                type="button"
                kind={principalCents === cents ? 'primary' : 'tertiary'}
                size="md"
                disabled={submitting}
                onClick={() => {
                  setAmountText(String(cents / 100));
                  clientIdRef.current = crypto.randomUUID();
                }}
              >
                {formatDollars(cents)}
              </Button>
            ))}
          </div>
        </fieldset>

        <TextInput
          id="gift-amount"
          labelText="Or enter a custom amount ($)"
          inputMode="decimal"
          placeholder="0.00"
          value={amountText}
          disabled={submitting}
          invalid={amountText.trim() !== '' && !amountValid}
          invalidText={`Enter an amount from ${formatDollars(MIN_GIFT_PRINCIPAL_CENTS)} to ${formatDollars(MAX_GIFT_PRINCIPAL_CENTS)}.`}
          onChange={(e) => {
            setAmountText(e.target.value);
            clientIdRef.current = crypto.randomUUID();
          }}
        />

        <Select
          id="gift-duration"
          labelText="Duration"
          value={String(term.durationDays)}
          disabled={submitting}
          onChange={(e) => {
            const next = Number(e.target.value);
            if (Number.isInteger(next)) {
              setDurationDays(next);
              clientIdRef.current = crypto.randomUUID();
            }
          }}
        >
          {INVESTMENT_TERM_PRESETS.map((preset) => (
            <SelectItem
              key={preset.durationDays}
              value={String(preset.durationDays)}
              text={preset.label}
            />
          ))}
        </Select>

        <TextArea
          id="gift-note"
          labelText="Message (optional)"
          helperText={`${kidName} sees this with the gift.`}
          maxLength={MAX_GIFT_NOTE_LENGTH}
          rows={2}
          value={note}
          disabled={submitting}
          onChange={(e) => {
            setNote(e.target.value);
            clientIdRef.current = crypto.randomUUID();
          }}
        />

        <div className="invest-preview-box" aria-live="polite">
          <div className="invest-preview-row">
            <span>Gift principal</span>
            <strong>{formatDollars(previewPrincipal)}</strong>
          </div>
          <div className="invest-preview-row">
            <span>Maturity bonus</span>
            <Tag size="sm" type="green">
              +{formatDollars(bonusCents)} (+{term.bonusBps / 100}%)
            </Tag>
          </div>
          <div className="invest-preview-row invest-preview-total">
            <span>{kidName} gets</span>
            <strong>{formatDollars(maturityCents)}</strong>
          </div>
          <div className="invest-preview-row invest-preview-date">
            <span>Matures on</span>
            <span>{formatMaturityDateTime(maturesAtSec)}</span>
          </div>
        </div>

        <p className="chore-meta">
          This is new money for {kidName}, so nothing is taken from their balance. The vault is
          locked until it matures and cannot be cancelled early.
        </p>
      </div>
    </Modal>
  );
}
