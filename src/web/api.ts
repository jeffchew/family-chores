// Small fetch helper and response types for the Worker API. Permanent.
// Why it exists: every view talks to /api/* the same way (JSON in, JSON out, same-origin cookie),
// so the plumbing and the error shape live in one place instead of being repeated in each view.
// It is also where reads fall back to the copy saved on the device when there is no signal
// (spec section 6, ADR 0023), so no view needs to know about offline.
// Run by: the browser, imported by the views in src/web.

import type { AdjustmentCategory, BonusRequestCategory, ChoreCategory } from './categories';
import type { Cadence } from './format';
import { isRetryableStatus } from './offlineQueue';
import { readKey, readThrough } from './offlineReads';
import { readStore } from './offlineStore';
import type { AutoSaveConfig } from './savings';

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

/**
 * Thrown for any non-2xx answer. `status` is the HTTP status and `code` is the short machine
 * string the Worker sends in `{ error }` (for example `too_many_requests`), so views can show
 * a specific message without parsing text.
 */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
  ) {
    super(`${status} ${code}`);
  }
}

// Who is signed in, for filing saved answers under the right person. Set by App.tsx the moment
// it knows, and cleared on sign-out. Not React state: api() is called outside components.
let currentUserId: number | null = null;
// Bumped whenever the active session changes (sign-in, sign-out or 401 reset), so an in-flight
// GET from a previous session cannot write back into IndexedDB or flip `servedFromCache`.
let sessionEpoch = 0;

/**
 * Tells the saved-answers cache whose answers these are. Pass null when signed out, which also
 * clears `servedFromCache` and bumps the session epoch to invalidate in-flight reads.
 */
export function setCurrentUser(id: number | null): void {
  if (id !== currentUserId || id === null) sessionEpoch += 1;
  currentUserId = id;
  if (id === null) setServedFromCache(false);
}

/** Who the cache currently files answers under, or null when nobody is signed in. */
export function getCurrentUserId(): number | null {
  return currentUserId;
}

/** Current session generation, bumped on sign-in, sign-out and 401 reset. */
export function getSessionEpoch(): number {
  return sessionEpoch;
}

// True while the last GET was answered from the device instead of the Worker. Drives the offline
// notice. Any answer from the Worker turns it off again.
let servedFromCache = false;
const cacheListeners = new Set<() => void>();

/** Whether the screen is showing saved answers right now. */
export function isServedFromCache(): boolean {
  return servedFromCache;
}

/** Calls `listener` whenever that changes. Returns the way to stop. */
export function onServedFromCacheChange(listener: () => void): () => void {
  cacheListeners.add(listener);
  return () => cacheListeners.delete(listener);
}

// Records where the last answer came from and tells the listeners when it changed.
function setServedFromCache(value: boolean): void {
  if (servedFromCache === value) return;
  servedFromCache = value;
  cacheListeners.forEach((l) => l());
}

/**
 * True when fetch itself failed to reach the Worker (no signal or timed out), as opposed to
 * receiving an HTTP response. Used to decide when a kid's chore submit should queue offline on
 * the device.
 */
export function isNetworkError(e: unknown): boolean {
  return (
    e instanceof TypeError ||
    // A request that waited too long (READ_TIMEOUT_MS / SUBMIT_TIMEOUT_MS) is given up on the same way.
    (e instanceof DOMException && (e.name === 'TimeoutError' || e.name === 'AbortError'))
  );
}

/**
 * True when an error means "the Worker could not be reached": fetch gives a TypeError with no
 * signal, a request timed out, or a 5xx means the Worker or its database is having a bad moment.
 * A 4xx is a real answer (signed out, not found) and must never be replaced by an old copy.
 */
export function isOutage(e: unknown): boolean {
  return isNetworkError(e) || (e instanceof ApiError && e.status >= 500);
}

/**
 * True when an error is a definite 4xx refusal from the Worker rather than a network outage or
 * transient status (5xx, 408 timeout, 429 rate limit). Idempotent write callers only clear a
 * stored `clientId` when this is true: on a network failure or transient error the Worker may have
 * committed before failing (or asked to retry later), so keeping the same `clientId` lets a retry
 * replay safely instead of creating a duplicate write.
 */
export function isDefiniteRefusal(e: unknown): boolean {
  return e instanceof ApiError && !isRetryableStatus(e.status);
}

// How long a read waits for the Worker before the saved copy is used instead. A phone that has
// just lost signal can leave a request waiting for a minute or more, and the screen would hang.
// Writes are not given a limit by default: a slow send is better than a tap reported as failed
// when it worked. Idempotent chore submits that can queue offline pass SUBMIT_TIMEOUT_MS so a
// blackholed connection queues cleanly instead of hanging indefinitely.
const READ_TIMEOUT_MS = 8000;
export const SUBMIT_TIMEOUT_MS = 8000;

export interface ApiOptions {
  timeoutMs?: number;
}

/**
 * Calls the API and returns the parsed JSON. Cookies go with same-origin requests by default,
 * and the browser adds the Origin header on POST, PATCH and DELETE, which the Worker checks
 * (requireSameOrigin), so nothing extra is needed here.
 * A GET is saved on the device, and when the Worker cannot be reached the last saved answer for
 * that person is returned instead. Writes are never saved or faked.
 */
export async function api<T>(
  method: string,
  path: string,
  body?: unknown,
  options?: ApiOptions,
): Promise<T> {
  if (method !== 'GET') return send<T>(method, path, body, options?.timeoutMs);
  const epoch = sessionEpoch;
  const isCurrent = () => sessionEpoch === epoch;
  const { value, fromCache } = await readThrough(
    readStore,
    readKey(currentUserId, path),
    () => send<T>(method, path, body, options?.timeoutMs),
    isOutage,
    isCurrent,
  );
  if (isCurrent()) setServedFromCache(fromCache);
  return value;
}

/**
 * Where a profile image is fetched from, or null when the person has none (ADR 0026).
 * `own` is the signed-in person's picture; anyone else's goes through the parent-only route.
 * The id and version are in the URL so a changed picture is a new URL (the Worker lets each
 * one be kept for a year), and so the service worker's saved copy never mixes up two people.
 */
export function avatarUrl(
  person: { id: number; avatarVersion: number | null },
  own: boolean,
  profile = false,
): string | null {
  if (person.avatarVersion === null) return null;
  const base = own
    ? '/api/me/avatar'
    : profile
      ? `/api/profiles/${person.id}/avatar`
      : `/api/admin/people/${person.id}/avatar`;
  return `${base}?u=${person.id}&v=${person.avatarVersion}`;
}

/**
 * Sends a cropped image as the raw body of a PUT (not JSON, so api() cannot do it).
 * Resolves with the new avatarVersion.
 */
export async function uploadAvatar(path: string, image: Blob): Promise<number> {
  const res = await fetch(path, {
    method: 'PUT',
    headers: { 'Content-Type': image.type },
    body: image,
  });
  const data: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const code =
      typeof data === 'object' && data !== null && 'error' in data ? String(data.error) : 'unknown';
    throw new ApiError(res.status, code);
  }
  return (data as { avatarVersion: number }).avatarVersion;
}

/**
 * Where a reward's photo is fetched from, or null when it has none (ADR 0044). The URL carries
 * `?v=<imageVersion>` so replacements bust private and service-worker caches immediately.
 */
export function rewardImageUrl(
  rewardId: number,
  imageVersion: number | null | undefined,
): string | null {
  if (imageVersion === null || imageVersion === undefined) return null;
  return `/api/me/rewards/${rewardId}/image?v=${imageVersion}`;
}

/**
 * Uploads a compressed reward photo as raw binary bytes (PUT /api/admin/rewards/:id/image).
 * Resolves with the new imageVersion.
 */
export async function uploadRewardImage(rewardId: number, image: Blob): Promise<number> {
  const res = await fetch(`/api/admin/rewards/${rewardId}/image`, {
    method: 'PUT',
    headers: { 'Content-Type': image.type },
    body: image,
  });
  const data: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const code =
      typeof data === 'object' && data !== null && 'error' in data ? String(data.error) : 'unknown';
    throw new ApiError(res.status, code);
  }
  return (data as { imageVersion: number }).imageVersion;
}

/** Removes a reward's photo so it reverts to its Carbon icon. */
export async function deleteRewardImage(rewardId: number): Promise<void> {
  await api('DELETE', `/api/admin/rewards/${rewardId}/image`);
}

// One turn of conversation sent to POST /api/me/chat (read-only Gemini assistant).
export interface ChatTurn {
  role: 'user' | 'model';
  text: string;
}

export interface SendChatOptions {
  signal?: AbortSignal;
  conversationId?: string;
  usedStarter?: boolean;
}

/**
 * Sends a read-only conversation turn to the Worker's Gemini assistant endpoint. Supports an
 * optional AbortSignal so Carbon AI Chat can cancel a timed-out request cleanly, plus optional
 * conversation metadata used for kid Chat insights (ADR 0030).
 */
export async function sendChatMessage(
  messages: ChatTurn[],
  options?: AbortSignal | SendChatOptions,
): Promise<{ reply: string }> {
  const opts: SendChatOptions =
    options instanceof AbortSignal ? { signal: options } : (options ?? {});
  const payload: Record<string, unknown> = { messages };
  if (opts.conversationId) payload.conversationId = opts.conversationId;
  if (opts.usedStarter !== undefined) payload.usedStarter = opts.usedStarter;

  const res = await fetch('/api/me/chat', {
    method: 'POST',
    signal: opts.signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const code =
      typeof data === 'object' && data !== null && 'error' in data ? String(data.error) : 'unknown';
    throw new ApiError(res.status, code);
  }
  return data as { reply: string };
}

export type ChatTopic = 'chores' | 'balance' | 'rewards' | 'transfers' | 'bonuses' | 'general';
export type ChatInsightsRange = '7' | '30' | '90' | 'all';

export interface ChatInsightsKidStat {
  kidId: number;
  displayName: string;
  avatarVersion: number | null;
  messages: number;
  conversations: number;
  lastActiveAt: number | null;
}

export interface ChatInsightsPeriodBucket {
  period: string;
  total: number;
  byKid: Record<string, number>;
}

export interface ChatInsightsSummary {
  range: ChatInsightsRange;
  granularity: 'day' | 'week';
  truncated: boolean;
  totals: {
    messages: number;
    conversations: number;
    activeDays: number;
    starterCount: number;
    customCount: number;
    errorCount: number;
    rateLimitedCount: number;
    avgTurnsPerConversation: number;
  };
  byKid: ChatInsightsKidStat[];
  byPeriod: ChatInsightsPeriodBucket[];
  byTopic: { topic: ChatTopic; count: number }[];
  heatmap: { weekday: number; slot: number; count: number }[];
  conversationDepth: {
    singleTurn: number;
    short: number;
    deep: number;
  };
}

export interface ChatLogItem {
  id: number;
  kidId: number;
  kidName: string;
  conversationId: string;
  turnIndex: number;
  promptText: string;
  replyText: string | null;
  usedStarter: boolean;
  toolsUsed: string[];
  topic: ChatTopic;
  status: 'ok' | 'rate_limited' | 'error';
  toolRounds: number;
  latencyMs: number | null;
  localDay: string;
  createdAt: number;
}

export interface ChatLogsResponse {
  total: number;
  items: ChatLogItem[];
}

export interface ChatDigestResponse {
  summary: string;
  promptCount: number;
  truncated: boolean;
}

/** Loads parent-only kid chat summary metrics and chart datasets (online-only). */
export function getChatInsightsSummary(params: {
  days: ChatInsightsRange;
  kidId?: number;
}): Promise<ChatInsightsSummary> {
  const qs = new URLSearchParams({ days: params.days });
  if (params.kidId !== undefined) qs.set('kidId', String(params.kidId));
  return send<ChatInsightsSummary>('GET', `/api/admin/chat-insights/summary?${qs.toString()}`);
}

/** Loads paginated kid chat questions and replies for parents (online-only). */
export function getChatInsightsLogs(params: {
  days: ChatInsightsRange;
  kidId?: number;
  topic?: ChatTopic;
  limit: number;
  offset: number;
}): Promise<ChatLogsResponse> {
  const qs = new URLSearchParams({
    days: params.days,
    limit: String(params.limit),
    offset: String(params.offset),
  });
  if (params.kidId !== undefined) qs.set('kidId', String(params.kidId));
  if (params.topic !== undefined) qs.set('topic', params.topic);
  return send<ChatLogsResponse>('GET', `/api/admin/chat-insights/logs?${qs.toString()}`);
}

/** Requests an on-demand Gemini theme summary for the selected window (parent-only). */
export function generateChatDigest(body: {
  days: ChatInsightsRange;
  kidId?: number;
}): Promise<ChatDigestResponse> {
  return send<ChatDigestResponse>('POST', '/api/admin/chat-insights/digest', body);
}

/** Prunes kid chat logs older than `olderThanDays` days (parent-only). */
export function pruneChatLogs(olderThanDays: number): Promise<{ deleted: number }> {
  return send<{ deleted: number }>(
    'DELETE',
    `/api/admin/chat-insights/logs?olderThanDays=${encodeURIComponent(String(olderThanDays))}`,
  );
}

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

// --- Kid Savings & Time Vault CDs (ADR 0034, ADR 0035) ---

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

/** Batch-approves up to 50 pending items on Parent Home (#27). */
export function batchApproveReview(items: BatchApproveItem[]): Promise<BatchApproveResponse> {
  return api<BatchApproveResponse>('POST', '/api/admin/review/batch-approve', { items });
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

// --- Weekly habits, per-chore achievement badges, and countdown challenges (ADR 0036) ---

export type ChoreBadgeMetric = 'day_streak' | 'total_completions' | 'weekly_streak';

export interface ChoreBadgeRecord {
  id: number;
  templateId: number;
  choreTitle: string;
  choreIcon: string | null;
  choreWeeklyTargetDays: number | null;
  choreTiers?: ChoreTier[] | null;
  title: string;
  profileTitle?: string;
  description: string;
  seasonLabel: string;
  metric: ChoreBadgeMetric;
  threshold: number;
  bonusCents: number;
  icon: string | null;
  qualifyingTiers?: string[] | null;
  startsOn: string;
  endsOn: string | null;
  archived: boolean;
  createdAt: number;
}

export interface CountdownChallengeRecord {
  id: number;
  title: string;
  profileTitle?: string;
  description: string;
  seasonLabel?: string;
  startsOn: string;
  endsOn: string;
  targetCount: number;
  bonusCents: number;
  icon: string | null;
  archived: boolean;
  createdAt: number;
  choreIds: number[];
  choreTitles: string[];
}

export interface ClaimableHabitWeek {
  weekStart: string;
  weekEnd: string;
  completedDays: number;
  targetDays: number;
  bonusCents: number;
}

export interface KidWeeklyHabitView {
  templateId: number;
  choreTitle: string;
  choreIcon: string | null;
  streakTheme?: StreakTheme | null;
  weeklyTargetDays: number;
  weeklyBonusCents: number;
  habitStartedOn: string;
  thisWeekStart: string;
  thisWeekEnd: string;
  thisWeekCompletedDays: number;
  thisWeekDays: boolean[];
  currentWeekStreak: number;
  bestWeekStreak: number;
  currentDayStreak: number;
  claimableWeeks: ClaimableHabitWeek[];
}

export interface ClaimableHabitMonth {
  monthKey: string;
  completedWeeks: number;
  targetWeeks: number;
  totalWeeks: number;
  bonusCents: number;
}

export interface KidMonthlyHabitView {
  templateId: number;
  choreTitle: string;
  choreIcon: string | null;
  streakTheme?: StreakTheme | null;
  monthlyTargetWeeks: MonthlyTargetWeeks;
  monthlyBonusCents: number;
  habitStartedOn: string;
  thisMonthKey: string;
  thisMonthTotalWeeks: number;
  thisMonthTargetWeeks: number;
  thisMonthCompletedWeeks: number;
  thisMonthWeeks: boolean[];
  thisMonthCurrentWeekIndex: number;
  currentMonthStreak: number;
  bestMonthStreak: number;
  claimableMonths: ClaimableHabitMonth[];
}

export interface KidChoreBadgeView {
  id: number;
  templateId: number;
  choreTitle: string;
  title: string;
  profileTitle?: string;
  description: string;
  seasonLabel: string;
  metric: ChoreBadgeMetric;
  threshold: number;
  progress: number;
  bonusCents: number;
  icon: string | null;
  qualifyingTiers?: string[] | null;
  startsOn: string;
  endsOn: string | null;
  status: 'in_progress' | 'claimable' | 'claimed';
  claimedAt: number | null;
  claimedBonusCents: number | null;
}

export interface KidCountdownChallengeView {
  id: number;
  title: string;
  profileTitle?: string | null;
  description: string;
  seasonLabel?: string;
  startsOn: string;
  endsOn: string;
  daysLeft: number;
  targetCount: number;
  completedCount: number;
  bonusCents: number;
  icon: string | null;
  choreIds: number[];
  choreTitles: string[];
  status: 'upcoming' | 'active' | 'claimable' | 'claimed' | 'ended';
  claimedAt: number | null;
  claimedBonusCents: number | null;
}

export interface KidAchievementsSummary {
  today: string;
  currentWeekStart: string;
  currentWeekEnd: string;
  habits: KidWeeklyHabitView[];
  monthlyHabits?: KidMonthlyHabitView[];
  badges: KidChoreBadgeView[];
  challenges: KidCountdownChallengeView[];
  readyToClaimCount: number;
  readyToClaimCents: number;
  totalEarnedCount: number;
  totalEarnedBonusCents: number;
}

export interface ParentKidAchievementsOverview {
  kidId: number;
  displayName: string;
  avatarVersion: number | null;
  habits: KidWeeklyHabitView[];
  monthlyHabits?: KidMonthlyHabitView[];
  badges: KidChoreBadgeView[];
  challenges: KidCountdownChallengeView[];
  readyToClaimCount: number;
  readyToClaimCents: number;
  earnedBadgesCount: number;
  earnedChallengesCount: number;
  claimedHabitWeeksCount: number;
  totalPaidBonusCents: number;
}

export interface ParentAchievementsInsights {
  today: string;
  currentWeekStart: string;
  currentWeekEnd: string;
  kids: ParentKidAchievementsOverview[];
  totals: {
    activeHabitsCount: number;
    activeChallengesCount: number;
    activeBadgesCount: number;
    totalEarnedBadges: number;
    totalPaidBonusCents: number;
  };
}

export interface ClaimAchievementResponse {
  ok: true;
  alreadyClaimed: boolean;
  bonusCents: number;
  balanceCents: number;
}

/** Loads a kid's weekly habits, per-chore achievement badges, and countdown challenges. */
export function getKidAchievements(previewKidId?: number): Promise<KidAchievementsSummary> {
  const path =
    previewKidId !== undefined
      ? `/api/admin/kids/${previewKidId}/achievements`
      : '/api/me/achievements';
  return api<KidAchievementsSummary>('GET', path);
}

/** Claims a completed weekly habit bonus (supports View as kid preview). */
export function claimHabitWeek(params: {
  templateId: number;
  weekStart: string;
  previewKidId?: number;
}): Promise<ClaimAchievementResponse> {
  const path =
    params.previewKidId !== undefined
      ? `/api/admin/kids/${params.previewKidId}/achievements/claim-habit-week`
      : '/api/me/achievements/claim-habit-week';
  return api<ClaimAchievementResponse>('POST', path, {
    templateId: params.templateId,
    weekStart: params.weekStart,
  });
}

/** Claims a completed monthly streak bonus (supports View as kid preview). */
export function claimHabitMonth(params: {
  templateId: number;
  monthKey: string;
  previewKidId?: number;
}): Promise<ClaimAchievementResponse> {
  const path =
    params.previewKidId !== undefined
      ? `/api/admin/kids/${params.previewKidId}/achievements/claim-habit-month`
      : '/api/me/achievements/claim-habit-month';
  return api<ClaimAchievementResponse>('POST', path, {
    templateId: params.templateId,
    monthKey: params.monthKey,
  });
}

/** Claims an unlocked per-chore achievement badge (supports View as kid preview). */
export function claimChoreBadge(
  badgeId: number,
  previewKidId?: number,
): Promise<ClaimAchievementResponse> {
  const path =
    previewKidId !== undefined
      ? `/api/admin/kids/${previewKidId}/achievements/claim-badge/${badgeId}`
      : `/api/me/achievements/claim-badge/${badgeId}`;
  return api<ClaimAchievementResponse>('POST', path);
}

/** Claims a completed countdown challenge (supports View as kid preview). */
export function claimCountdownChallenge(
  challengeId: number,
  previewKidId?: number,
): Promise<ClaimAchievementResponse> {
  const path =
    previewKidId !== undefined
      ? `/api/admin/kids/${previewKidId}/achievements/claim-challenge/${challengeId}`
      : `/api/me/achievements/claim-challenge/${challengeId}`;
  return api<ClaimAchievementResponse>('POST', path);
}

/** Loads Parent Insights -> Habits & badges overview across all active kids. */
export function getParentAchievementsInsights(): Promise<ParentAchievementsInsights> {
  return api<ParentAchievementsInsights>('GET', '/api/admin/insights/achievements');
}

// --- Kid Savings Goals (ADR 0041) ---

export type GoalKind = 'amount' | 'reward';
export type GoalStatus = 'active' | 'completed' | 'cancelled';
export type GoalPurchase = 'none' | 'pending' | 'approved';
export type GoalForecastStatus = 'reached' | 'ahead' | 'on_track' | 'behind';
export type GoalConfidence = 'low' | 'normal';

export interface GoalReward {
  id: number;
  title: string;
  priceCents: number;
  icon: string | null;
  imageVersion?: number | null;
  oneTime?: boolean;
  offered: boolean;
}

export interface KidGoal {
  id: number;
  kind: GoalKind;
  title: string;
  targetCents: number;
  targetDate: string;
  createdAt: number;
  createdBy: number;
  reached: boolean;
  readyToBuy: boolean;
  purchase: GoalPurchase;
  reward: GoalReward | null;
}

export interface GoalHistoryEntry {
  id: number;
  kind: GoalKind;
  title: string;
  targetCents: number;
  targetDate: string;
  status: 'completed' | 'cancelled';
  createdAt: number;
  resolvedAt: number | null;
}

export interface PlannerSeriesPoint {
  day: number;
  date: string;
  countedCents: number;
}

export interface PlannerMaturityMarker {
  date: string;
  principalCents: number;
  bonusCents: number;
}

export interface PlannerProjection {
  reachedDay: number | null;
  projectedDate: string | null;
  series: PlannerSeriesPoint[];
  maturities: PlannerMaturityMarker[];
  countedAtTargetCents: number;
  overBudgetCents: number;
}

export interface GoalForecastResponse {
  status: GoalForecastStatus;
  confidence: GoalConfidence;
  expected: PlannerProjection;
  slow: PlannerProjection;
  noGrowth: PlannerProjection;
  gapCents: number;
  weeklyNeededCents: number | null;
  overBudgetCents: number;
  vaultMaturesAfterTarget: boolean;
}

export interface PlannerVault {
  maturesOn: string;
  principalCents: number;
  payoutCents: number;
}

export interface PlannerPlan {
  savingsCents: number;
  vaultCents: number;
  vaultTermDays: 14 | 30 | 90;
  extraChoresPerWeek: number;
  spendingCents: number;
}

export interface GoalChoreHeadroom {
  /** Display title of the chore template. */
  title: string;
  /** Payout per completion. */
  valueCents: number;
  /** Max completions per period (e.g. 5 means up to 5 per week). */
  maxPerPeriod: number;
}

export interface GoalPlannerInputs {
  todayYmd: string;
  targetCents: number;
  targetDate: string;
  savingsCents: number;
  vaults: PlannerVault[];
  incomeCents: number;
  slowIncomeCents: number;
  choreValueCents: number;
  activeWeeks: number;
  baselinePlan: PlannerPlan;
  /** Repeatable assigned chores with more than 1 completion per period (lever data). */
  choreHeadroom: GoalChoreHeadroom[];
  /**
   * Top spending items from the last 8 weeks, by total spent descending. Used by the
   * "spend less on a reward" lever. Only reward-kind spending is included.
   */
  spendingBreakdown: Array<{ title: string; weeklyMedianCents: number }>;
}

export interface KidGoalPayload {
  goal: KidGoal | null;
  savingsCents: number;
  vaultsCents: number;
  countedCents: number;
  availableCents: number;
  recent: GoalHistoryEntry[];
  plannerInputs: GoalPlannerInputs | null;
  forecast: GoalForecastResponse | null;
  serverNow: number;
  today: string;
}

function goalBasePath(previewKidId?: number): string {
  return previewKidId !== undefined ? `/api/admin/kids/${previewKidId}/goal` : '/api/me/goal';
}

/**
 * Loads the kid's active goal, counted balance, planner inputs, baseline forecast, and history.
 * With no goal, `plannerInputs` is still set so the Set a goal dialog can suggest a date.
 */
export function getKidGoal(previewKidId?: number): Promise<KidGoalPayload> {
  return api<KidGoalPayload>('GET', goalBasePath(previewKidId));
}

/** Loads the kid's own shop (the rewards offered to them) for the reward picker in the goal dialog. */
export function getKidRewards(previewKidId?: number): Promise<KidShopResponse> {
  return api<KidShopResponse>(
    'GET',
    previewKidId !== undefined ? `/api/admin/kids/${previewKidId}/rewards` : '/api/me/rewards',
  );
}

/** Creates a new savings goal. */
export function createGoal(
  body:
    | { kind: 'amount'; title?: string; targetCents: number; targetDate: string; clientId: string }
    | { kind: 'reward'; rewardId: number; targetDate: string; clientId: string },
  previewKidId?: number,
): Promise<{ id: number; replay: boolean }> {
  return api<{ id: number; replay: boolean }>('POST', goalBasePath(previewKidId), body);
}

/** Updates the active goal's title, target, or date (amount goal) or date only (reward goal). */
export function updateGoal(
  goalId: number,
  body: { title?: string; targetCents?: number; targetDate?: string },
  previewKidId?: number,
): Promise<{ ok: true }> {
  const base = goalBasePath(previewKidId);
  return api<{ ok: true }>('PATCH', `${base}/${goalId}`, body);
}

/** Completes the active goal (the Celebrate / Done tap). */
export function completeGoal(goalId: number, previewKidId?: number): Promise<{ ok: true }> {
  const base = goalBasePath(previewKidId);
  return api<{ ok: true }>('POST', `${base}/${goalId}/complete`);
}

/** Cancels the active goal. */
export function cancelGoal(goalId: number, previewKidId?: number): Promise<{ ok: true }> {
  const base = goalBasePath(previewKidId);
  return api<{ ok: true }>('POST', `${base}/${goalId}/cancel`);
}

// The weekly goal card on kid Home (ADR 0041 section 5a). The Worker picks exactly one state.
export type GoalNudgeState =
  | 'bought'
  | 'waiting_parent'
  | 'reached'
  | 'ready_to_buy'
  | 'waiting_vault'
  | 'too_big'
  | 'on_pace'
  | 'save_more'
  | 'no_spendable';

export interface GoalNudgeExtra {
  cents: number;
  daysSooner: number;
  interestCents: number;
}

export interface GoalNudge {
  state: GoalNudgeState;
  goalId: number;
  goalKind: GoalKind;
  goalTitle: string;
  rewardId?: number | null;
  rewardIcon?: string | null;
  rewardImageVersion?: number | null;
  rewardOneTime?: boolean;
  targetCents: number;
  targetDate: string;
  weeklyNeededCents: number | null;
  addedThisWeekCents: number;
  leftToSaveCents: number;
  availableCents: number;
  suggestedDepositCents: number;
  suggestedWithdrawCents: number;
  vaultMaturesOn: string | null;
  extra: GoalNudgeExtra | null;
  earlyEstimate: boolean;
}

export type GoalNudgeResponse = { state: 'none' } | GoalNudge;

/** Loads the Home card for the kid's active goal, or `{ state: 'none' }`. Read-only. */
export function getGoalNudge(previewKidId?: number): Promise<GoalNudgeResponse> {
  return api<GoalNudgeResponse>('GET', `${goalBasePath(previewKidId)}/nudge`);
}

// --- Kid profiles and seasonal badge showcase (ADR 0046) ---

export type ProfileBadgeKind = 'badge' | 'challenge';

export interface HouseholdProfileSummary {
  id: number;
  displayName: string;
  avatarVersion: number | null;
  featuredTitle: string | null;
  totalEarnedBadges: number;
}

export interface ProfileBadgeItem {
  key: string;
  kind: ProfileBadgeKind;
  id: number;
  title: string;
  profileTitle: string | null;
  milestoneText?: string;
  description: string;
  icon: string | null;
  seasonLabel: string;
  endsOn: string | null;
  earnedAt: number;
}

export interface ProfileSeasonGroup {
  seasonKey: string;
  seasonLabel: string;
  badges: ProfileBadgeItem[];
}

export interface KidProfileStats {
  totalBadgesEarned: number;
  allTimeChoresCompleted: number;
  bestDailyStreak: number;
  currentDailyStreak: number;
  streakMilestonesHit: number;
  goalsCompleted: number;
  vaultsMatured: number;
  seasonsCount: number;
}

export interface KidProfilePayload {
  kid: {
    id: number;
    displayName: string;
    avatarVersion: number | null;
    memberSince: number;
    featuredBadgeKey: string | null;
    featuredTitle: string | null;
    pinnedBadges: ProfileBadgeItem[];
  };
  stats: KidProfileStats;
  seasons: ProfileSeasonGroup[];
}

/** Lists active kids in the household with their public badge showcase summary. */
export function getHouseholdProfiles(): Promise<{ profiles: HouseholdProfileSummary[] }> {
  return send<{ profiles: HouseholdProfileSummary[] }>('GET', '/api/profiles');
}

/** Loads one active kid's money-free profile and seasonal badge showcase. */
export function getKidProfile(kidId: number): Promise<KidProfilePayload> {
  return send<KidProfilePayload>('GET', `/api/profiles/${kidId}`);
}

/** Saves a kid's equipped title and pinned favorite badges (own profile or View-as-kid). */
export function updateKidProfile(params: {
  featuredBadgeKey: string | null;
  pinnedBadgeKeys: string[];
  previewKidId?: number;
}): Promise<{ ok: true; featuredBadgeKey: string | null; pinnedBadgeKeys: string[] }> {
  const path =
    params.previewKidId !== undefined
      ? `/api/admin/kids/${params.previewKidId}/profile`
      : '/api/me/profile';
  return send('PATCH', path, {
    featuredBadgeKey: params.featuredBadgeKey,
    pinnedBadgeKeys: params.pinnedBadgeKeys,
  });
}

/** Loads the sign-in mode (email OTP vs. demo personas) without caching under a user. */
export function getAuthMode(): Promise<AuthModeResponse> {
  return send<AuthModeResponse>('GET', '/api/auth/mode');
}

// The plain request, with no saving. Split out so readThrough can wrap just the GET.
async function send<T>(
  method: string,
  path: string,
  body?: unknown,
  timeoutMs?: number,
): Promise<T> {
  const effectiveTimeout = timeoutMs ?? (method === 'GET' ? READ_TIMEOUT_MS : undefined);
  const res = await fetch(path, {
    method,
    signal: effectiveTimeout !== undefined ? AbortSignal.timeout(effectiveTimeout) : undefined,
    headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  // Error bodies are `{ error }`. A non-JSON body (a proxy error page, say) falls back to 'unknown'.
  const data: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const code =
      typeof data === 'object' && data !== null && 'error' in data ? String(data.error) : 'unknown';
    throw new ApiError(res.status, code);
  }
  return data as T;
}
