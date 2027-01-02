// Modal for opening a new preset Time Vault (CD) investment (ADR 0034, ADR 0035). Permanent.
//
// Why a standalone modal: both the Rewards tab (featured Time Vault card) and the Investments ->
// Time vaults pane ("Open a Time Vault" CTA and post-redemption "Re-invest" shortcut) launch this
// same flow. Kids pick whether to fund the vault from Spendable or Savings, pick a preset amount
// and term, and see the exact payout and maturity date before locking.
// Run by: Investments.tsx and Shop.tsx.

import { useMemo, useRef, useState } from 'react';
import {
  Button,
  InlineNotification,
  Modal,
  RadioButton,
  RadioButtonGroup,
  Select,
  SelectItem,
  Tag,
} from '@carbon/react';
import {
  ApiError,
  buyInvestment,
  isDefiniteRefusal,
  type BuyInvestmentResponse,
  type InvestmentBucket,
} from '../../api';
import { formatDollars } from '../../lib/format';
import {
  formatMaturityDateTime,
  INVESTMENT_AMOUNT_PRESETS_CENTS,
  INVESTMENT_TERM_PRESETS,
  MAX_ACTIVE_INVESTMENTS,
  previewInvestmentBonusCents,
} from '../../lib/investments';
import type { PreviewKid } from '../../hooks/useActiveKids';

interface BuyInvestmentModalProps {
  /** Kid's currently spendable balance (balance minus reserved). */
  availableCents: number;
  /** Kid's current Savings balance, when available. */
  savingsCents?: number;
  /** Number of active Time Vaults the kid currently holds, if known. */
  activeCount?: number;
  /** Set when a parent is previewing this kid (ADR 0022). */
  preview?: PreviewKid;
  /** Optional pre-selected amount (used by the post-redeem Re-invest shortcut). */
  initialPrincipalCents?: number;
  /** Optional pre-selected duration in days (used by the post-redeem Re-invest shortcut). */
  initialDurationDays?: number;
  /** Optional pre-selected funding bucket (used by the post-redeem Re-invest shortcut). */
  initialSource?: InvestmentBucket;
  onClose: () => void;
  onDone: (result: BuyInvestmentResponse) => void;
}

function buyErrorText(e: unknown, source: InvestmentBucket): string {
  if (e instanceof ApiError) {
    if (e.code === 'insufficient') {
      return source === 'savings'
        ? 'You do not have enough money in your Savings account for that Time Vault.'
        : 'You do not have enough available money in Spendable for that Time Vault right now.';
    }
    if (e.code === 'max_active_reached') {
      return `You already have ${MAX_ACTIVE_INVESTMENTS} active Time Vaults. Wait for one to mature or cancel one first.`;
    }
    if (e.code === 'client_id_conflict') {
      return 'That request could not be matched. Close and try again.';
    }
  }
  return 'Could not open that Time Vault right now. Try again.';
}

/**
 * Preset Time Vault picker: funding source (Spendable vs. Savings), amount chips ($5, $10, $20,
 * $50), duration dropdown (14d / 30d / 90d), and a live payout + maturity date preview.
 */
export function BuyInvestmentModal({
  availableCents,
  savingsCents = 0,
  activeCount,
  preview,
  initialPrincipalCents,
  initialDurationDays,
  initialSource,
  onClose,
  onDone,
}: BuyInvestmentModalProps) {
  const minPreset = INVESTMENT_AMOUNT_PRESETS_CENTS[0];
  const defaultSource = useMemo<InvestmentBucket>(() => {
    if (initialSource === 'savings' && savingsCents >= minPreset) return 'savings';
    if (initialSource === 'spendable' && availableCents >= minPreset) return 'spendable';
    if (availableCents >= minPreset) return 'spendable';
    if (savingsCents >= minPreset) return 'savings';
    return initialSource ?? 'spendable';
  }, [initialSource, availableCents, savingsCents, minPreset]);

  const [source, setSource] = useState<InvestmentBucket>(defaultSource);
  const sourceAvailableCents = source === 'savings' ? savingsCents : availableCents;

  const defaultPrincipal = useMemo(() => {
    const startAvail = defaultSource === 'savings' ? savingsCents : availableCents;
    if (
      initialPrincipalCents !== undefined &&
      (INVESTMENT_AMOUNT_PRESETS_CENTS as readonly number[]).includes(initialPrincipalCents) &&
      initialPrincipalCents <= startAvail
    ) {
      return initialPrincipalCents;
    }
    const affordable = INVESTMENT_AMOUNT_PRESETS_CENTS.find((c) => c <= startAvail);
    return affordable ?? INVESTMENT_AMOUNT_PRESETS_CENTS[0];
  }, [initialPrincipalCents, defaultSource, availableCents, savingsCents]);

  const defaultDuration = useMemo(() => {
    if (
      initialDurationDays !== undefined &&
      INVESTMENT_TERM_PRESETS.some((t) => t.durationDays === initialDurationDays)
    ) {
      return initialDurationDays;
    }
    return INVESTMENT_TERM_PRESETS[1]?.durationDays ?? 30;
  }, [initialDurationDays]);

  const [principalCents, setPrincipalCents] = useState<number>(defaultPrincipal);
  const [durationDays, setDurationDays] = useState<number>(defaultDuration);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Snapshot mount time once so the preview date is stable while picking options.
  const [openedAtSec] = useState(() => Math.floor(Date.now() / 1000));
  // One idempotency key per modal submission so double-taps or network retries cannot create two CDs.
  const clientIdRef = useRef<string>(crypto.randomUUID());

  const term =
    INVESTMENT_TERM_PRESETS.find((t) => t.durationDays === durationDays) ??
    INVESTMENT_TERM_PRESETS[0]!;
  const bonusCents = previewInvestmentBonusCents(principalCents, term.bonusBps);
  const maturityCents = principalCents + bonusCents;
  const maturesAtSec = openedAtSec + term.durationDays * 86_400;
  const atCap = activeCount !== undefined && activeCount >= MAX_ACTIVE_INVESTMENTS;
  const canAffordSelected = principalCents <= sourceAvailableCents;
  const canAffordAny = Math.max(availableCents, savingsCents) >= minPreset;

  const handleSourceChange = (nextSource: InvestmentBucket) => {
    setSource(nextSource);
    setError(null);
    const nextAvail = nextSource === 'savings' ? savingsCents : availableCents;
    if (principalCents > nextAvail) {
      const affordable = INVESTMENT_AMOUNT_PRESETS_CENTS.find((c) => c <= nextAvail);
      setPrincipalCents(affordable ?? minPreset);
    }
    clientIdRef.current = crypto.randomUUID();
  };

  const handleSubmit = () => {
    if (submitting || atCap || !canAffordSelected) return;
    setSubmitting(true);
    setError(null);
    buyInvestment(
      {
        principalCents,
        durationDays: term.durationDays,
        clientId: clientIdRef.current,
        source,
      },
      preview?.id,
    )
      .then((res) => {
        onDone(res);
      })
      .catch((e: unknown) => {
        if (isDefiniteRefusal(e)) {
          clientIdRef.current = crypto.randomUUID();
        }
        setError(buyErrorText(e, source));
      })
      .finally(() => setSubmitting(false));
  };

  return (
    <Modal
      open
      size="sm"
      modalHeading={
        preview ? `Open a Time Vault for ${preview.displayName}` : 'Open a Time Vault (CD)'
      }
      primaryButtonText={submitting ? 'Opening...' : `Invest ${formatDollars(principalCents)}`}
      primaryButtonDisabled={submitting || atCap || !canAffordSelected}
      secondaryButtonText="Cancel"
      onRequestClose={() => {
        if (!submitting) onClose();
      }}
      onRequestSubmit={handleSubmit}
    >
      <div className="invest-modal-body">
        {error && <InlineNotification kind="error" lowContrast hideCloseButton title={error} />}
        {atCap && (
          <InlineNotification
            kind="warning"
            lowContrast
            hideCloseButton
            title={`Maximum ${MAX_ACTIVE_INVESTMENTS} active Time Vaults reached.`}
            subtitle="Redeem a matured vault or cancel an existing one before opening another."
          />
        )}

        <RadioButtonGroup
          legendText="Pay from"
          name="invest-funding-source"
          orientation="vertical"
          valueSelected={source}
          disabled={submitting}
          onChange={(selection) => {
            if (selection === 'spendable' || selection === 'savings') {
              handleSourceChange(selection);
            }
          }}
        >
          <RadioButton
            id="invest-source-spendable"
            value="spendable"
            labelText={`Spendable balance (${formatDollars(availableCents)} available)`}
          />
          <RadioButton
            id="invest-source-savings"
            value="savings"
            labelText={`Savings account (${formatDollars(savingsCents)})`}
          />
        </RadioButtonGroup>

        {!canAffordAny && (
          <p className="chore-meta">
            Save up to $5.00 in either Spendable or Savings to open your first Time Vault.
          </p>
        )}

        <fieldset className="invest-preset-group">
          <legend className="cds--label">Amount to invest</legend>
          <div className="invest-preset-grid">
            {INVESTMENT_AMOUNT_PRESETS_CENTS.map((cents) => {
              const selected = principalCents === cents;
              const disabled = cents > sourceAvailableCents || submitting;
              return (
                <Button
                  key={cents}
                  type="button"
                  kind={selected ? 'primary' : 'tertiary'}
                  size="md"
                  disabled={disabled}
                  onClick={() => {
                    setPrincipalCents(cents);
                    // Fresh key whenever the kid changes the chosen amount.
                    clientIdRef.current = crypto.randomUUID();
                  }}
                >
                  {formatDollars(cents)}
                </Button>
              );
            })}
          </div>
        </fieldset>

        <Select
          id="invest-duration"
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

        <div className="invest-preview-box" aria-live="polite">
          <div className="invest-preview-row">
            <span>
              You invest today ({source === 'savings' ? 'from Savings' : 'from Spendable'})
            </span>
            <strong>{formatDollars(principalCents)}</strong>
          </div>
          <div className="invest-preview-row">
            <span>Maturity bonus</span>
            <Tag size="sm" type="green">
              +{formatDollars(bonusCents)} (+{term.bonusBps / 100}%)
            </Tag>
          </div>
          <div className="invest-preview-row invest-preview-total">
            <span>You get back</span>
            <strong>{formatDollars(maturityCents)}</strong>
          </div>
          <div className="invest-preview-row invest-preview-date">
            <span>Matures on</span>
            <span>{formatMaturityDateTime(maturesAtSec)}</span>
          </div>
        </div>

        <p className="chore-meta">
          Starts right away with no parent approval needed. Come back to Investments when it matures
          to send {formatDollars(maturityCents)} to Spendable or Savings.
          {source === 'savings'
            ? ' Moving money out of Savings lowers your current-week balance for Monday 1% interest, while this Time Vault earns its bigger bonus.'
            : ` If you cancel early, you get your original ${formatDollars(principalCents)} back to Spendable with no bonus.`}
        </p>
      </div>
    </Modal>
  );
}
