// Core household, auth, chores, rewards, and Home review API types and helpers. Permanent.
// Why it exists: keeps the shared types for auth, people, chores, rewards, and Home screens
// separate from the fetch transport and feature-specific API modules.
// Run by: re-exported through src/web/api.ts.

import type { AdjustmentCategory, BonusRequestCategory, ChoreCategory } from '../lib/categories';
import type { Cadence } from '../lib/format';
import { api, send } from './client';

export type { Cadence };

// Role as the API reports it.
export type Role = 'parent' | 'kid';

// Fixed synthetic demo personas (ADR 0037).
export type DemoPersonaKey = 'parent' | 'kid_1' | 'kid_2';

export interface DemoPersonaInfo {
  key: DemoPersonaKey;
  displayName: string;
  role: Role;
  description: string;
}

export interface AuthModeResponse {
  demoMode: boolean;
  requiresCode: boolean;
  personas: DemoPersonaInfo[];
}

// The signed-in person, from GET /api/me.
export interface Me {
  id: number;
  role: Role;
  displayName: string;
  // Unix seconds when the profile image was last set, or null when there is none (ADR 0026).
  avatarVersion: number | null;
  // Active household IANA time zone reported by the Worker.
  timeZone?: string;
  // True only when running with Worker var DEMO_MODE = "true" (ADR 0037).
  isDemo?: boolean;
  // Active persona key when isDemo is true.
  demoPersona?: DemoPersonaKey;
}

// One signed-in device. Times are Unix seconds. `current` is only sent by /api/me/sessions.
export interface Device {
  id: string;
  deviceLabel: string;
  createdAt: number;
  lastSeenAt: number;
  current?: boolean;
}

// One household member, from GET /api/admin/people (parents only).
export interface Person {
  id: number;
  role: Role;
  displayName: string;
  email: string;
  active: boolean;
  avatarVersion: number | null;
}

// Optional size/effort tiers on a tiered chore (Issue #31), e.g., Small $0.25 / Medium $0.50 / Large $1.00.
export interface ChoreTier {
  label: string;
  valueCents: number;
}

export type MonthlyTargetWeeks = 0 | 3 | 4;
export type StreakTheme = 'flame' | 'reading' | 'piano' | 'typing' | 'toilet' | 'sink';

// A chore as the parent's builder sees it, from GET /api/admin/chores (ADR 0008): the details,
// the schedule every kid shares, and the kids who get it. Money is whole cents and dates are
// YYYY-MM-DD.
export interface Chore {
  id: number;
  title: string;
  description: string;
  valueCents: number;
  maxPerPeriod: number;
  // Key of a Carbon icon (see icons.ts), or null for none.
  icon: string | null;
  // Preset category (ADR 0031), or null for uncategorized.
  category: ChoreCategory | null;
  // Require a non-empty kid note before submitting (Issue #31).
  requireNote?: boolean;
  // Optional size/effort tiers replacing a single flat value (Issue #31).
  tiers?: ChoreTier[] | null;
  // Weekly streak goal (ADR 0036): 3..7 days/week + bonus in cents.
  weeklyTargetDays?: number | null;
  // Monthly streak goal for weekly chores: 0 = every week (4-5), 3 or 4 weeks/month.
  monthlyTargetWeeks?: MonthlyTargetWeeks | null;
  weeklyBonusCents?: number;
  streakTheme?: StreakTheme | null;
  habitStartedOn?: string | null;
  kind: 'recurring' | 'adhoc';
  cadence: Cadence | null;
  endsOn: string | null;
  dueOn: string | null;
  kids: {
    id: number;
    name: string;
    valueCents?: number;
    habitEnabled?: boolean;
    weeklyBonusCents?: number;
  }[];
}

// One open chore on a kid's list, from GET /api/me/chores. `remaining` is how many more times
// the kid can submit it this period.
export interface KidChore {
  id: number;
  title: string;
  description: string;
  valueCents: number;
  icon: string | null;
  category: ChoreCategory | null;
  // Require a non-empty kid note before submitting (Issue #31).
  requireNote?: boolean;
  // Optional size/effort tiers replacing a single flat value (Issue #31).
  tiers?: ChoreTier[] | null;
  kind: 'recurring' | 'adhoc';
  // open can be done, done was approved, expired was missed. Past days show all three (ADR 0012).
  status: 'open' | 'done' | 'expired';
  periodKey: string;
  dueOn: string | null;
  maxPerPeriod: number;
  used: number;
  remaining: number;
  // Attempts waiting for a parent and attempts approved, for the "Awaiting approval x2" tags.
  pending: number;
  approved: number;
  // The newest pending attempt, which Undo takes back (ADR 0014), or null when none is pending.
  undoSubmissionId: number | null;
  // The latest attempt: pending (awaiting approval), approved, or rejected with the parent's note.
  // One the kid took back is not counted.
  lastSubmission: {
    status: 'pending' | 'approved' | 'rejected';
    reviewComment: string | null;
    // What the kid wrote when sending it, or null.
    kidComment: string | null;
  } | null;
}

// The answer of GET /api/me/chores and GET /api/admin/kids/:id/chores.
export interface KidChoresResponse {
  chores: KidChore[];
  pendingDates?: string[];
  pendingBonusRequests?: HomeBonusRequest[];
}

// One chore a kid has sent and a parent has not yet decided on, from GET /api/admin/submissions.
// `valueCents` is what approving pays. `submittedAt` is UTC epoch seconds.
export interface PendingSubmission {
  id: number;
  // The occurrence (kid + chore + day/period) this submission belongs to. Optional for older
  // offline-cached responses.
  occurrenceId?: number;
  kidId: number;
  kidName: string;
  choreTitle: string;
  // Selected size/effort tier label for tiered chores, or null (Issue #31).
  tierLabel?: string | null;
  valueCents: number;
  icon: string | null;
  kidComment: string | null;
  submittedAt: number;
  // Name of the parent who sent it for the kid (ADR 0013), or null when the kid sent it.
  submittedByName: string | null;
  // Which day or period the chore is for: a day (2026-11-26), week (2026-W48), month (2026-11)
  // or "adhoc", and the last local day of that period (null for a one-time chore with no date).
  periodKey: string;
  dueOn: string | null;
  // How many submissions for this same occurrence are already approved, and how many are pending.
  approvedCount?: number;
  pendingCount?: number;
  // Server submit times (UTC epoch seconds, oldest first) of already-approved submissions for
  // this same occurrence.
  approvedTimes?: number[];
}

// One thing on a kid's Home screen, from GET /api/me/home (ADR 0016, 0017): a chore waiting for a
// parent, or one a parent approved or turned down in the last 30 days, with the parent's note.
export interface HomeItem {
  id: number;
  status: 'pending' | 'approved' | 'rejected';
  choreTitle: string;
  // Selected size/effort tier label for tiered chores, or null (Issue #31).
  tierLabel?: string | null;
  valueCents: number;
  icon: string | null;
  periodKey: string;
  dueOn: string | null;
  reviewComment: string | null;
  // What the kid wrote when sending it, or null.
  kidComment: string | null;
  // Name of the parent who decided it, or null while pending.
  reviewerName: string | null;
  // When it was sent, or decided once decided. UTC epoch seconds, used to order it among purchases.
  at: number;
}

// One reward purchase on a kid's Home screen, from GET /api/me/home (ADR 0019): waiting for a
// parent, or approved or refused in the last 30 days. A request the kid cancelled is not listed.
export interface HomePurchase {
  id: number;
  rewardId?: number;
  status: 'pending' | 'approved' | 'rejected';
  rewardTitle: string;
  icon: string | null;
  imageVersion?: number | null;
  costCents: number;
  reviewComment: string | null;
  // What the kid wrote when asking, or null.
  kidComment: string | null;
  // Name of the parent who decided it, or null while pending.
  reviewerName: string | null;
  // When it was asked for, or decided once decided. UTC epoch seconds.
  at: number;
}

// One ad-hoc money change on a kid's Home screen, from GET /api/me/home (ADR 0020): a parent added
// money or took some away, in the last 30 days.
export interface HomeAdjustment {
  id: number;
  // Positive added money, negative took money away. Whole cents.
  deltaCents: number;
  reason: string;
  // The parent's optional extra detail, or null.
  note: string | null;
  // Preset category (ADR 0031), or null for legacy/uncategorized rows.
  category?: AdjustmentCategory | null;
  // When it happened. UTC epoch seconds, used to order it among chores and purchases.
  at: number;
}

// One reward request waiting for a parent, from GET /api/admin/home (ADR 0019). `costCents` is
// what approving takes, frozen at request time.
export interface PendingRedemption {
  id: number;
  rewardId?: number;
  kidId: number;
  kidName: string;
  rewardTitle: string;
  icon: string | null;
  imageVersion?: number | null;
  costCents: number;
  kidComment: string | null;
  requestedAt: number;
  // Name of the parent who bought it for the kid (ADR 0013 pattern), or null when the kid asked.
  requestedByName: string | null;
}

// One money transfer on a kid's Home, from GET /api/me/home (ADR 0021). `direction` says whether
// this kid sent it or received it, and `otherName` is the other kid's display name, never more.
// A received transfer is only listed once approved; a cancelled one is not listed at all.
export interface HomeTransfer {
  id: number;
  direction: 'sent' | 'received';
  status: 'pending' | 'approved' | 'rejected';
  otherName: string;
  amountCents: number;
  // What the sender wrote, or null.
  comment: string | null;
  // The parent's note on a decision, or null. Only the sender sees it.
  reviewComment: string | null;
  // Name of the parent who decided it. Only the sender sees it; null otherwise.
  reviewerName: string | null;
  // When it was sent, or decided once decided. UTC epoch seconds.
  at: number;
}

// One ad-hoc bonus request on a kid's Home, from GET /api/me/home: waiting for a parent, or
// approved or refused in the last 30 days. A cancelled request is not listed.
export interface HomeBonusRequest {
  id: number;
  status: 'pending' | 'approved' | 'rejected';
  amountCents: number;
  // What the kid asked for the bonus for (mandatory).
  comment: string;
  // Preset category (ADR 0031), or null for legacy/uncategorized rows.
  category?: BonusRequestCategory | null;
  // The parent's note on a decision, or null.
  reviewComment: string | null;
  // Name of the parent who decided it, or null while pending.
  reviewerName: string | null;
  // When it was requested, or decided once decided. UTC epoch seconds.
  at: number;
}

// One kid a kid may send money to, from GET /api/me/transfer-recipients (ADR 0021).
export interface TransferRecipient {
  id: number;
  displayName: string;
}

// One transfer waiting for a parent, from GET /api/admin/home. It is listed under the sender.
export interface PendingTransfer {
  id: number;
  kidId: number;
  kidName: string;
  toKidName: string;
  amountCents: number;
  comment: string | null;
  requestedAt: number;
}

// One ad-hoc bonus request waiting for a parent, from GET /api/admin/home.
export interface PendingBonusRequest {
  id: number;
  kidId: number;
  kidName: string;
  amountCents: number;
  comment: string;
  category?: BonusRequestCategory | null;
  requestedAt: number;
  // Name of the parent who requested it for the kid (ADR 0022), or null when the kid asked.
  requestedByName: string | null;
}

// One kid on the parent's Home, from GET /api/admin/home: their money, the chores of theirs that
// are waiting for approval, the reward requests waiting for approval, the transfers they sent
// that are waiting for approval and the bonus requests waiting for approval.
export interface HomeKid {
  id: number;
  displayName: string;
  avatarVersion: number | null;
  balanceCents: number;
  savingsCents?: number;
  investingCents?: number;
  pending: PendingSubmission[];
  pendingRedemptions: PendingRedemption[];
  pendingTransfers: PendingTransfer[];
  pendingBonusRequests?: PendingBonusRequest[];
}

export interface BatchApproveItem {
  kind: 'chore' | 'reward' | 'transfer' | 'bonus';
  id: number;
}

export interface BatchApproveResponse {
  ok: true;
  approvedCount: number;
  skippedCount: number;
  earnedCents: number;
  spentCents: number;
  autoSavedCents: number;
  results: {
    kind: BatchApproveItem['kind'];
    id: number;
    ok: boolean;
    reason?: string;
    amountCents?: number;
    autoSavedCents?: number;
  }[];
}

// A reward as the parent's screen sees it, from GET /api/admin/rewards (ADR 0010, ADR 0044).
// Money is whole cents. `dailyLimit` is how many times one kid may buy it per day (enforced in
// Phase 5), or 1 when `oneTime` is true.
export interface Reward {
  id: number;
  title: string;
  description: string;
  priceCents: number;
  dailyLimit: number;
  // True when each assigned kid may buy this reward at most once across all time (ADR 0044).
  oneTime?: boolean;
  // Key of a Carbon icon (see icons.ts), or null for none.
  icon: string | null;
  // Version timestamp of the attached reward photo, or null when using an icon (ADR 0044).
  imageVersion?: number | null;
  // Key of the sound played when a kid buys it (see sounds.ts), or null for none. Parent-set.
  sound: string | null;
  kids: { id: number; name: string }[];
  // For one-time rewards: active kids who have requested or purchased it.
  purchasedBy?: { kidId: number; name: string; status: 'pending' | 'approved' }[];
}

// One kid's shop switch, from GET /api/admin/rewards (ADR 0011). A closed shop stays visible to
// that kid but cannot be bought from.
export interface KidShop {
  kidId: number;
  name: string;
  enabled: boolean;
}

// One reward on a kid's shop screen, from GET /api/me/rewards. It has no kid list or sibling
// purchase status, so a kid never learns what a sibling may buy or has bought.
export type KidReward = Omit<Reward, 'kids' | 'purchasedBy'>;

// The whole answer of GET /api/me/rewards (and the parent preview of it). Besides the rewards it
// says whether the shop is open, how much the kid can spend right now (balance minus money held by
// waiting requests, which is reservedCents) and, for the day asked for (?date=, ADR 0022), which
// purchases still wait for a parent, oldest first (ADR 0019), and how many of each reward a parent
// already approved.
export interface KidShopResponse {
  rewards: KidReward[];
  shopEnabled: boolean;
  availableCents: number;
  reservedCents: number;
  // `kidComment` is what the kid wrote when asking, or null.
  pending: { id: number; rewardId: number; kidComment: string | null }[];
  // `notes` has one entry per approved purchase, oldest first: the kid's note and the parent's.
  bought: {
    rewardId: number;
    count: number;
    notes: { kidComment: string | null; reviewComment: string | null }[];
  }[];
  // Dates in the lookback window with pending reward requests waiting for approval.
  pendingDates?: string[];
}

/** Batch-approves up to 50 pending items on Parent Home (#27). */
export function batchApproveReview(items: BatchApproveItem[]): Promise<BatchApproveResponse> {
  return api<BatchApproveResponse>('POST', '/api/admin/review/batch-approve', { items });
}

/** Loads the sign-in mode (email OTP vs. demo personas) without caching under a user. */
export function getAuthMode(): Promise<AuthModeResponse> {
  return send<AuthModeResponse>('GET', '/api/auth/mode');
}
