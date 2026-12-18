// Fixed category catalogs and Carbon tag/chart labels for the web app (ADR 0031). Permanent.
// Mirrors src/worker/categories.ts so pickers, tags, and Insights charts stay in sync.

export type ChoreCategory =
  'learning' | 'cleaning' | 'kitchen' | 'household' | 'personal' | 'bonus';

export type BonusRequestCategory =
  'coins_cash' | 'extra_help' | 'learning' | 'reimbursement' | 'other';

export type AdjustmentAddCategory = 'bonus' | 'coins_cash' | 'refund' | 'correction' | 'other';
export type AdjustmentDeductCategory = 'consequence' | 'purchase' | 'correction' | 'other';
export type AdjustmentCategory = AdjustmentAddCategory | AdjustmentDeductCategory;

export type CarbonTagType =
  'blue' | 'teal' | 'purple' | 'cyan' | 'magenta' | 'green' | 'red' | 'warm-gray' | 'cool-gray';

export interface CategoryMeta<K extends string = string> {
  key: K;
  label: string;
  tagType: CarbonTagType;
}

export const CHORE_CATEGORY_LIST: readonly CategoryMeta<ChoreCategory>[] = [
  { key: 'learning', label: 'Learning', tagType: 'blue' },
  { key: 'cleaning', label: 'Cleaning', tagType: 'teal' },
  { key: 'kitchen', label: 'Kitchen', tagType: 'purple' },
  { key: 'household', label: 'Household', tagType: 'cyan' },
  { key: 'personal', label: 'Personal & health', tagType: 'green' },
  { key: 'bonus', label: 'Bonus', tagType: 'magenta' },
];

export const BONUS_CATEGORY_LIST: readonly (CategoryMeta<BonusRequestCategory> & {
  placeholder: string;
})[] = [
  {
    key: 'coins_cash',
    label: 'Coins & cash',
    tagType: 'teal',
    placeholder: 'For example: found 3 quarters to cash in',
  },
  {
    key: 'extra_help',
    label: 'Extra help',
    tagType: 'blue',
    placeholder: 'For example: helped carry groceries',
  },
  {
    key: 'learning',
    label: 'Learning',
    tagType: 'purple',
    placeholder: 'For example: extra practice or good test',
  },
  {
    key: 'reimbursement',
    label: 'Reimbursement',
    tagType: 'cyan',
    placeholder: 'For example: unused screen time refund',
  },
  {
    key: 'other',
    label: 'Other',
    tagType: 'cool-gray',
    placeholder: 'Tell a parent what this bonus is for',
  },
];

export const ADJUSTMENT_ADD_CATEGORY_LIST: readonly CategoryMeta<AdjustmentAddCategory>[] = [
  { key: 'bonus', label: 'Bonus / gift', tagType: 'magenta' },
  { key: 'coins_cash', label: 'Coins & cash', tagType: 'teal' },
  { key: 'refund', label: 'Refund', tagType: 'cyan' },
  { key: 'correction', label: 'Correction', tagType: 'cool-gray' },
  { key: 'other', label: 'Other', tagType: 'warm-gray' },
];

export const ADJUSTMENT_DEDUCT_CATEGORY_LIST: readonly CategoryMeta<AdjustmentDeductCategory>[] = [
  { key: 'consequence', label: 'Consequence / fine', tagType: 'red' },
  { key: 'purchase', label: 'Purchase / cash-out', tagType: 'purple' },
  { key: 'correction', label: 'Correction', tagType: 'cool-gray' },
  { key: 'other', label: 'Other', tagType: 'warm-gray' },
];

const CHORE_MAP = new Map<string, CategoryMeta<ChoreCategory>>(
  CHORE_CATEGORY_LIST.map((m) => [m.key, m]),
);
const BONUS_MAP = new Map<string, CategoryMeta<BonusRequestCategory>>(
  BONUS_CATEGORY_LIST.map((m) => [m.key, m]),
);
const ADJUSTMENT_MAP = new Map<string, CategoryMeta<AdjustmentCategory>>([
  ...ADJUSTMENT_ADD_CATEGORY_LIST.map((m) => [m.key, m] as const),
  ...ADJUSTMENT_DEDUCT_CATEGORY_LIST.map((m) => [m.key, m] as const),
]);

export function choreCategoryMeta(key: string | null | undefined): CategoryMeta | null {
  if (!key) return null;
  return CHORE_MAP.get(key) ?? null;
}

export function bonusCategoryMeta(key: string | null | undefined): CategoryMeta | null {
  if (!key) return null;
  return BONUS_MAP.get(key) ?? null;
}

export function adjustmentCategoryMeta(key: string | null | undefined): CategoryMeta | null {
  if (!key) return null;
  return ADJUSTMENT_MAP.get(key) ?? null;
}

export function choreCategoryLabel(key: string | null | undefined): string {
  return choreCategoryMeta(key)?.label ?? 'Uncategorized';
}
