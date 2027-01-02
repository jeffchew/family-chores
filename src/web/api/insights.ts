// General Insights (ADR 0031) and Parent History & Ledger (spec 5.8, ADR 0005) API types and
// helpers. Permanent.
// Why it exists: keeps analytics and audit-log request/response definitions grouped together.
// Run by: ParentInsights.tsx, KidOverviewTab.tsx, ParentHistory.tsx, and re-exported through
// src/web/api.ts.

import type { AdjustmentCategory, BonusRequestCategory, ChoreCategory } from '../lib/categories';
import { api, send } from './client';

// --- General Insights & Categories (ADR 0031, online-only) ---

export type ParentInsightsRange = '1' | 'yesterday' | '7' | '30' | '90' | 'all';
export type KidInsightsRange = '7' | '30' | '90';
export type InsightsBucketUnit = 'day' | 'week';

export interface InsightsKidRef {
  id: number;
  displayName: string;
  avatarVersion: number | null;
  balanceCents: number;
  reservedCents: number;
  savingsCents?: number;
  investingCents?: number;
}

export interface CashFlowBucket {
  key: string;
  earnedCents: number;
  spentCents: number;
  netCents: number;
}

export interface BalanceSeries {
  kidId: number;
  displayName: string;
  balancesCents: number[];
}

export interface CategoryBreakdownItem {
  category: ChoreCategory | 'uncategorized';
  count: number;
  earnedCents: number;
}

export interface TopChoreItem {
  templateId: number;
  title: string;
  category: ChoreCategory | null;
  count: number;
  earnedCents: number;
}

export type SpendingKind =
  'reward' | 'purchase' | 'consequence' | 'correction' | 'transfer' | 'other';

export interface SpendingBreakdownItem {
  key: string;
  label: string;
  kind: SpendingKind;
  count: number;
  spentCents: number;
}

export interface ParentInsightsOverview {
  range: ParentInsightsRange;
  kidId: number | null;
  bucketUnit: InsightsBucketUnit;
  kids: InsightsKidRef[];
  totals: {
    earnedCents: number;
    spentCents: number;
    netCents: number;
    choresDone: number;
    currentBalanceCents: number;
    savingsCents?: number;
    investingCents?: number;
  };
  cashFlow: CashFlowBucket[];
  balanceSeries: BalanceSeries[];
  choresByCategory: CategoryBreakdownItem[];
  topChores: TopChoreItem[];
  topChoresByCount?: TopChoreItem[];
  spendingBreakdown: SpendingBreakdownItem[];
}

export interface KidInsightsSummary {
  range: KidInsightsRange;
  bucketUnit: InsightsBucketUnit;
  motivation: {
    currentStreakDays: number;
    bestStreakDays: number;
    completedToday: boolean;
    thisWeekEarnedCents: number;
    lastWeekEarnedCents: number;
    weekDeltaCents: number;
    earnedCents: number;
    spentCents: number;
    savedCents: number;
    savingsRatePct: number | null;
    choresDone: number;
  };
  balanceHistory: {
    buckets: string[];
    balancesCents: number[];
  };
  choresByCategory: CategoryBreakdownItem[];
  topChores: TopChoreItem[];
  topChoresByCount?: TopChoreItem[];
  spendingBreakdown: SpendingBreakdownItem[];
}

/** Loads parent household chores & money analytics (online-only). */
export function getParentInsightsOverview(params: {
  days: ParentInsightsRange;
  kidId?: number;
}): Promise<ParentInsightsOverview> {
  const qs = new URLSearchParams({ days: params.days });
  if (params.kidId !== undefined) qs.set('kidId', String(params.kidId));
  return send<ParentInsightsOverview>('GET', `/api/admin/insights/overview?${qs.toString()}`);
}

/** Loads single-kid "My progress" analytics for a signed-in kid or parent preview (online-only). */
export function getKidInsights(params: {
  days: KidInsightsRange;
  previewKidId?: number;
}): Promise<KidInsightsSummary> {
  const qs = new URLSearchParams({ days: params.days });
  const base =
    params.previewKidId !== undefined
      ? `/api/admin/kids/${params.previewKidId}/insights`
      : '/api/me/insights';
  return send<KidInsightsSummary>('GET', `${base}?${qs.toString()}`);
}

// --- Parent History & Ledger (spec 5.8, ADR 0005) ---

export type HistoryRange = '1' | 'yesterday' | '7' | '30' | '90' | 'all';
export type HistoryKind =
  'all' | 'chore' | 'reward' | 'adjustment' | 'transfer' | 'bonus' | 'investment';
export type ActivityStatus = 'all' | 'pending' | 'approved' | 'rejected';

export interface HistoryKidRef {
  id: number;
  displayName: string;
  avatarVersion: number | null;
  balanceCents: number;
  reservedCents: number;
}

export interface ParentActivityItem {
  key: string;
  kind: Exclude<HistoryKind, 'all'>;
  id: number;
  kidId: number;
  kidName: string;
  kidAvatarVersion: number | null;
  title: string;
  amountCents: number;
  icon: string | null;
  rewardId?: number | null;
  imageVersion?: number | null;
  status: Exclude<ActivityStatus, 'all'>;
  at: number;
  periodKey: string | null;
  dueOn: string | null;
  choreCategory: ChoreCategory | null;
  adjustmentCategory: AdjustmentCategory | null;
  bonusCategory: BonusRequestCategory | null;
  kidComment: string | null;
  reviewComment: string | null;
  reviewerName: string | null;
  actedByName: string | null;
  transferDirection?: 'sent' | 'received' | 'between';
  otherKidName?: string;
}

export interface ParentActivityResponse {
  range: HistoryRange;
  kidId: number | null;
  kids: HistoryKidRef[];
  total: number;
  truncated: boolean;
  items: ParentActivityItem[];
}

export interface ParentLedgerEntry {
  id: number;
  kidId: number;
  kidName: string;
  kidAvatarVersion: number | null;
  kind: Exclude<HistoryKind, 'all'>;
  ledgerType: 'chore' | 'redemption' | 'adjustment' | 'refund';
  refType: string;
  deltaCents: number;
  balanceAfterCents: number | null;
  title: string;
  icon: string | null;
  rewardId?: number | null;
  imageVersion?: number | null;
  periodKey: string | null;
  dueOn: string | null;
  choreCategory: ChoreCategory | null;
  adjustmentCategory: AdjustmentCategory | null;
  bonusCategory: BonusRequestCategory | null;
  actorName: string;
  kidComment: string | null;
  note: string | null;
  createdAt: number;
}

export interface ParentLedgerResponse {
  range: HistoryRange;
  kidId: number | null;
  kids: HistoryKidRef[];
  summary: {
    inCents: number;
    outCents: number;
    netCents: number;
    currentBalanceCents: number;
    reservedCents: number;
  };
  total: number;
  truncated: boolean;
  entries: ParentLedgerEntry[];
}

/** Loads parent household activity feed (chores, rewards, adjustments, transfers, bonuses). */
export function getParentActivity(params: {
  days: HistoryRange;
  kidId?: number;
  kind?: HistoryKind;
  status?: ActivityStatus;
  q?: string;
  /** Match chores by the day they are for instead of when they were sent; returns chores only. */
  choreDay?: boolean;
  limit: number;
  offset: number;
}): Promise<ParentActivityResponse> {
  const qs = new URLSearchParams({
    days: params.days,
    limit: String(params.limit),
    offset: String(params.offset),
  });
  if (params.choreDay) qs.set('basis', 'chore_day');
  if (params.kidId !== undefined) qs.set('kidId', String(params.kidId));
  if (params.kind && params.kind !== 'all') qs.set('kind', params.kind);
  if (params.status && params.status !== 'all') qs.set('status', params.status);
  if (params.q && params.q.trim() !== '') qs.set('q', params.q.trim());
  return api<ParentActivityResponse>('GET', `/api/admin/activity?${qs.toString()}`);
}

/** Loads parent settled money ledger audit log backed directly by point_ledger. */
export function getParentLedger(params: {
  days: HistoryRange;
  kidId?: number;
  kind?: HistoryKind;
  q?: string;
  limit: number;
  offset: number;
}): Promise<ParentLedgerResponse> {
  const qs = new URLSearchParams({
    days: params.days,
    limit: String(params.limit),
    offset: String(params.offset),
  });
  if (params.kidId !== undefined) qs.set('kidId', String(params.kidId));
  if (params.kind && params.kind !== 'all') qs.set('kind', params.kind);
  if (params.q && params.q.trim() !== '') qs.set('q', params.q.trim());
  return api<ParentLedgerResponse>('GET', `/api/admin/ledger?${qs.toString()}`);
}
