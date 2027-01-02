// Worker-side ledger ref_type helpers for Kid Investments / Time Vault CDs (ADR 0034). Permanent.
// Canonical presets, limits, and bonus math live in `src/shared/investments.ts`.
export {
  INVESTMENT_AMOUNT_PRESETS_CENTS,
  INVESTMENT_TERM_PRESETS,
  MAX_ACTIVE_INVESTMENTS,
  MAX_GIFT_NOTE_LENGTH,
  MAX_GIFT_PRINCIPAL_CENTS,
  MIN_GIFT_PRINCIPAL_CENTS,
  SECONDS_PER_DAY,
  computeInvestmentBonusCents,
  findInvestmentTerm,
  isPresetPrincipalCents,
  isValidGiftPrincipalCents,
  type InvestmentTermPreset,
} from '../../shared/investments';

/** Ledger ref_type values used by investment movements in point_ledger. */
export const INVESTMENT_REF_BUY = 'investment_buy';
export const INVESTMENT_REF_CANCEL = 'investment_cancel';
export const INVESTMENT_REF_PRINCIPAL = 'investment_principal';
export const INVESTMENT_REF_BONUS = 'investment_bonus';

/** True when a point_ledger ref_type represents an internal principal move (not earned or spent). */
export function isInvestmentPrincipalRefType(refType: string): boolean {
  return (
    refType === INVESTMENT_REF_BUY ||
    refType === INVESTMENT_REF_CANCEL ||
    refType === INVESTMENT_REF_PRINCIPAL
  );
}

/** True when a point_ledger ref_type belongs to any investment action. */
export function isInvestmentRefType(refType: string): boolean {
  return isInvestmentPrincipalRefType(refType) || refType === INVESTMENT_REF_BONUS;
}
