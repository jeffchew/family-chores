// Client-side mirror of Kid Investment (Time Vault CD) presets and countdown formatters (ADR 0034).
// Permanent.
//
// Why mirrored: the web bundle cannot import from src/worker, and the buy modal needs immediate
// live payout previews without a round trip. The Worker remains authoritative on every mutation.

export interface InvestmentTermPreset {
  durationDays: number;
  bonusBps: number;
  label: string;
}

export const INVESTMENT_AMOUNT_PRESETS_CENTS = [500, 1000, 2000, 5000] as const;

export const INVESTMENT_TERM_PRESETS: readonly InvestmentTermPreset[] = [
  { durationDays: 14, bonusBps: 400, label: '14 days (+4%)' },
  { durationDays: 30, bonusBps: 1000, label: '30 days (+10%)' },
  { durationDays: 90, bonusBps: 3500, label: '90 days (+35%)' },
] as const;

export const MAX_ACTIVE_INVESTMENTS = 10;

/** Parent-gifted Time Vault limits, mirroring src/worker/investments.ts (ADR 0045). */
export const MIN_GIFT_PRINCIPAL_CENTS = 100;
export const MAX_GIFT_PRINCIPAL_CENTS = 100_000;
export const MAX_GIFT_NOTE_LENGTH = 140;

/** Canned explainer question used in both the Assistant starter pills and Investments tab link. */
export const INVESTMENT_EXPLAINER_PROMPT = 'How do Time Vaults and investing work?';

/** Exact integer-cent bonus preview matching src/worker/investments.ts. */
export function previewInvestmentBonusCents(principalCents: number, bonusBps: number): number {
  return Math.round((principalCents * bonusBps) / 10_000);
}

/** Progress percentage (0..100 integer) from createdAt to maturesAt at `nowSeconds`. */
export function investmentProgressPct(
  createdAt: number,
  maturesAt: number,
  nowSeconds: number,
): number {
  const total = maturesAt - createdAt;
  if (total <= 0) return 100;
  const elapsed = Math.max(0, Math.min(total, nowSeconds - createdAt));
  return Math.floor((elapsed / total) * 100);
}

/**
 * Formats remaining time until maturity for the live countdown timer:
 * - >= 1 day: "12d 4h 22m left"
 * - >= 1 hour: "4h 22m 10s left"
 * - < 1 hour: "22m 10s left" or "45s left"
 * - <= 0: "Ready to redeem!"
 */
export function formatCountdown(remainingSeconds: number): string {
  if (remainingSeconds <= 0) return 'Ready to redeem!';
  const s = Math.floor(remainingSeconds);
  const days = Math.floor(s / 86_400);
  const hours = Math.floor((s % 86_400) / 3600);
  const mins = Math.floor((s % 3600) / 60);
  const secs = s % 60;
  if (days > 0) return `${days}d ${hours}h ${mins}m left`;
  if (hours > 0) return `${hours}h ${mins}m ${secs}s left`;
  if (mins > 0) return `${mins}m ${secs}s left`;
  return `${secs}s left`;
}

/** Formats a UTC epoch second timestamp as a concise local date & time (e.g. "Jan 10, 2027, 2:50 PM"). */
export function formatMaturityDateTime(epochSeconds: number): string {
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(new Date(epochSeconds * 1000));
}

/** Formats a UTC epoch second timestamp as a short local date (e.g. "Jan 10"). */
export function formatShortEpochDate(epochSeconds: number): string {
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
  }).format(new Date(epochSeconds * 1000));
}
