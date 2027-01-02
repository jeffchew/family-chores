// Canonical category key catalogs shared by the Worker and web app (ADR 0031). Permanent.
//
// Why shared: free-form text leads to typos and fragmented charts, and keeping a single list of
// keys here guarantees the Worker validators and the web pickers/tags/charts never drift.
// Pure data and types with no DOM or Worker globals.

export const CHORE_CATEGORIES = [
  'learning',
  'cleaning',
  'kitchen',
  'household',
  'personal',
  'bonus',
] as const;

export type ChoreCategory = (typeof CHORE_CATEGORIES)[number];

export const BONUS_REQUEST_CATEGORIES = [
  'coins_cash',
  'extra_help',
  'learning',
  'reimbursement',
  'other',
] as const;

export type BonusRequestCategory = (typeof BONUS_REQUEST_CATEGORIES)[number];

export const ADJUSTMENT_ADD_CATEGORIES = [
  'bonus',
  'coins_cash',
  'refund',
  'correction',
  'other',
] as const;

export type AdjustmentAddCategory = (typeof ADJUSTMENT_ADD_CATEGORIES)[number];

export const ADJUSTMENT_DEDUCT_CATEGORIES = [
  'consequence',
  'purchase',
  'correction',
  'other',
] as const;

export type AdjustmentDeductCategory = (typeof ADJUSTMENT_DEDUCT_CATEGORIES)[number];

export type AdjustmentCategory = AdjustmentAddCategory | AdjustmentDeductCategory;
