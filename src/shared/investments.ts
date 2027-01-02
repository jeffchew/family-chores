// Fixed preset catalog and exact integer-cent math for Kid Investments / Time Vault CDs (ADR 0034).
// Permanent.
//
// Why shared: both the Worker (authoritative on validation and bonus math) and the web app (live
// payout previews, buy/gift forms, and the savings goal planner) must agree on every preset, limit,
// and cent. Pure ES2022 with no DOM or Worker globals.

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

/** Smallest and largest parent-gifted Time Vault principal ($1.00 to $1,000.00, ADR 0045). */
export const MIN_GIFT_PRINCIPAL_CENTS = 100;
export const MAX_GIFT_PRINCIPAL_CENTS = 100_000;

/** Longest optional gift message a parent can attach (ADR 0045). */
export const MAX_GIFT_NOTE_LENGTH = 140;

/** Validates a preset principal amount in cents. */
export function isPresetPrincipalCents(cents: number): boolean {
  return (INVESTMENT_AMOUNT_PRESETS_CENTS as readonly number[]).includes(cents);
}

/** Validates a parent-gifted principal: whole cents between $1.00 and $1,000.00 (ADR 0045). */
export function isValidGiftPrincipalCents(cents: unknown): cents is number {
  return (
    typeof cents === 'number' &&
    Number.isInteger(cents) &&
    cents >= MIN_GIFT_PRINCIPAL_CENTS &&
    cents <= MAX_GIFT_PRINCIPAL_CENTS
  );
}

/** Looks up a preset term by durationDays, or returns null when unsupported. */
export function findInvestmentTerm(durationDays: number): InvestmentTermPreset | null {
  return INVESTMENT_TERM_PRESETS.find((t) => t.durationDays === durationDays) ?? null;
}

/** Exact integer-cent bonus preview for any non-negative principal and rate in basis points. */
export function previewInvestmentBonusCents(principalCents: number, bonusBps: number): number {
  return Math.round((principalCents * bonusBps) / 10_000);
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
  return previewInvestmentBonusCents(principalCents, bonusBps);
}
