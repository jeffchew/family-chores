// Confirmation modal for redeeming a matured Time Vault (CD) to Spendable or Savings (ADR 0035).
// Permanent.
//
// Why a confirmation modal: when a Time Vault matures, kids choose whether to send the payout
// (principal + bonus) to their Spendable balance (for rewards) or straight into their Savings
// account (so it starts earning 1% weekly interest on Monday).
// Run by: Investments.tsx (Time vaults pane).

import { useState } from 'react';
import { InlineNotification, Modal, RadioButton, RadioButtonGroup, Tag } from '@carbon/react';
import {
  ApiError,
  redeemInvestment,
  type InvestmentBucket,
  type InvestmentCard,
  type RedeemInvestmentResponse,
} from '../../api';
import { formatDollars } from '../../lib/format';
import type { PreviewKid } from '../../hooks/useActiveKids';

interface RedeemInvestmentModalProps {
  cd: InvestmentCard;
  /** Kid's current Spendable balance in cents (shown as context). */
  availableCents: number;
  /** Kid's current Savings balance in cents (shown as context). */
  savingsCents: number;
  /** Set when a parent is previewing this kid (ADR 0022). */
  preview?: PreviewKid;
  onClose: () => void;
  onDone: (result: RedeemInvestmentResponse) => void;
}

function redeemErrorMessage(e: unknown): string {
  if (e instanceof ApiError) {
    if (e.code === 'not_matured') return 'This Time Vault has not matured yet.';
    if (e.code === 'already_redeemed') return 'This Time Vault was already redeemed.';
    if (e.code === 'not_active') return 'This Time Vault is no longer active.';
  }
  return 'Could not redeem this Time Vault. Try again.';
}

/**
 * Lets the kid pick where their matured Time Vault payout (principal + bonus) should land:
 * Spendable balance or Savings account.
 */
export function RedeemInvestmentModal({
  cd,
  availableCents,
  savingsCents,
  preview,
  onClose,
  onDone,
}: RedeemInvestmentModalProps) {
  const [destination, setDestination] = useState<InvestmentBucket>('spendable');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = () => {
    if (submitting) return;
    setSubmitting(true);
    setError(null);
    redeemInvestment(cd.id, destination, preview?.id)
      .then((res) => onDone(res))
      .catch((e: unknown) => {
        setError(redeemErrorMessage(e));
      })
      .finally(() => setSubmitting(false));
  };

  return (
    <Modal
      open
      size="sm"
      modalHeading={`Redeem ${formatDollars(cd.maturityCents)}`}
      primaryButtonText={
        submitting
          ? 'Redeeming...'
          : destination === 'savings'
            ? `Send ${formatDollars(cd.maturityCents)} to Savings`
            : `Send ${formatDollars(cd.maturityCents)} to Spendable`
      }
      primaryButtonDisabled={submitting}
      secondaryButtonText="Cancel"
      onRequestClose={() => {
        if (!submitting) onClose();
      }}
      onRequestSubmit={handleSubmit}
    >
      <div className="invest-modal-body">
        {error && <InlineNotification kind="error" lowContrast hideCloseButton title={error} />}

        <div className="invest-preview-box">
          <div className="invest-preview-row">
            <span>{cd.isGift ? 'Gifted principal' : 'Original principal'}</span>
            <strong>{formatDollars(cd.principalCents)}</strong>
          </div>
          <div className="invest-preview-row">
            <span>{cd.durationDays}-day bonus</span>
            <Tag size="sm" type="green">
              +{formatDollars(cd.bonusCents)} (+{cd.bonusBps / 100}%)
            </Tag>
          </div>
          <div className="invest-preview-row invest-preview-total">
            <span>Total payout</span>
            <strong>{formatDollars(cd.maturityCents)}</strong>
          </div>
        </div>

        <RadioButtonGroup
          legendText="Where should this money go?"
          name="redeem-destination"
          orientation="vertical"
          valueSelected={destination}
          disabled={submitting}
          onChange={(selection) => {
            if (selection === 'spendable' || selection === 'savings') {
              setDestination(selection);
            }
          }}
        >
          <RadioButton
            id="redeem-dest-spendable"
            value="spendable"
            labelText={`Spendable balance (currently ${formatDollars(availableCents)}) — ready for rewards`}
          />
          <RadioButton
            id="redeem-dest-savings"
            value="savings"
            labelText={`Savings account (currently ${formatDollars(savingsCents)}) — keeps earning 1%/week`}
          />
        </RadioButtonGroup>
      </div>
    </Modal>
  );
}
