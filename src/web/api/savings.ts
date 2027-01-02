// Kid Savings, Time Vault CDs, and Investment Insights API types and helpers (ADR 0034, ADR 0035,
// ADR 0045). Permanent.
// Why it exists: keeps savings, auto-save, Time Vault CDs, and investment analytics together.
// Run by: Investments.tsx, InvestmentInsights.tsx, KidHome.tsx, GiftTimeVaultModal.tsx, and
// re-exported through src/web/api.ts.

import type { AutoSaveConfig } from '../lib/savings';
import { api, send } from './client';
import type { InsightsKidRef } from './insights';

export type InvestmentStatus = 'active' | 'redeemed' | 'cancelled';
export type InvestmentBucket = 'spendable' | 'savings';
export type SavingsLedgerType = 'deposit' | 'withdraw' | 'interest' | 'cd_buy' | 'cd_redeem';

export interface SavingsActivityItem {
  id: number;
  type: SavingsLedgerType;
  deltaCents: number;
  refType: string;
  refId: string;
  createdAt: number;
}

export interface ClaimableSavingsWeek {
  weekKey: string;
  weekEndDate: string;
  averageBalanceCents: number;
  qualifyingCents: number;
  interestCents: number;
}

export interface KidSavingsResponse {
  balanceCents: number;
  reservedCents: number;
  availableCents: number;
  savingsCents: number;
  weeklyRateBps: number;
  interestCapCents: number;
  currentWeekKey: string;
  currentWeekStart: number;
  currentWeekAvgCents: number;
  projectedInterestCents: number;
  nextPayoutAt: number;
  claimableWeeks: ClaimableSavingsWeek[];
  unclaimedInterestCents: number;
  unclaimedWeeksCount: number;
  lifetimeInterestCents: number;
  autoSave?: AutoSaveConfig;
  serverNow: number;
  recentActivity: SavingsActivityItem[];
}

export interface SetAutoSaveResponse {
  ok: true;
  autoSave: AutoSaveConfig;
}

export interface SavingsTransferResponse {
  id: number;
  replay: boolean;
  amountCents: number;
  balanceCents: number;
  savingsCents: number;
}

export interface RedeemSavingsInterestResponse {
  ok: true;
  redeemedCents: number;
  weeksCount: number;
  weekKeys: string[];
  savingsCents: number;
}

export interface HomeGiftedVault {
  id: number;
  principalCents: number;
  durationDays: number;
  bonusCents: number;
  maturityCents: number;
  giftNote: string | null;
  giftedByName: string;
  createdAt: number;
  maturesAt: number;
}

export interface InvestmentCard {
  id: number;
  kidId: number;
  principalCents: number;
  durationDays: number;
  bonusBps: number;
  bonusCents: number;
  maturityCents: number;
  status: InvestmentStatus;
  fundingSource: InvestmentBucket;
  payoutDestination: InvestmentBucket | null;
  isGift: boolean;
  giftNote: string | null;
  createdAt: number;
  maturesAt: number;
  resolvedAt: number | null;
  matured: boolean;
}

export interface KidInvestmentsResponse {
  balanceCents: number;
  reservedCents: number;
  availableCents: number;
  savingsCents: number;
  investingCents: number;
  readyInvestmentsCount: number;
  lifetimeBonusCents: number;
  maxActive: number;
  serverNow: number;
  active: InvestmentCard[];
}

export interface BuyInvestmentResponse {
  id: number;
  replay: boolean;
  source: InvestmentBucket;
  principalCents: number;
  bonusCents: number;
  maturityCents: number;
  maturesAt: number;
  balanceCents: number;
  savingsCents: number;
  investingCents: number;
}

export interface GiftInvestmentResponse {
  id: number;
  replay: boolean;
  principalCents: number;
  durationDays: number;
  bonusCents: number;
  maturityCents: number;
  maturesAt: number;
  giftNote: string | null;
}

export interface RedeemInvestmentResponse {
  ok: true;
  id: number;
  destination: InvestmentBucket;
  principalCents: number;
  bonusCents: number;
  maturityCents: number;
  durationDays: number;
  balanceCents: number;
  savingsCents: number;
  investingCents: number;
}

export interface CancelInvestmentResponse {
  ok: true;
  id: number;
  principalCents: number;
  balanceCents: number;
  savingsCents: number;
  investingCents: number;
}

export interface InvestmentDurationBreakdown {
  durationDays: number;
  label: string;
  activeCount: number;
  redeemedCount: number;
  cancelledCount: number;
  totalPrincipalCents: number;
  totalBonusPaidCents: number;
  pendingBonusCents: number;
}

export interface InvestmentInsightItem {
  id: number;
  kidId: number;
  kidName: string;
  kidAvatarVersion: number | null;
  principalCents: number;
  durationDays: number;
  bonusBps: number;
  bonusCents: number;
  maturityCents: number;
  status: InvestmentStatus;
  isGift: boolean;
  giftNote: string | null;
  createdAt: number;
  maturesAt: number;
  resolvedAt: number | null;
  matured: boolean;
}

export interface KidInvestmentSplit {
  kidId: number;
  displayName: string;
  spendableCents: number;
  savingsCents: number;
  investingCents: number;
  activeCount: number;
}

/** A kid's active goal as a parent sees it (read-only, ADR 0041). */
export interface ParentGoalSummary {
  id: number;
  kind: 'amount' | 'reward';
  title: string;
  targetCents: number;
  targetDate: string;
  countedCents: number;
  savingsCents: number;
  vaultsCents: number;
  reached: boolean;
  status: 'reached' | 'ahead' | 'on_track' | 'behind';
  projectedDate: string | null;
  gapCents: number;
  confidence: 'low' | 'normal';
  purchase: 'none' | 'pending' | 'approved';
  rewardOffered: boolean | null;
}

export interface ParentGoalInsight {
  kidId: number;
  kidName: string;
  kidAvatarVersion: number | null;
  goal: ParentGoalSummary | null;
}

export interface ParentInvestmentInsights {
  kidId: number | null;
  kids: InsightsKidRef[];
  totals: {
    savingsCents: number;
    pendingSavingsInterestCents: number;
    totalSavingsInterestPaidCents: number;
    investingCents: number;
    activeCount: number;
    readyCount: number;
    pendingBonusCents: number;
    pendingPayoutCents: number;
    nextMaturityAt: number | null;
    totalBonusPaidCents: number;
    redeemedCount: number;
    cancelledCount: number;
    followThroughPct: number | null;
  };
  kidSplit: KidInvestmentSplit[];
  byDuration: InvestmentDurationBreakdown[];
  active: InvestmentInsightItem[];
  recentResolved: InvestmentInsightItem[];
  goals: ParentGoalInsight[];
}

export interface KidInvestmentInsights {
  totals: {
    spendableCents: number;
    savingsCents: number;
    pendingSavingsInterestCents: number;
    totalSavingsInterestEarnedCents: number;
    investingCents: number;
    activeCount: number;
    readyCount: number;
    nextMaturityAt: number | null;
    nextPayoutCents: number | null;
    totalBonusEarnedCents: number;
    redeemedCount: number;
    cancelledCount: number;
  };
  byDuration: InvestmentDurationBreakdown[];
  active: InvestmentInsightItem[];
  past: InvestmentInsightItem[];
}

function savingsBasePath(previewKidId?: number): string {
  return previewKidId !== undefined ? `/api/admin/kids/${previewKidId}/savings` : '/api/me/savings';
}

/** Loads a kid's Savings balance, projected weekly interest, claimable weeks, and recent activity. */
export function getKidSavings(previewKidId?: number): Promise<KidSavingsResponse> {
  return api<KidSavingsResponse>('GET', savingsBasePath(previewKidId));
}

/** Moves money from Spendable into Savings immediately with no parent approval. */
export function depositToSavings(
  body: { amountCents: number; clientId: string },
  previewKidId?: number,
): Promise<SavingsTransferResponse> {
  return api<SavingsTransferResponse>('POST', `${savingsBasePath(previewKidId)}/deposit`, body);
}

/** Moves money from Savings back to Spendable immediately with no penalty. */
export function withdrawFromSavings(
  body: { amountCents: number; clientId: string },
  previewKidId?: number,
): Promise<SavingsTransferResponse> {
  return api<SavingsTransferResponse>('POST', `${savingsBasePath(previewKidId)}/withdraw`, body);
}

/** Claims all completed unclaimed weekly Savings interest straight into Savings. */
export function redeemSavingsInterest(
  previewKidId?: number,
): Promise<RedeemSavingsInterestResponse> {
  return api<RedeemSavingsInterestResponse>(
    'POST',
    `${savingsBasePath(previewKidId)}/redeem-interest`,
  );
}

/** Updates a kid's automatic Savings sweep rule (ADR 0022, ADR 0035, #28). */
export function setKidAutoSave(
  config: AutoSaveConfig,
  previewKidId?: number,
): Promise<SetAutoSaveResponse> {
  return api<SetAutoSaveResponse>('PUT', `${savingsBasePath(previewKidId)}/auto-save`, config);
}

function investmentsBasePath(previewKidId?: number): string {
  return previewKidId !== undefined
    ? `/api/admin/kids/${previewKidId}/investments`
    : '/api/me/investments';
}

/** Lists active Time Vaults and investment summary for a kid (or parent View-as-kid preview). */
export function getKidInvestments(previewKidId?: number): Promise<KidInvestmentsResponse> {
  return api<KidInvestmentsResponse>('GET', investmentsBasePath(previewKidId));
}

/** Creates a preset Time Vault CD for a kid (or parent View-as-kid preview). */
export function buyInvestment(
  body: {
    principalCents: number;
    durationDays: number;
    clientId: string;
    source?: InvestmentBucket;
  },
  previewKidId?: number,
): Promise<BuyInvestmentResponse> {
  return api<BuyInvestmentResponse>('POST', investmentsBasePath(previewKidId), body);
}

/**
 * Gifts a Time Vault to a kid (parent-only, ADR 0045). The gift is not debited from the kid; it is
 * locked until maturity. Online-only because the kid is notified and the 10-vault cap is checked.
 */
export function giftInvestment(
  kidId: number,
  body: {
    principalCents: number;
    durationDays: number;
    giftNote?: string;
    clientId: string;
  },
): Promise<GiftInvestmentResponse> {
  return api<GiftInvestmentResponse>('POST', `/api/admin/kids/${kidId}/investments/gift`, body);
}

/** Redeems a matured Time Vault CD to the chosen bucket (Spendable or Savings). */
export function redeemInvestment(
  investmentId: number,
  destination: InvestmentBucket = 'spendable',
  previewKidId?: number,
): Promise<RedeemInvestmentResponse> {
  return api<RedeemInvestmentResponse>(
    'POST',
    `${investmentsBasePath(previewKidId)}/${investmentId}/redeem`,
    { destination },
  );
}

/** Cancels an unmatured Time Vault CD, returning 100% of principal to Spendable. */
export function cancelInvestment(
  investmentId: number,
  previewKidId?: number,
): Promise<CancelInvestmentResponse> {
  return api<CancelInvestmentResponse>(
    'POST',
    `${investmentsBasePath(previewKidId)}/${investmentId}/cancel`,
  );
}

/** Dismisses a parent-gifted Time Vault banner from Kid Home (ADR 0045). */
export function dismissGiftedInvestment(
  investmentId: number,
  previewKidId?: number,
): Promise<{ ok: true }> {
  return api<{ ok: true }>(
    'POST',
    `${investmentsBasePath(previewKidId)}/${investmentId}/dismiss-gift`,
  );
}

/** Loads parent Investment Insights across all kids or a single selected kid (online-only). */
export function getParentInvestmentInsights(params?: {
  kidId?: number;
}): Promise<ParentInvestmentInsights> {
  const qs = new URLSearchParams();
  if (params?.kidId !== undefined) qs.set('kidId', String(params.kidId));
  const suffix = qs.toString() ? `?${qs.toString()}` : '';
  return send<ParentInvestmentInsights>('GET', `/api/admin/insights/investments${suffix}`);
}

/** Loads kid-scoped Investment Insights for a signed-in kid or parent preview (online-only). */
export function getKidInvestmentInsights(params?: {
  previewKidId?: number;
}): Promise<KidInvestmentInsights> {
  const path =
    params?.previewKidId !== undefined
      ? `/api/admin/kids/${params.previewKidId}/insights/investments`
      : '/api/me/insights/investments';
  return send<KidInvestmentInsights>('GET', path);
}
