// Read-only repository queries for the Gemini household assistant. Permanent.
//
// Why a dedicated repository: ADR 0003 requires all SQL to live in src/worker/repositories and
// enforces sibling isolation on the server. Every function here takes the signed-in `Actor` and
// scopes every query directly from `actor.role` and `actor.id`: a kid can only ever read their own
// data (plus the other kid's display name on transfers involving them, matching ADR 0021), while a
// parent can query across the household.
//
// Free-tier budget (ADR 0002): every query runs against existing kid-scoped indexes with explicit
// row limits so a chat question can never trigger a full table scan or blow the daily D1 budget.
import type { Actor, Role } from '../actor';
import { formatChoreTitleWithTier } from '../domain/choreTiers';
import { isInvestmentPrincipalRefType } from '../domain/investments';
import { getTimeZone, localDate } from '../domain/recurrence';
import { isSavingsPointTransferRefType, SAVINGS_INTEREST_CAP_CENTS } from '../domain/savings';
import { getInvestingTotalsByKid } from './investments';
import { evaluateKidSavings, SAVINGS_FAST_PATH_LIMIT, type RawSavingsRow } from './savings';

// Hard ceilings so an open-ended question cannot pull thousands of rows into the Worker or prompt.
const DEFAULT_LIMIT = 50;
const MAX_LIMIT = 100;
const MAX_SCAN_ROWS_PER_KID = 500;

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

/** Parses a YYYY-MM-DD string into numeric [year, month, day] parts, or null if invalid. */
function parseDateParts(day: string): [number, number, number] | null {
  const match = DATE_RE.exec(day);
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

/** Clamps a caller-supplied row limit into [1, MAX_LIMIT]. */
function clampLimit(raw: number | undefined): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return DEFAULT_LIMIT;
  return Math.max(1, Math.min(MAX_LIMIT, Math.trunc(raw)));
}

/**
 * Formats a UTC epoch-second timestamp as a local YYYY-MM-DD date in America/New_York, so tool
 * outputs match how the household thinks about calendar days.
 */
function formatLocalDate(epochSeconds: number | null): string | null {
  if (epochSeconds === null) return null;
  return localDate(new Date(epochSeconds * 1000));
}

/**
 * Turns a local household calendar day (YYYY-MM-DD) into the exact UTC epoch second at
 * local midnight (start of that day), handling DST transitions cleanly.
 */
const dayStartFormatters = new Map<string, Intl.DateTimeFormat>();

function dayStartFormatterFor(tz: string): Intl.DateTimeFormat {
  let fmt = dayStartFormatters.get(tz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hourCycle: 'h23',
    });
    dayStartFormatters.set(tz, fmt);
  }
  return fmt;
}

export function nyDayStartEpoch(day: string, tz: string = getTimeZone()): number | null {
  const parsed = parseDateParts(day);
  if (!parsed) return null;
  const [y, m, d] = parsed;
  const formatter = dayStartFormatterFor(tz);
  // Start from UTC midnight of the same calendar date and adjust by the local offset at that instant.
  // Re-checking once after the shift handles spring-forward / fall-back mornings accurately.
  let guessMs = Date.UTC(y, m - 1, d, 0, 0, 0);
  for (let i = 0; i < 2; i += 1) {
    const parts = formatter.formatToParts(new Date(guessMs));
    const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
    // Normalize hour 24 -> 0 so an ICU build that emits "24" for midnight can never shift
    // the second pass back by 24 hours into the previous day.
    const localAsUtc = Date.UTC(
      get('year'),
      get('month') - 1,
      get('day'),
      get('hour') % 24,
      get('minute'),
      get('second'),
    );
    const wantedAsUtc = Date.UTC(y, m - 1, d, 0, 0, 0);
    const diffMs = wantedAsUtc - localAsUtc;
    if (diffMs === 0) break;
    guessMs += diffMs;
  }
  return Math.floor(guessMs / 1000);
}

/**
 * Computes an inclusive [startEpoch, endEpoch) window in UTC seconds from optional YYYY-MM-DD
 * local bounds. `toDate` is inclusive (extends through 23:59:59 local time).
 */
function dateWindow(
  fromDate?: string,
  toDate?: string,
): { startEpoch: number | null; endEpoch: number | null } {
  const startEpoch = fromDate ? nyDayStartEpoch(fromDate) : null;
  let endEpoch: number | null = null;
  const toParts = toDate ? parseDateParts(toDate) : null;
  if (toParts) {
    const [y, m, d] = toParts;
    const nextDay = new Date(Date.UTC(y, m - 1, d + 1)).toISOString().slice(0, 10);
    endEpoch = nyDayStartEpoch(nextDay);
  }
  return { startEpoch, endEpoch };
}

/**
 * Decides which kid IDs a query is allowed to read.
 *
 * ADR 0003: for a kid, `requestedKidId` is ignored unconditionally—only `actor.id` is returned.
 * For a parent, an explicit `requestedKidId` narrows to that kid (if it is a real kid), and
 * omitting it returns every kid in the household so per-kid indexed queries still avoid table scans.
 */
async function resolveScopedKids(
  db: D1Database,
  actor: Actor,
  requestedKidId?: number,
): Promise<{ id: number; displayName: string }[]> {
  if (actor.role === 'kid') {
    return [{ id: actor.id, displayName: actor.displayName }];
  }
  if (typeof requestedKidId === 'number' && Number.isInteger(requestedKidId)) {
    const row = await db
      .prepare("SELECT id, display_name FROM users WHERE id = ? AND role = 'kid'")
      .bind(requestedKidId)
      .first<{ id: number; display_name: string }>();
    return row ? [{ id: row.id, displayName: row.display_name }] : [];
  }
  const { results } = await db
    .prepare("SELECT id, display_name FROM users WHERE role = 'kid' ORDER BY id")
    .all<{ id: number; display_name: string }>();
  return results.map((r) => ({ id: r.id, displayName: r.display_name }));
}

export interface ChatMemberSummary {
  id: number;
  displayName: string;
  role: Role;
  active: boolean;
  balanceCents: number;
  reservedCents: number;
  availableCents: number;
  savingsCents: number;
  investingCents: number;
  shopOpen: boolean;
}

/**
 * Household/self context injected into the assistant's system prompt so it can resolve names to
 * IDs and answer current-balance questions in a single turn without extra LLM round trips.
 * Never includes emails, sessions, or avatars. For a kid, returns ONLY that kid's own row.
 */
export async function getChatContextSummary(
  db: D1Database,
  actor: Actor,
): Promise<ChatMemberSummary[]> {
  if (actor.role === 'kid') {
    const [userRes, invRes] = await db.batch([
      db
        .prepare(
          `SELECT id, display_name, role, active, balance_cents, reserved_cents, savings_cents, shop_open
           FROM users WHERE id = ?`,
        )
        .bind(actor.id),
      db
        .prepare(
          `SELECT COALESCE(SUM(principal_cents), 0) AS total
           FROM investments
           WHERE kid_id = ? AND status = 'active'`,
        )
        .bind(actor.id),
    ]);
    const row = (userRes?.results?.[0] ?? null) as {
      id: number;
      display_name: string;
      role: Role;
      active: number;
      balance_cents: number;
      reserved_cents: number;
      savings_cents: number;
      shop_open: number;
    } | null;
    if (!row) return [];
    const investingCents = (invRes?.results?.[0] as { total: number } | undefined)?.total ?? 0;
    return [
      {
        id: row.id,
        displayName: row.display_name,
        role: row.role,
        active: row.active === 1,
        balanceCents: row.balance_cents,
        reservedCents: row.reserved_cents,
        availableCents: Math.max(0, row.balance_cents - row.reserved_cents),
        savingsCents: row.savings_cents,
        investingCents,
        shopOpen: row.shop_open === 1,
      },
    ];
  }

  const investingByKid = await getInvestingTotalsByKid(db);

  const { results } = await db
    .prepare(
      `SELECT id, display_name, role, active, balance_cents, reserved_cents, savings_cents, shop_open
       FROM users
       ORDER BY role = 'kid', display_name COLLATE NOCASE`,
    )
    .all<{
      id: number;
      display_name: string;
      role: Role;
      active: number;
      balance_cents: number;
      reserved_cents: number;
      savings_cents: number;
      shop_open: number;
    }>();

  return results.map((row) => ({
    id: row.id,
    displayName: row.display_name,
    role: row.role,
    active: row.active === 1,
    balanceCents: row.balance_cents,
    reservedCents: row.reserved_cents,
    availableCents: Math.max(0, row.balance_cents - row.reserved_cents),
    savingsCents: row.role === 'kid' ? row.savings_cents : 0,
    investingCents: row.role === 'kid' ? (investingByKid.get(row.id) ?? 0) : 0,
    shopOpen: row.shop_open === 1,
  }));
}

export interface ChoreCompletionFilter {
  kidId?: number;
  choreTitleContains?: string;
  status?: 'approved' | 'pending' | 'rejected' | 'all';
  fromDate?: string;
  toDate?: string;
  limit?: number;
}

/**
 * Counts and lists chore submissions for the scoped kid(s). Excludes withdrawn submissions so
 * undone taps are never counted as completed or rejected (migrations/0009_withdrawn.sql).
 * Uses the `chore_submissions_kid_submitted` index per kid.
 */
export async function queryChoreCompletions(
  db: D1Database,
  actor: Actor,
  filter: ChoreCompletionFilter = {},
) {
  const kids = await resolveScopedKids(db, actor, filter.kidId);
  const limit = clampLimit(filter.limit);
  const status = filter.status ?? 'approved';
  const titleNeedle = filter.choreTitleContains?.trim().toLowerCase() || null;
  const { startEpoch, endEpoch } = dateWindow(filter.fromDate, filter.toDate);

  interface RawSubmission {
    id: number;
    kid_id: number;
    chore_title: string;
    tier_label: string | null;
    category: string | null;
    status: 'pending' | 'approved' | 'rejected';
    period_key: string;
    due_on: string | null;
    submitted_at: number;
    reviewed_at: number | null;
    cents_awarded: number | null;
    value_cents: number;
    kid_comment: string | null;
    review_comment: string | null;
  }

  const nameById = new Map(kids.map((k) => [k.id, k.displayName]));
  const allRows: RawSubmission[] = [];

  for (const kid of kids) {
    const clauses = ['s.kid_id = ?', 's.withdrawn_at IS NULL'];
    const params: (string | number)[] = [kid.id];
    if (status !== 'all') {
      clauses.push('s.status = ?');
      params.push(status);
    }
    if (startEpoch !== null) {
      clauses.push('s.submitted_at >= ?');
      params.push(startEpoch);
    }
    if (endEpoch !== null) {
      clauses.push('s.submitted_at < ?');
      params.push(endEpoch);
    }
    params.push(MAX_SCAN_ROWS_PER_KID);

    const { results } = await db
      .prepare(
        `SELECT s.id, s.kid_id, t.title AS chore_title, s.tier_label, t.category, s.status, o.period_key,
                o.due_on, s.submitted_at, s.reviewed_at, s.cents_awarded,
                COALESCE(s.requested_value_cents, a.value_cents, t.value_cents) AS value_cents,
                s.kid_comment, s.review_comment
         FROM chore_submissions s
         JOIN chore_occurrences o ON o.id = s.occurrence_id
         JOIN chore_assignments a ON a.id = o.assignment_id
         JOIN chore_templates t ON t.id = a.template_id
         WHERE ${clauses.join(' AND ')}
         ORDER BY s.submitted_at DESC
         LIMIT ?`,
      )
      .bind(...params)
      .all<RawSubmission>();

    for (const row of results) {
      if (titleNeedle && !row.chore_title.toLowerCase().includes(titleNeedle)) continue;
      allRows.push(row);
    }
  }

  allRows.sort((a, b) => b.submitted_at - a.submitted_at);

  const byChoreMap = new Map<string, { choreTitle: string; count: number; awardedCents: number }>();
  let totalAwardedCents = 0;
  for (const row of allRows) {
    const awarded = row.status === 'approved' ? (row.cents_awarded ?? 0) : 0;
    totalAwardedCents += awarded;
    const prev = byChoreMap.get(row.chore_title) ?? {
      choreTitle: row.chore_title,
      count: 0,
      awardedCents: 0,
    };
    prev.count += 1;
    prev.awardedCents += awarded;
    byChoreMap.set(row.chore_title, prev);
  }

  return {
    totalCount: allRows.length,
    totalAwardedCents,
    byChore: [...byChoreMap.values()].sort((a, b) => b.count - a.count),
    truncated: allRows.length > limit,
    items: allRows.slice(0, limit).map((r) => ({
      id: r.id,
      kidName: nameById.get(r.kid_id) ?? 'Unknown',
      choreTitle: formatChoreTitleWithTier(r.chore_title, r.tier_label),
      category: r.category,
      status: r.status,
      periodKey: r.period_key,
      submittedDate: formatLocalDate(r.submitted_at),
      reviewedDate: formatLocalDate(r.reviewed_at),
      awardedCents: r.status === 'approved' ? (r.cents_awarded ?? 0) : null,
      kidComment: r.kid_comment,
      reviewComment: r.review_comment,
    })),
  };
}

export interface TransferFilter {
  fromKidId?: number;
  toKidId?: number;
  /** Parent-only: returns transfers in either direction between these two kid IDs. */
  betweenKidIds?: [number, number];
  status?: 'approved' | 'pending' | 'rejected' | 'cancelled' | 'all';
  fromDate?: string;
  toDate?: string;
  limit?: number;
}

/**
 * Lists kid-to-kid transfers.
 *
 * Privacy (ADR 0003, ADR 0021):
 * - A kid sees only transfers they sent (any status, including parent reviewComment) and approved
 *   transfers they received (without the sender's private reviewComment).
 * - A parent can filter by sender, recipient, or either direction between two kids.
 *
 * Uses `transfers_from_requested` and `transfers_to_reviewed` indexes so the table is never scanned.
 */
export async function queryTransfers(db: D1Database, actor: Actor, filter: TransferFilter = {}) {
  const limit = clampLimit(filter.limit);
  const status = filter.status ?? 'all';
  const { startEpoch, endEpoch } = dateWindow(filter.fromDate, filter.toDate);

  interface RawTransfer {
    id: number;
    from_kid_id: number;
    from_name: string;
    to_kid_id: number;
    to_name: string;
    amount_cents: number;
    status: 'pending' | 'approved' | 'rejected' | 'cancelled';
    comment: string | null;
    review_comment: string | null;
    requested_at: number;
    reviewed_at: number | null;
  }

  const seen = new Map<number, RawTransfer>();

  const matchesCommon = (row: RawTransfer): boolean => {
    if (status !== 'all' && row.status !== status) return false;
    if (startEpoch !== null && row.requested_at < startEpoch) return false;
    if (endEpoch !== null && row.requested_at >= endEpoch) return false;
    return true;
  };

  if (actor.role === 'kid') {
    const [sent, received] = await db.batch([
      db
        .prepare(
          `SELECT t.id, t.from_kid_id, f.display_name AS from_name,
                  t.to_kid_id, r.display_name AS to_name,
                  t.amount_cents, t.status, t.comment, t.review_comment,
                  t.requested_at, t.reviewed_at
           FROM transfers t
           JOIN users f ON f.id = t.from_kid_id
           JOIN users r ON r.id = t.to_kid_id
           WHERE t.from_kid_id = ?
           ORDER BY t.requested_at DESC
           LIMIT ?`,
        )
        .bind(actor.id, MAX_SCAN_ROWS_PER_KID),
      db
        .prepare(
          `SELECT t.id, t.from_kid_id, f.display_name AS from_name,
                  t.to_kid_id, r.display_name AS to_name,
                  t.amount_cents, t.status, t.comment, NULL AS review_comment,
                  t.requested_at, t.reviewed_at
           FROM transfers t
           JOIN users f ON f.id = t.from_kid_id
           JOIN users r ON r.id = t.to_kid_id
           WHERE t.to_kid_id = ? AND t.status = 'approved'
           ORDER BY t.reviewed_at DESC
           LIMIT ?`,
        )
        .bind(actor.id, MAX_SCAN_ROWS_PER_KID),
    ]);

    for (const row of (sent?.results ?? []) as RawTransfer[]) {
      if (matchesCommon(row)) seen.set(row.id, row);
    }
    for (const row of (received?.results ?? []) as RawTransfer[]) {
      if (matchesCommon(row)) seen.set(row.id, row);
    }
  } else {
    // Parent: determine which sender kid IDs to query via `transfers_from_requested`.
    let senderIds: number[];
    if (filter.betweenKidIds) {
      senderIds = [...new Set(filter.betweenKidIds)];
    } else if (typeof filter.fromKidId === 'number' && Number.isInteger(filter.fromKidId)) {
      senderIds = [filter.fromKidId];
    } else {
      const allKids = await resolveScopedKids(db, actor);
      senderIds = allKids.map((k) => k.id);
    }

    if (senderIds.length > 0) {
      const batchResults = await db.batch(
        senderIds.map((fromId) =>
          db
            .prepare(
              `SELECT t.id, t.from_kid_id, f.display_name AS from_name,
                      t.to_kid_id, r.display_name AS to_name,
                      t.amount_cents, t.status, t.comment, t.review_comment,
                      t.requested_at, t.reviewed_at
               FROM transfers t
               JOIN users f ON f.id = t.from_kid_id
               JOIN users r ON r.id = t.to_kid_id
               WHERE t.from_kid_id = ?
               ORDER BY t.requested_at DESC
               LIMIT ?`,
            )
            .bind(fromId, MAX_SCAN_ROWS_PER_KID),
        ),
      );

      for (const res of batchResults) {
        for (const row of (res?.results ?? []) as RawTransfer[]) {
          if (!matchesCommon(row)) continue;
          if (filter.betweenKidIds) {
            const [a, b] = filter.betweenKidIds;
            const pairMatch =
              (row.from_kid_id === a && row.to_kid_id === b) ||
              (row.from_kid_id === b && row.to_kid_id === a);
            if (!pairMatch) continue;
          } else if (typeof filter.toKidId === 'number' && row.to_kid_id !== filter.toKidId) {
            continue;
          }
          seen.set(row.id, row);
        }
      }
    }
  }

  const allRows = [...seen.values()].sort((a, b) => b.requested_at - a.requested_at);
  let totalApprovedCents = 0;
  for (const r of allRows) {
    if (r.status === 'approved') totalApprovedCents += r.amount_cents;
  }

  return {
    totalCount: allRows.length,
    totalApprovedCents,
    truncated: allRows.length > limit,
    items: allRows.slice(0, limit).map((r) => ({
      id: r.id,
      fromKidName: r.from_name,
      toKidName: r.to_name,
      amountCents: r.amount_cents,
      status: r.status,
      comment: r.comment,
      reviewComment: r.review_comment,
      requestedDate: formatLocalDate(r.requested_at),
      reviewedDate: formatLocalDate(r.reviewed_at),
    })),
  };
}

export interface LedgerFilter {
  kidId?: number;
  type?: 'chore' | 'redemption' | 'adjustment' | 'refund' | 'all';
  fromDate?: string;
  toDate?: string;
  limit?: number;
}

/**
 * Reads money movements from `point_ledger` via `point_ledger_kid_created`, returning totals
 * (net, earned, spent) plus recent rows.
 */
export async function queryLedger(db: D1Database, actor: Actor, filter: LedgerFilter = {}) {
  const kids = await resolveScopedKids(db, actor, filter.kidId);
  const limit = clampLimit(filter.limit);
  const type = filter.type ?? 'all';
  const { startEpoch, endEpoch } = dateWindow(filter.fromDate, filter.toDate);
  const nameById = new Map(kids.map((k) => [k.id, k.displayName]));

  interface RawLedger {
    id: number;
    kid_id: number;
    delta_cents: number;
    type: string;
    ref_type: string;
    reason: string | null;
    note: string | null;
    created_at: number;
  }

  const allRows: RawLedger[] = [];
  for (const kid of kids) {
    const clauses = ['kid_id = ?'];
    const params: (string | number)[] = [kid.id];
    if (type !== 'all') {
      clauses.push('type = ?');
      params.push(type);
    }
    if (startEpoch !== null) {
      clauses.push('created_at >= ?');
      params.push(startEpoch);
    }
    if (endEpoch !== null) {
      clauses.push('created_at < ?');
      params.push(endEpoch);
    }
    params.push(MAX_SCAN_ROWS_PER_KID);

    const { results } = await db
      .prepare(
        `SELECT id, kid_id, delta_cents, type, ref_type, reason, note, created_at
         FROM point_ledger
         WHERE ${clauses.join(' AND ')}
         ORDER BY created_at DESC
         LIMIT ?`,
      )
      .bind(...params)
      .all<RawLedger>();
    allRows.push(...results);
  }

  allRows.sort((a, b) => b.created_at - a.created_at);
  let netCents = 0;
  let totalEarnedCents = 0;
  let totalSpentCents = 0;
  for (const r of allRows) {
    netCents += r.delta_cents;
    // Moving principal into/out of a Time Vault or Savings is saving, not spending or earning;
    // investment_bonus still counts as earned (ADR 0034, ADR 0035).
    if (isInvestmentPrincipalRefType(r.ref_type) || isSavingsPointTransferRefType(r.ref_type)) {
      continue;
    }
    if (r.delta_cents > 0) totalEarnedCents += r.delta_cents;
    else totalSpentCents += -r.delta_cents;
  }

  return {
    totalCount: allRows.length,
    netCents,
    totalEarnedCents,
    totalSpentCents,
    truncated: allRows.length > limit,
    items: allRows.slice(0, limit).map((r) => ({
      id: r.id,
      kidName: nameById.get(r.kid_id) ?? 'Unknown',
      deltaCents: r.delta_cents,
      type: r.type,
      refType: r.ref_type,
      reason: r.reason,
      note: r.note,
      date: formatLocalDate(r.created_at),
    })),
  };
}

export interface RedemptionFilter {
  kidId?: number;
  rewardTitleContains?: string;
  status?: 'approved' | 'pending' | 'rejected' | 'cancelled' | 'all';
  fromDate?: string;
  toDate?: string;
  limit?: number;
}

/**
 * Counts and lists reward purchases via `reward_redemptions_kid_requested`.
 */
export async function queryRedemptions(
  db: D1Database,
  actor: Actor,
  filter: RedemptionFilter = {},
) {
  const kids = await resolveScopedKids(db, actor, filter.kidId);
  const limit = clampLimit(filter.limit);
  const status = filter.status ?? 'all';
  const titleNeedle = filter.rewardTitleContains?.trim().toLowerCase() || null;
  const { startEpoch, endEpoch } = dateWindow(filter.fromDate, filter.toDate);
  const nameById = new Map(kids.map((k) => [k.id, k.displayName]));

  interface RawRedemption {
    id: number;
    kid_id: number;
    reward_title: string;
    cost_cents_snapshot: number;
    status: string;
    requested_on: string;
    requested_at: number;
    reviewed_at: number | null;
    kid_comment: string | null;
    review_comment: string | null;
  }

  const allRows: RawRedemption[] = [];
  for (const kid of kids) {
    const clauses = ['rr.kid_id = ?'];
    const params: (string | number)[] = [kid.id];
    if (status !== 'all') {
      clauses.push('rr.status = ?');
      params.push(status);
    }
    if (startEpoch !== null) {
      clauses.push('rr.requested_at >= ?');
      params.push(startEpoch);
    }
    if (endEpoch !== null) {
      clauses.push('rr.requested_at < ?');
      params.push(endEpoch);
    }
    params.push(MAX_SCAN_ROWS_PER_KID);

    const { results } = await db
      .prepare(
        `SELECT rr.id, rr.kid_id, r.title AS reward_title, rr.cost_cents_snapshot, rr.status,
                rr.requested_on, rr.requested_at, rr.reviewed_at, rr.kid_comment, rr.review_comment
         FROM reward_redemptions rr
         JOIN rewards r ON r.id = rr.reward_id
         WHERE ${clauses.join(' AND ')}
         ORDER BY rr.requested_at DESC
         LIMIT ?`,
      )
      .bind(...params)
      .all<RawRedemption>();

    for (const row of results) {
      if (titleNeedle && !row.reward_title.toLowerCase().includes(titleNeedle)) continue;
      allRows.push(row);
    }
  }

  allRows.sort((a, b) => b.requested_at - a.requested_at);
  let totalApprovedCostCents = 0;
  for (const r of allRows) {
    if (r.status === 'approved') totalApprovedCostCents += r.cost_cents_snapshot;
  }

  return {
    totalCount: allRows.length,
    totalApprovedCostCents,
    truncated: allRows.length > limit,
    items: allRows.slice(0, limit).map((r) => ({
      id: r.id,
      kidName: nameById.get(r.kid_id) ?? 'Unknown',
      rewardTitle: r.reward_title,
      costCents: r.cost_cents_snapshot,
      status: r.status,
      requestedDate: r.requested_on,
      reviewedDate: formatLocalDate(r.reviewed_at),
      kidComment: r.kid_comment,
      reviewComment: r.review_comment,
    })),
  };
}

export interface AdjustmentsAndBonusesFilter {
  kidId?: number;
  fromDate?: string;
  toDate?: string;
  limit?: number;
}

/**
 * Lists parent manual adjustments and kid bonus requests via `adjustments_kid_created` and
 * `bonus_requests_kid_requested`.
 */
export async function queryAdjustmentsAndBonuses(
  db: D1Database,
  actor: Actor,
  filter: AdjustmentsAndBonusesFilter = {},
) {
  const kids = await resolveScopedKids(db, actor, filter.kidId);
  const limit = clampLimit(filter.limit);
  const { startEpoch, endEpoch } = dateWindow(filter.fromDate, filter.toDate);
  const nameById = new Map(kids.map((k) => [k.id, k.displayName]));

  interface RawAdj {
    id: number;
    kid_id: number;
    delta_cents: number;
    reason: string;
    note: string | null;
    category: string | null;
    created_at: number;
  }
  interface RawBonus {
    id: number;
    kid_id: number;
    amount_cents: number;
    comment: string;
    category: string | null;
    status: string;
    review_comment: string | null;
    requested_at: number;
    reviewed_at: number | null;
  }

  const adjRows: RawAdj[] = [];
  const bonusRows: RawBonus[] = [];

  for (const kid of kids) {
    const adjClauses = ['kid_id = ?'];
    const adjParams: (string | number)[] = [kid.id];
    const bonusClauses = ['kid_id = ?'];
    const bonusParams: (string | number)[] = [kid.id];
    if (startEpoch !== null) {
      adjClauses.push('created_at >= ?');
      adjParams.push(startEpoch);
      bonusClauses.push('requested_at >= ?');
      bonusParams.push(startEpoch);
    }
    if (endEpoch !== null) {
      adjClauses.push('created_at < ?');
      adjParams.push(endEpoch);
      bonusClauses.push('requested_at < ?');
      bonusParams.push(endEpoch);
    }
    adjParams.push(MAX_SCAN_ROWS_PER_KID);
    bonusParams.push(MAX_SCAN_ROWS_PER_KID);

    const [adjRes, bonusRes] = await db.batch([
      db
        .prepare(
          `SELECT id, kid_id, delta_cents, reason, note, category, created_at
           FROM adjustments
           WHERE ${adjClauses.join(' AND ')}
           ORDER BY created_at DESC
           LIMIT ?`,
        )
        .bind(...adjParams),
      db
        .prepare(
          `SELECT id, kid_id, amount_cents, comment, category, status, review_comment,
                  requested_at, reviewed_at
           FROM bonus_requests
           WHERE ${bonusClauses.join(' AND ')}
           ORDER BY requested_at DESC
           LIMIT ?`,
        )
        .bind(...bonusParams),
    ]);

    adjRows.push(...((adjRes?.results ?? []) as RawAdj[]));
    bonusRows.push(...((bonusRes?.results ?? []) as RawBonus[]));
  }

  adjRows.sort((a, b) => b.created_at - a.created_at);
  bonusRows.sort((a, b) => b.requested_at - a.requested_at);

  const adjNetCents = adjRows.reduce((sum, r) => sum + r.delta_cents, 0);
  const bonusApprovedCents = bonusRows.reduce(
    (sum, r) => sum + (r.status === 'approved' ? r.amount_cents : 0),
    0,
  );

  return {
    adjustments: {
      totalCount: adjRows.length,
      netCents: adjNetCents,
      truncated: adjRows.length > limit,
      items: adjRows.slice(0, limit).map((r) => ({
        id: r.id,
        kidName: nameById.get(r.kid_id) ?? 'Unknown',
        deltaCents: r.delta_cents,
        reason: r.reason,
        note: r.note,
        category: r.category,
        date: formatLocalDate(r.created_at),
      })),
    },
    bonusRequests: {
      totalCount: bonusRows.length,
      totalApprovedCents: bonusApprovedCents,
      truncated: bonusRows.length > limit,
      items: bonusRows.slice(0, limit).map((r) => ({
        id: r.id,
        kidName: nameById.get(r.kid_id) ?? 'Unknown',
        amountCents: r.amount_cents,
        comment: r.comment,
        category: r.category,
        status: r.status,
        reviewComment: r.review_comment,
        requestedDate: formatLocalDate(r.requested_at),
        reviewedDate: formatLocalDate(r.reviewed_at),
      })),
    },
  };
}

/**
 * Lists assigned chores and available rewards for the scoped kid(s) via `chore_assignments_kid`
 * and `reward_kids_kid`.
 */
export async function listChoresAndRewardsForChat(
  db: D1Database,
  actor: Actor,
  filter: { kidId?: number; includeArchived?: boolean } = {},
) {
  const kids = await resolveScopedKids(db, actor, filter.kidId);
  const includeArchived = filter.includeArchived === true;
  const nameById = new Map(kids.map((k) => [k.id, k.displayName]));

  interface RawChore {
    kid_id: number;
    title: string;
    description: string;
    category: string | null;
    value_cents: number;
    max_per_period: number;
    kind: string;
    cadence_json: string | null;
    archived: number;
  }
  interface RawReward {
    kid_id: number;
    title: string;
    description: string;
    price_cents: number;
    daily_limit: number | null;
    one_time: number;
    archived: number;
  }

  const chores: {
    kidName: string;
    title: string;
    description: string;
    category: string | null;
    valueCents: number;
    maxPerPeriod: number;
    kind: string;
    cadence: string | null;
    archived: boolean;
  }[] = [];

  const rewards: {
    kidName: string;
    title: string;
    description: string;
    priceCents: number;
    dailyLimit: number | null;
    oneTime: boolean;
    archived: boolean;
  }[] = [];

  if (kids.length > 0) {
    const statements: D1PreparedStatement[] = [];
    for (const kid of kids) {
      statements.push(
        db
          .prepare(
            `SELECT a.kid_id, t.title, t.description, t.category,
                    COALESCE(a.value_cents, t.value_cents) AS value_cents, t.max_per_period,
                    a.kind, a.cadence_json,
                    CASE WHEN a.archived = 1 OR t.archived = 1 THEN 1 ELSE 0 END AS archived
             FROM chore_assignments a
             JOIN chore_templates t ON t.id = a.template_id
             WHERE a.kid_id = ? ${includeArchived ? '' : 'AND a.archived = 0 AND t.archived = 0'}
             ORDER BY t.title COLLATE NOCASE`,
          )
          .bind(kid.id),
        db
          .prepare(
            `SELECT rk.kid_id, r.title, r.description, r.price_cents, r.daily_limit, r.one_time, r.archived
             FROM reward_kids rk
             JOIN rewards r ON r.id = rk.reward_id
             WHERE rk.kid_id = ? ${includeArchived ? '' : 'AND r.archived = 0'}
             ORDER BY r.price_cents, r.title COLLATE NOCASE`,
          )
          .bind(kid.id),
      );
    }

    const batchResults = await db.batch(statements);
    for (let i = 0; i < kids.length; i += 1) {
      const choreRes = batchResults[i * 2];
      const rewardRes = batchResults[i * 2 + 1];
      for (const c of (choreRes?.results ?? []) as RawChore[]) {
        chores.push({
          kidName: nameById.get(c.kid_id) ?? 'Unknown',
          title: c.title,
          description: c.description,
          category: c.category,
          valueCents: c.value_cents,
          maxPerPeriod: c.max_per_period,
          kind: c.kind,
          cadence: c.cadence_json,
          archived: c.archived === 1,
        });
      }
      for (const r of (rewardRes?.results ?? []) as RawReward[]) {
        rewards.push({
          kidName: nameById.get(r.kid_id) ?? 'Unknown',
          title: r.title,
          description: r.description,
          priceCents: r.price_cents,
          dailyLimit: r.daily_limit,
          oneTime: r.one_time === 1,
          archived: r.archived === 1,
        });
      }
    }
  }

  return { chores, rewards };
}

export interface InvestmentQueryFilter {
  kidId?: number;
  status?: 'active' | 'redeemed' | 'cancelled' | 'all';
  limit?: number;
  now?: Date;
}

/**
 * Counts and lists Time Vault (CD) investments and Savings account status for the scoped kid(s)
 * via `investments_kid_status_matures` and `savings_ledger_kid_created` (ADR 0034, ADR 0035).
 * Strictly scoped to `actor.id` for kids.
 */
export async function queryInvestments(
  db: D1Database,
  actor: Actor,
  filter: InvestmentQueryFilter = {},
) {
  const kids = await resolveScopedKids(db, actor, filter.kidId);
  const limit = clampLimit(filter.limit);
  const status = filter.status ?? 'all';
  const now = filter.now ?? new Date();
  const nowSec = Math.floor(now.getTime() / 1000);
  const nameById = new Map(kids.map((k) => [k.id, k.displayName]));

  interface RawInvestment {
    id: number;
    kid_id: number;
    principal_cents: number;
    duration_days: number;
    bonus_bps: number;
    bonus_cents: number;
    status: 'active' | 'redeemed' | 'cancelled';
    funding_source: 'spendable' | 'savings';
    payout_destination: 'spendable' | 'savings' | null;
    is_gift: number;
    gift_note: string | null;
    created_at: number;
    matures_at: number;
    resolved_at: number | null;
  }

  const allRows: RawInvestment[] = [];
  const savingsSummaries: {
    kidName: string;
    savingsCents: number;
    currentWeekAvgCents: number;
    projectedMondayInterestCents: number;
    unclaimedInterestCents: number;
    unclaimedWeeksCount: number;
    lifetimeInterestCents: number;
    interestCapCents: number;
  }[] = [];

  for (const kid of kids) {
    const clauses = ['kid_id = ?'];
    const params: (string | number)[] = [kid.id];
    if (status !== 'all') {
      clauses.push('status = ?');
      params.push(status);
    }
    params.push(MAX_SCAN_ROWS_PER_KID);

    const [invRes, savRes, userRes] = await db.batch([
      db
        .prepare(
          `SELECT id, kid_id, principal_cents, duration_days, bonus_bps, bonus_cents,
                  status, funding_source, payout_destination, is_gift, gift_note,
                  created_at, matures_at, resolved_at
           FROM investments
           WHERE ${clauses.join(' AND ')}
           ORDER BY CASE status WHEN 'active' THEN 0 ELSE 1 END, matures_at ASC, id DESC
           LIMIT ?`,
        )
        .bind(...params),
      db
        .prepare(
          `SELECT id, delta_cents, type, ref_type, ref_id, created_at
           FROM savings_ledger
           WHERE kid_id = ?
           ORDER BY created_at ASC, id ASC
           LIMIT ?`,
        )
        .bind(kid.id, SAVINGS_FAST_PATH_LIMIT),
      db.prepare(`SELECT savings_cents FROM users WHERE id = ?`).bind(kid.id),
    ]);

    allRows.push(...((invRes?.results ?? []) as RawInvestment[]));
    const savRows = (savRes?.results ?? []) as RawSavingsRow[];
    const { evaluated: savEval } = await evaluateKidSavings(db, kid.id, now, savRows);
    const userSavings =
      (userRes?.results?.[0] as { savings_cents: number } | undefined)?.savings_cents ?? 0;
    savingsSummaries.push({
      kidName: kid.displayName,
      savingsCents: userSavings,
      currentWeekAvgCents: savEval.currentWeekAvgCents,
      projectedMondayInterestCents: savEval.projectedInterestCents,
      unclaimedInterestCents: savEval.unclaimedInterestCents,
      unclaimedWeeksCount: savEval.claimableWeeks.length,
      lifetimeInterestCents: savEval.lifetimeInterestCents,
      interestCapCents: SAVINGS_INTEREST_CAP_CENTS,
    });
  }

  // Sort active vaults first (ready / soonest maturing), then recently resolved.
  allRows.sort((a, b) => {
    const aActive = a.status === 'active' ? 0 : 1;
    const bActive = b.status === 'active' ? 0 : 1;
    if (aActive !== bActive) return aActive - bActive;
    if (a.status === 'active') return a.matures_at - b.matures_at;
    return (b.resolved_at ?? b.created_at) - (a.resolved_at ?? a.created_at);
  });

  let activeCount = 0;
  let readyToRedeemCount = 0;
  let currentlyInvestingCents = 0;
  let pendingBonusCents = 0;
  let redeemedCount = 0;
  let cancelledCount = 0;
  let totalBonusEarnedCents = 0;

  for (const r of allRows) {
    if (r.status === 'active') {
      activeCount += 1;
      currentlyInvestingCents += r.principal_cents;
      pendingBonusCents += r.bonus_cents;
      if (r.matures_at <= nowSec) readyToRedeemCount += 1;
    } else if (r.status === 'redeemed') {
      redeemedCount += 1;
      totalBonusEarnedCents += r.bonus_cents;
    } else if (r.status === 'cancelled') {
      cancelledCount += 1;
    }
  }

  return {
    totalCount: allRows.length,
    activeCount,
    readyToRedeemCount,
    currentlyInvestingCents,
    pendingBonusCents,
    redeemedCount,
    cancelledCount,
    totalBonusEarnedCents,
    savings: savingsSummaries,
    truncated: allRows.length > limit,
    items: allRows.slice(0, limit).map((r) => ({
      id: r.id,
      kidName: nameById.get(r.kid_id) ?? 'Unknown',
      principalCents: r.principal_cents,
      bonusCents: r.bonus_cents,
      maturityCents: r.principal_cents + r.bonus_cents,
      durationDays: r.duration_days,
      bonusPercent: r.bonus_bps / 100,
      status: r.status,
      fundingSource: r.is_gift === 1 ? 'parent_gift' : r.funding_source,
      payoutDestination: r.payout_destination,
      isGift: r.is_gift === 1,
      giftNote: r.gift_note,
      isReadyToRedeem: r.status === 'active' && r.matures_at <= nowSec,
      createdDate: formatLocalDate(r.created_at),
      maturesDate: formatLocalDate(r.matures_at),
      resolvedDate: formatLocalDate(r.resolved_at),
    })),
  };
}
