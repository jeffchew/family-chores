// Fixed preset catalog and exact integer-cent math for Kid Investments / Time Vault CDs (ADR 0034).
// Permanent.
//
// Why fixed presets in code: v1 Time Vaults are intentionally uneditable so active CDs stay simple
// and predictable. Mirrored in src/web/investments.ts for UI preview calculations; the Worker is
// always authoritative on validation and bonus math.

export interface InvestmentTermPreset {
  durationDays: number;
  bonusBps: number;
  label: string;
}

/** Allowed principal amounts in integer cents: $5, $10, $20, $50. */
export const INVESTMENT_AMOUNT_PRESETS_CENTS = [500, 1000, 2000, 5000] as const;

/** Allowed CD durations with an upward-sloping yield curve so longer locks always beat shorter ones. */
export const INVESTMENT_TERM_PRESETS: readonly InvestmentTermPreset[] = [
  { durationDays: 14, bonusBps: 400, label: '14 days (+4%)' },
  { durationDays: 30, bonusBps: 1000, label: '30 days (+10%)' },
  { durationDays: 90, bonusBps: 3500, label: '90 days (+35%)' },
] as const;

/** Soft guardrail per kid so active Time Vault lists stay readable and D1 reads stay bounded. */
export const MAX_ACTIVE_INVESTMENTS = 10;

export const SECONDS_PER_DAY = 86_400;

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

/** Validates a preset principal amount in cents. */
export function isPresetPrincipalCents(cents: number): boolean {
  return (INVESTMENT_AMOUNT_PRESETS_CENTS as readonly number[]).includes(cents);
}

/** Looks up a preset term by durationDays, or returns null when unsupported. */
export function findInvestmentTerm(durationDays: number): InvestmentTermPreset | null {
  return INVESTMENT_TERM_PRESETS.find((t) => t.durationDays === durationDays) ?? null;
}

/**
 * Computes exact integer-cent bonus for a CD. Every v1 preset combination divides cleanly by
 * 10,000; Math.round acts as defense-in-depth so fractional cents can never enter point_ledger.
 */
export function computeInvestmentBonusCents(principalCents: number, bonusBps: number): number {
  const scaled = principalCents * bonusBps;
  if (
    !Number.isSafeInteger(principalCents) ||
    !Number.isSafeInteger(bonusBps) ||
    principalCents <= 0 ||
    bonusBps <= 0
  ) {
    throw new Error('Invalid principal or bonus rate');
  }
  if (isPresetPrincipalCents(principalCents) && scaled % 10_000 !== 0) {
    throw new Error('Preset investment bonus must be an exact integer cent value');
  }
  return Math.round(scaled / 10_000);
}
