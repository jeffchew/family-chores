// Worker-side category validators and DB coercion helpers (ADR 0031). Permanent.
// Canonical category key lists and union types live in `src/shared/categories.ts`.
import {
  ADJUSTMENT_ADD_CATEGORIES,
  ADJUSTMENT_DEDUCT_CATEGORIES,
  BONUS_REQUEST_CATEGORIES,
  CHORE_CATEGORIES,
  type AdjustmentAddCategory,
  type AdjustmentCategory,
  type AdjustmentDeductCategory,
  type BonusRequestCategory,
  type ChoreCategory,
} from '../../shared/categories';

export {
  ADJUSTMENT_ADD_CATEGORIES,
  ADJUSTMENT_DEDUCT_CATEGORIES,
  BONUS_REQUEST_CATEGORIES,
  CHORE_CATEGORIES,
  type AdjustmentAddCategory,
  type AdjustmentCategory,
  type AdjustmentDeductCategory,
  type BonusRequestCategory,
  type ChoreCategory,
};

const CHORE_SET: ReadonlySet<string> = new Set(CHORE_CATEGORIES);
const BONUS_SET: ReadonlySet<string> = new Set(BONUS_REQUEST_CATEGORIES);
const ADD_SET: ReadonlySet<string> = new Set(ADJUSTMENT_ADD_CATEGORIES);
const DEDUCT_SET: ReadonlySet<string> = new Set(ADJUSTMENT_DEDUCT_CATEGORIES);

/** Returns a valid ChoreCategory, null if explicitly null, or undefined if invalid. */
export function parseOptionalChoreCategory(value: unknown): ChoreCategory | null | undefined {
  if (value === null) return null;
  if (typeof value === 'string' && CHORE_SET.has(value)) return value as ChoreCategory;
  return undefined;
}

/** Returns a valid BonusRequestCategory, or null if invalid. */
export function parseBonusRequestCategory(value: unknown): BonusRequestCategory | null {
  if (typeof value === 'string' && BONUS_SET.has(value)) return value as BonusRequestCategory;
  return null;
}

/** Returns a valid AdjustmentCategory for the given direction, or null if invalid. */
export function parseAdjustmentCategory(
  direction: 'add' | 'deduct',
  value: unknown,
): AdjustmentCategory | null {
  if (typeof value !== 'string') return null;
  const set = direction === 'add' ? ADD_SET : DEDUCT_SET;
  return set.has(value) ? (value as AdjustmentCategory) : null;
}

/** Safely coerces a DB column value into a ChoreCategory or null. */
export function toChoreCategory(value: string | null): ChoreCategory | null {
  return value !== null && CHORE_SET.has(value) ? (value as ChoreCategory) : null;
}

/** Safely coerces a DB column value into a BonusRequestCategory or null. */
export function toBonusRequestCategory(value: string | null): BonusRequestCategory | null {
  return value !== null && BONUS_SET.has(value) ? (value as BonusRequestCategory) : null;
}

/** Safely coerces a DB column value into an AdjustmentCategory or null. */
export function toAdjustmentCategory(value: string | null): AdjustmentCategory | null {
  if (value === null) return null;
  return ADD_SET.has(value) || DEDUCT_SET.has(value) ? (value as AdjustmentCategory) : null;
}
