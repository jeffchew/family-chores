// Shared chore tier rules and JSON codecs (Issue #31). Permanent.
//
// Why a small pure module: both admin chore routes (validation on create/edit) and repositories
// (reading templates/occurrences and validating kid submissions) need the exact same rules for
// tiered chore sizes (e.g., Small $0.25 / Medium $0.50 / Large $1.00).

export interface ChoreTier {
  label: string;
  valueCents: number;
}

export const MIN_CHORE_TIERS = 2;
export const MAX_CHORE_TIERS = 5;
export const MAX_TIER_LABEL_LENGTH = 30;

/**
 * Validates and normalizes a caller-supplied `tiers` payload.
 * - `null` turns tiers off and returns `null`.
 * - A valid array of 2..5 tiers with unique (case-insensitive) labels and integer `valueCents`
 *   in `[0, maxValueCents]` returns the normalized array.
 * - Anything else returns `undefined` so the route responds 400 invalid_input.
 */
export function parseChoreTiers(
  raw: unknown,
  maxValueCents: number,
): ChoreTier[] | null | undefined {
  if (raw === null) return null;
  if (!Array.isArray(raw)) return undefined;
  if (raw.length < MIN_CHORE_TIERS || raw.length > MAX_CHORE_TIERS) return undefined;

  const tiers: ChoreTier[] = [];
  const seenLabels = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) return undefined;
    const rec = item as Record<string, unknown>;
    if (typeof rec.label !== 'string') return undefined;
    const label = rec.label.trim();
    if (label.length < 1 || label.length > MAX_TIER_LABEL_LENGTH) return undefined;
    const normalized = label.toLowerCase();
    if (seenLabels.has(normalized)) return undefined;
    seenLabels.add(normalized);
    if (
      typeof rec.valueCents !== 'number' ||
      !Number.isInteger(rec.valueCents) ||
      rec.valueCents < 0 ||
      rec.valueCents > maxValueCents
    ) {
      return undefined;
    }
    tiers.push({ label, valueCents: rec.valueCents });
  }
  return tiers;
}

/** Parses `chore_templates.tiers_json` from SQLite, returning null when unset or malformed. */
export function parseStoredChoreTiers(raw: string | null | undefined): ChoreTier[] | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    const validated = parseChoreTiers(parsed, 1_000_000);
    return validated ?? null;
  } catch {
    return null;
  }
}

/** Serializes normalized tiers for SQLite storage (`null` when tiers are off). */
export function serializeChoreTiers(tiers: ChoreTier[] | null): string | null {
  return tiers ? JSON.stringify(tiers) : null;
}

/** Lowest payout across a tiered chore, stored in `value_cents` as a deterministic fallback. */
export function minTierValueCents(tiers: ChoreTier[]): number {
  return tiers.reduce((min, t) => Math.min(min, t.valueCents), tiers[0]?.valueCents ?? 0);
}

/** Appends a tier label to a chore title for logs, push alerts, and history rows. */
export function formatChoreTitleWithTier(
  title: string,
  tierLabel: string | null | undefined,
): string {
  return tierLabel ? `${title} (${tierLabel})` : title;
}

/**
 * Validates and normalizes a badge's optional `qualifyingTiers` filter against its chore's tiers.
 * - `undefined`, `null`, or `[]` returns `null` (any tier counts).
 * - A subset of valid tier labels returns the canonical labels in template tier order.
 * - Selecting every tier on the chore normalizes to `null` (same meaning as "any tier").
 * - Non-array input, unknown labels, or filtering a non-tiered chore returns `undefined` (400).
 */
export function parseBadgeQualifyingTiers(
  raw: unknown,
  templateTiers: readonly ChoreTier[] | null,
): string[] | null | undefined {
  if (raw === undefined || raw === null) return null;
  if (!Array.isArray(raw)) return undefined;
  if (raw.length === 0) return null;
  if (!templateTiers || templateTiers.length === 0) return undefined;

  const byLower = new Map<string, string>();
  for (const t of templateTiers) {
    byLower.set(t.label.toLowerCase(), t.label);
  }

  const chosen = new Set<string>();
  for (const item of raw) {
    if (typeof item !== 'string') return undefined;
    const canonical = byLower.get(item.trim().toLowerCase());
    if (!canonical) return undefined;
    chosen.add(canonical);
  }

  if (chosen.size === 0 || chosen.size === templateTiers.length) return null;
  return templateTiers.map((t) => t.label).filter((label) => chosen.has(label));
}

/** Parses `chore_badges.qualifying_tiers_json` from SQLite, returning null when unset or invalid. */
export function parseStoredQualifyingTiers(raw: string | null | undefined): string[] | null {
  if (!raw) return null;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    const labels: string[] = [];
    const seen = new Set<string>();
    for (const item of parsed) {
      if (typeof item !== 'string') return null;
      const trimmed = item.trim();
      if (trimmed.length === 0 || trimmed.length > MAX_TIER_LABEL_LENGTH) return null;
      const lower = trimmed.toLowerCase();
      if (seen.has(lower)) continue;
      seen.add(lower);
      labels.push(trimmed);
    }
    return labels.length > 0 ? labels : null;
  } catch {
    return null;
  }
}

/** Serializes normalized qualifying badge tiers for SQLite (`null` when all tiers count). */
export function serializeQualifyingTiers(tiers: readonly string[] | null): string | null {
  return tiers && tiers.length > 0 ? JSON.stringify(tiers) : null;
}
