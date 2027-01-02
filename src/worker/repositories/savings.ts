// Repository for Kid Savings Accounts (migrations/0024_savings.sql, ADR 0035). Permanent.
//
// Why a dedicated repository: ADR 0003 keeps all SQL inside src/worker/repositories and enforces
// sibling isolation by scoping every query with kid_id. Every money movement executes inside one
// atomic db.batch() with UNIQUE idempotency keys and recomputes users.balance_cents (I1) and
// users.savings_cents (I7) directly from their append-only ledgers (ADR 0005, ADR 0035).
import { localDate } from '../domain/recurrence';
import {
  evaluateSavingsInterest,
  MAX_AUTO_SAVE_KEEP_CENTS,
  mondayOfWeek,
  nyMidnightEpoch,
  SAVINGS_INTEREST_CAP_CENTS,
  SAVINGS_MAX_TRANSFER_CENTS,
  SAVINGS_POINT_REF_DEPOSIT,
  SAVINGS_POINT_REF_WITHDRAW,
  SAVINGS_REF_INTEREST_WEEK,
  SAVINGS_REF_TRANSFER,
  SAVINGS_WEEKLY_RATE_BPS,
  shiftYmd,
  type AutoSaveConfig,
  type AutoSaveMode,
  type ClaimableSavingsWeek,
  type SavingsInterestEvaluation,
  type SavingsLedgerEvent,
  type SavingsLedgerType,
} from '../domain/savings';

// Hard per-page cap on savings_ledger scans. Fast path fetches MAX_SAVINGS_LEDGER_SCAN + 1 rows;
// if a kid exceeds 2,000 rows, we switch to a cutoff-based SQL opening balance + keyset pagination
// (up to MAX_OVERFLOW_PAGES) and fail closed if even the unclaimed window exceeds the cap.
export const MAX_SAVINGS_LEDGER_SCAN = 2000;
export const SAVINGS_FAST_PATH_LIMIT = MAX_SAVINGS_LEDGER_SCAN + 1;
const MAX_OVERFLOW_PAGES = 5;
const RECENT_ACTIVITY_LIMIT = 30;
// Per-kid throttle on instant Spendable <-> Savings moves so nobody can spam savings_ledger.
export const SAVINGS_TRANSFER_RATE_WINDOW_SECONDS = 15 * 60;
export const MAX_SAVINGS_TRANSFERS_PER_WINDOW = 30;

export interface SavingsActivityItem {
  id: number;
  type: SavingsLedgerType;
  deltaCents: number;
  refType: string;
  refId: string;
  createdAt: number;
}

export interface KidSavingsPayload {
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
  autoSave: AutoSaveConfig;
  serverNow: number;
  recentActivity: SavingsActivityItem[];
}

export type SavingsTransferResult =
  | {
      ok: true;
      transferId: number;
      replay: boolean;
      amountCents: number;
      balanceCents: number;
      savingsCents: number;
    }
  | {
      ok: false;
      reason:
        | 'invalid_amount'
        | 'not_found'
        | 'insufficient'
        | 'client_id_conflict'
        | 'too_many_requests';
    };

export type RedeemSavingsInterestResult =
  | {
      ok: true;
      redeemedCents: number;
      weeksCount: number;
      weekKeys: string[];
      savingsCents: number;
    }
  | { ok: false; reason: 'not_found' | 'nothing_to_redeem' };

export interface RawSavingsRow {
  id: number;
  delta_cents: number;
  type: SavingsLedgerType;
  ref_type: string;
  ref_id: string;
  created_at: number;
}

export interface EvaluatedKidSavings {
  evaluated: SavingsInterestEvaluation;
  recentActivity: SavingsActivityItem[];
  truncated: boolean;
}

function mapSavingsRow(r: RawSavingsRow): SavingsLedgerEvent {
  return {
    id: r.id,
    deltaCents: r.delta_cents,
    type: r.type,
    refType: r.ref_type,
    refId: r.ref_id,
    createdAt: r.created_at,
  };
}

/**
 * Evaluates a kid's weekly Savings interest safely even if `savings_ledger` grows past
 * `MAX_SAVINGS_LEDGER_SCAN` rows.
 *
 * Callers that already batched `SELECT ... ORDER BY created_at ASC, id ASC LIMIT SAVINGS_FAST_PATH_LIMIT`
 * can pass `prefetchedRows` so the normal path (<= 2,000 rows) uses zero extra D1 queries. When more
 * than 2,000 rows exist, we compute the exact SQL opening balance before the earliest unclaimed week,
 * keyset-paginate only post-cutoff events, and fail closed (`truncated = true`) if even the unclaimed
 * window exceeds the scan budget.
 */
export async function evaluateKidSavings(
  db: D1Database,
  kidId: number,
  now: Date,
  prefetchedRows?: readonly RawSavingsRow[],
): Promise<EvaluatedKidSavings> {
  let initialRows: readonly RawSavingsRow[];
  if (prefetchedRows !== undefined) {
    initialRows = prefetchedRows;
  } else {
    const { results } = await db
      .prepare(
        `SELECT id, delta_cents, type, ref_type, ref_id, created_at
         FROM savings_ledger
         WHERE kid_id = ?
         ORDER BY created_at ASC, id ASC
         LIMIT ?`,
      )
      .bind(kidId, SAVINGS_FAST_PATH_LIMIT)
      .all<RawSavingsRow>();
    initialRows = results;
  }

  if (initialRows.length <= MAX_SAVINGS_LEDGER_SCAN) {
    const events = initialRows.map(mapSavingsRow);
    const evaluated = evaluateSavingsInterest(events, now);
    const recentActivity: SavingsActivityItem[] = events
      .slice(-RECENT_ACTIVITY_LIMIT)
      .reverse()
      .map((ev) => ({
        id: ev.id,
        type: ev.type,
        deltaCents: ev.deltaCents,
        refType: ev.refType,
        refId: ev.refId,
        createdAt: ev.createdAt,
      }));
    return { evaluated, recentActivity, truncated: false };
  }

  // Overflow path (> 2,000 rows): aggregate exact totals and claimed weeks in SQL, then walk only
  // events from the earliest unclaimed week forward with an exact SQL opening balance.
  const [aggRes, claimedRes, recentRes] = await db.batch([
    db
      .prepare(
        `SELECT COALESCE(SUM(delta_cents), 0) AS total_balance,
                COALESCE(SUM(CASE WHEN type = 'interest' THEN delta_cents ELSE 0 END), 0) AS lifetime_interest,
                MIN(created_at) AS first_at
         FROM savings_ledger
         WHERE kid_id = ?`,
      )
      .bind(kidId),
    db
      .prepare(
        `SELECT ref_id
         FROM savings_ledger
         WHERE kid_id = ? AND type = 'interest' AND ref_type = ?`,
      )
      .bind(kidId, SAVINGS_REF_INTEREST_WEEK),
    db
      .prepare(
        `SELECT id, delta_cents, type, ref_type, ref_id, created_at
         FROM savings_ledger
         WHERE kid_id = ?
         ORDER BY created_at DESC, id DESC
         LIMIT ?`,
      )
      .bind(kidId, RECENT_ACTIVITY_LIMIT),
  ]);

  const agg = (aggRes?.results?.[0] ?? null) as {
    total_balance: number;
    lifetime_interest: number;
    first_at: number | null;
  } | null;
  const totalBalanceCents = agg?.total_balance ?? 0;
  const lifetimeInterestCents = agg?.lifetime_interest ?? 0;
  const firstAt = agg?.first_at ?? Math.floor(now.getTime() / 1000);

  const claimedWeekKeys = new Set<string>();
  let maxClaimedWeekKey: string | null = null;
  for (const row of (claimedRes?.results ?? []) as { ref_id: string }[]) {
    claimedWeekKeys.add(row.ref_id);
    if (maxClaimedWeekKey === null || row.ref_id > maxClaimedWeekKey) {
      maxClaimedWeekKey = row.ref_id;
    }
  }

  const currentWeekKey = mondayOfWeek(localDate(now));
  let startWeekKey: string;
  if (maxClaimedWeekKey !== null) {
    const afterClaimed = shiftYmd(maxClaimedWeekKey, 7);
    startWeekKey = afterClaimed < currentWeekKey ? afterClaimed : currentWeekKey;
  } else {
    startWeekKey = mondayOfWeek(localDate(new Date(firstAt * 1000)));
  }
  const startEpoch = nyMidnightEpoch(startWeekKey);

  const openingRow = await db
    .prepare(
      `SELECT COALESCE(SUM(delta_cents), 0) AS opening_balance
       FROM savings_ledger
       WHERE kid_id = ? AND created_at < ?`,
    )
    .bind(kidId, startEpoch)
    .first<{ opening_balance: number }>();
  const openingBalanceCents = openingRow?.opening_balance ?? 0;

  // Keyset-paginate post-cutoff events up to MAX_OVERFLOW_PAGES * MAX_SAVINGS_LEDGER_SCAN rows.
  const windowEvents: SavingsLedgerEvent[] = [];
  let cursorAt = startEpoch;
  let cursorId = -1;
  let truncated = false;
  for (let page = 0; page < MAX_OVERFLOW_PAGES; page += 1) {
    const { results } = await db
      .prepare(
        `SELECT id, delta_cents, type, ref_type, ref_id, created_at
         FROM savings_ledger
         WHERE kid_id = ?
           AND (created_at > ? OR (created_at = ? AND id > ?))
         ORDER BY created_at ASC, id ASC
         LIMIT ?`,
      )
      .bind(kidId, cursorAt, cursorAt, cursorId, SAVINGS_FAST_PATH_LIMIT)
      .all<RawSavingsRow>();

    const hasMore = results.length > MAX_SAVINGS_LEDGER_SCAN;
    const pageRows = hasMore ? results.slice(0, MAX_SAVINGS_LEDGER_SCAN) : results;
    for (const r of pageRows) windowEvents.push(mapSavingsRow(r));
    if (!hasMore) break;

    if (page === MAX_OVERFLOW_PAGES - 1) {
      truncated = true;
      break;
    }
    const last = pageRows[pageRows.length - 1];
    if (!last) break;
    cursorAt = last.created_at;
    cursorId = last.id;
  }

  const recentActivity: SavingsActivityItem[] = ((recentRes?.results ?? []) as RawSavingsRow[]).map(
    (r) => ({
      id: r.id,
      type: r.type,
      deltaCents: r.delta_cents,
      refType: r.ref_type,
      refId: r.ref_id,
      createdAt: r.created_at,
    }),
  );

  if (truncated) {
    // Fail closed on interest claims when even the post-cutoff window exceeds our scan budget,
    // while keeping displayed Savings balance and lifetime interest exact from SQL aggregates.
    const safeEval = evaluateSavingsInterest([], now, {
      openingBalanceCents: 0,
      startWeekKey: currentWeekKey,
      claimedWeekKeys,
      lifetimeInterestCents,
      totalBalanceCents,
    });
    return { evaluated: safeEval, recentActivity, truncated: true };
  }

  const evaluated = evaluateSavingsInterest(windowEvents, now, {
    openingBalanceCents,
    startWeekKey,
    claimedWeekKeys,
    lifetimeInterestCents,
    totalBalanceCents,
  });
  return { evaluated, recentActivity, truncated: false };
}

/**
 * Loads one kid's full Savings screen payload in one D1 batch (on the normal <= 2,000-row path):
 * spendable & savings balances, projected Mon–Sun average qualifying balance & Monday payout,
 * unclaimed completed weeks, lifetime interest earned, and recent Savings activity (newest first).
 */
export async function getKidSavingsSummary(
  db: D1Database,
  kidId: number,
  now: Date = new Date(),
): Promise<KidSavingsPayload> {
  const at = Math.floor(now.getTime() / 1000);
  const [userRes, eventsRes] = await db.batch([
    db
      .prepare(
        `SELECT balance_cents, reserved_cents, savings_cents, auto_save_mode, auto_save_value
         FROM users WHERE id = ?`,
      )
      .bind(kidId),
    db
      .prepare(
        `SELECT id, delta_cents, type, ref_type, ref_id, created_at
         FROM savings_ledger
         WHERE kid_id = ?
         ORDER BY created_at ASC, id ASC
         LIMIT ?`,
      )
      .bind(kidId, SAVINGS_FAST_PATH_LIMIT),
  ]);

  const user = (userRes?.results?.[0] ?? null) as {
    balance_cents: number;
    reserved_cents: number;
    savings_cents: number;
    auto_save_mode: AutoSaveMode;
    auto_save_value: number;
  } | null;
  const rawEvents = (eventsRes?.results ?? []) as RawSavingsRow[];
  const { evaluated, recentActivity } = await evaluateKidSavings(db, kidId, now, rawEvents);
  const balanceCents = user?.balance_cents ?? 0;
  const reservedCents = user?.reserved_cents ?? 0;
  const availableCents = Math.max(0, balanceCents - reservedCents);
  const savingsCents = user?.savings_cents ?? evaluated.savingsCents;
  const autoSave: AutoSaveConfig = {
    mode:
      user?.auto_save_mode === 'percent' || user?.auto_save_mode === 'keep_spendable'
        ? user.auto_save_mode
        : 'off',
    value: user?.auto_save_value ?? 0,
  };

  return {
    balanceCents,
    reservedCents,
    availableCents,
    savingsCents,
    weeklyRateBps: SAVINGS_WEEKLY_RATE_BPS,
    interestCapCents: SAVINGS_INTEREST_CAP_CENTS,
    currentWeekKey: evaluated.currentWeekKey,
    currentWeekStart: evaluated.currentWeekStart,
    currentWeekAvgCents: evaluated.currentWeekAvgCents,
    projectedInterestCents: evaluated.projectedInterestCents,
    nextPayoutAt: evaluated.nextPayoutAt,
    claimableWeeks: evaluated.claimableWeeks,
    unclaimedInterestCents: evaluated.unclaimedInterestCents,
    unclaimedWeeksCount: evaluated.claimableWeeks.length,
    lifetimeInterestCents: evaluated.lifetimeInterestCents,
    autoSave,
    serverNow: at,
    recentActivity,
  };
}

export type SetAutoSaveResult =
  { ok: true; autoSave: AutoSaveConfig } | { ok: false; reason: 'not_found' | 'invalid_input' };

/** Updates a kid's automatic Savings sweep rule (ADR 0035 / #28). */
export async function setKidAutoSaveConfig(
  db: D1Database,
  input: { kidId: number; config: AutoSaveConfig },
): Promise<SetAutoSaveResult> {
  const { kidId, config } = input;
  let normalizedValue = 0;
  if (config.mode === 'percent') {
    if (!Number.isInteger(config.value) || config.value < 1 || config.value > 100) {
      return { ok: false, reason: 'invalid_input' };
    }
    normalizedValue = config.value;
  } else if (config.mode === 'keep_spendable') {
    if (
      !Number.isInteger(config.value) ||
      config.value < 0 ||
      config.value > MAX_AUTO_SAVE_KEEP_CENTS
    ) {
      return { ok: false, reason: 'invalid_input' };
    }
    normalizedValue = config.value;
  } else if (config.mode !== 'off') {
    return { ok: false, reason: 'invalid_input' };
  }

  const res = await db
    .prepare(
      `UPDATE users
       SET auto_save_mode = ?, auto_save_value = ?
       WHERE id = ? AND role = 'kid' AND active = 1`,
    )
    .bind(config.mode, normalizedValue, kidId)
    .run();
  if (res.meta.changes === 0) {
    return { ok: false, reason: 'not_found' };
  }
  return { ok: true, autoSave: { mode: config.mode, value: normalizedValue } };
}

/**
 * Moves money from Spendable to Savings in ONE atomic batch (ADR 0005, ADR 0035):
 * 1. Inserts into savings_ledger only if the kid is active and `balance - reserved >= amount`.
 * 2. Inserts the matching debit into point_ledger keyed by `savings_ledger.id`.
 * 3. Recomputes both users.balance_cents (I1) and users.savings_cents (I7).
 */
export async function depositToSavings(
  db: D1Database,
  input: {
    kidId: number;
    actorId: number;
    amountCents: number;
    clientId: string;
    now: Date;
  },
): Promise<SavingsTransferResult> {
  const { kidId, actorId, amountCents, clientId } = input;
  if (
    !Number.isInteger(amountCents) ||
    amountCents <= 0 ||
    amountCents > SAVINGS_MAX_TRANSFER_CENTS
  ) {
    return { ok: false, reason: 'invalid_amount' };
  }
  const at = Math.floor(input.now.getTime() / 1000);
  const windowStart = at - SAVINGS_TRANSFER_RATE_WINDOW_SECONDS;

  const [insert] = await db.batch([
    db
      .prepare(
        `INSERT INTO savings_ledger
           (kid_id, delta_cents, type, ref_type, ref_id, actor_id, created_at)
         SELECT u.id, ?, 'deposit', ?, ?, ?, ?
         FROM users u
         WHERE u.id = ? AND u.role = 'kid' AND u.active = 1
           AND (u.balance_cents - u.reserved_cents) >= ?
           AND (
             SELECT COUNT(*) FROM savings_ledger
             WHERE kid_id = u.id AND type IN ('deposit', 'withdraw')
               AND ref_type = ? AND created_at >= ?
           ) < ?
         ON CONFLICT (kid_id, type, ref_type, ref_id) DO NOTHING`,
      )
      .bind(
        amountCents,
        SAVINGS_REF_TRANSFER,
        clientId,
        actorId,
        at,
        kidId,
        amountCents,
        SAVINGS_REF_TRANSFER,
        windowStart,
        MAX_SAVINGS_TRANSFERS_PER_WINDOW,
      ),
    db
      .prepare(
        `INSERT INTO point_ledger
           (kid_id, delta_cents, type, ref_type, ref_id, reason, note, actor_id, created_at)
         SELECT kid_id, -delta_cents, 'adjustment', ?, id, 'Moved to Savings', NULL, actor_id, created_at
         FROM savings_ledger
         WHERE kid_id = ? AND type = 'deposit' AND ref_type = ? AND ref_id = ? AND delta_cents = ?
         ON CONFLICT (type, ref_type, ref_id) DO NOTHING`,
      )
      .bind(SAVINGS_POINT_REF_DEPOSIT, kidId, SAVINGS_REF_TRANSFER, clientId, amountCents),
    db
      .prepare(
        `UPDATE users
         SET balance_cents = (SELECT COALESCE(SUM(delta_cents), 0) FROM point_ledger
                              WHERE kid_id = users.id),
             savings_cents = (SELECT COALESCE(SUM(delta_cents), 0) FROM savings_ledger
                              WHERE kid_id = users.id)
         WHERE id = ? AND role = 'kid'`,
      )
      .bind(kidId),
  ]);

  if (insert && insert.meta.changes > 0) {
    const bal = await db
      .prepare('SELECT balance_cents, savings_cents FROM users WHERE id = ?')
      .bind(kidId)
      .first<{ balance_cents: number; savings_cents: number }>();
    return {
      ok: true,
      transferId: insert.meta.last_row_id,
      replay: false,
      amountCents,
      balanceCents: bal?.balance_cents ?? 0,
      savingsCents: bal?.savings_cents ?? 0,
    };
  }

  // Nothing inserted: check for idempotent replay vs. client_id conflict vs. missing/insufficient.
  const earlier = await db
    .prepare(
      `SELECT id, delta_cents
       FROM savings_ledger
       WHERE kid_id = ? AND type = 'deposit' AND ref_type = ? AND ref_id = ?`,
    )
    .bind(kidId, SAVINGS_REF_TRANSFER, clientId)
    .first<{ id: number; delta_cents: number }>();
  if (earlier) {
    if (earlier.delta_cents === amountCents) {
      const bal = await db
        .prepare('SELECT balance_cents, savings_cents FROM users WHERE id = ?')
        .bind(kidId)
        .first<{ balance_cents: number; savings_cents: number }>();
      return {
        ok: true,
        transferId: earlier.id,
        replay: true,
        amountCents,
        balanceCents: bal?.balance_cents ?? 0,
        savingsCents: bal?.savings_cents ?? 0,
      };
    }
    return { ok: false, reason: 'client_id_conflict' };
  }

  const user = await db
    .prepare("SELECT id FROM users WHERE id = ? AND role = 'kid' AND active = 1")
    .bind(kidId)
    .first<{ id: number }>();
  if (!user) return { ok: false, reason: 'not_found' };
  const recent = await db
    .prepare(
      `SELECT COUNT(*) AS count
       FROM savings_ledger
       WHERE kid_id = ? AND type IN ('deposit', 'withdraw') AND ref_type = ? AND created_at >= ?`,
    )
    .bind(kidId, SAVINGS_REF_TRANSFER, windowStart)
    .first<{ count: number }>();
  if ((recent?.count ?? 0) >= MAX_SAVINGS_TRANSFERS_PER_WINDOW) {
    return { ok: false, reason: 'too_many_requests' };
  }
  return { ok: false, reason: 'insufficient' };
}

/**
 * Moves money from Savings back to Spendable in ONE atomic batch (ADR 0005, ADR 0035):
 * 1. Inserts into savings_ledger only if the kid is active and `savings_cents >= amount`.
 * 2. Inserts the matching credit into point_ledger keyed by `savings_ledger.id`.
 * 3. Recomputes both users.balance_cents (I1) and users.savings_cents (I7).
 */
export async function withdrawFromSavings(
  db: D1Database,
  input: {
    kidId: number;
    actorId: number;
    amountCents: number;
    clientId: string;
    now: Date;
  },
): Promise<SavingsTransferResult> {
  const { kidId, actorId, amountCents, clientId } = input;
  if (
    !Number.isInteger(amountCents) ||
    amountCents <= 0 ||
    amountCents > SAVINGS_MAX_TRANSFER_CENTS
  ) {
    return { ok: false, reason: 'invalid_amount' };
  }
  const at = Math.floor(input.now.getTime() / 1000);
  const windowStart = at - SAVINGS_TRANSFER_RATE_WINDOW_SECONDS;

  const [insert] = await db.batch([
    db
      .prepare(
        `INSERT INTO savings_ledger
           (kid_id, delta_cents, type, ref_type, ref_id, actor_id, created_at)
         SELECT u.id, -?, 'withdraw', ?, ?, ?, ?
         FROM users u
         WHERE u.id = ? AND u.role = 'kid' AND u.active = 1
           AND u.savings_cents >= ?
           AND (
             SELECT COUNT(*) FROM savings_ledger
             WHERE kid_id = u.id AND type IN ('deposit', 'withdraw')
               AND ref_type = ? AND created_at >= ?
           ) < ?
         ON CONFLICT (kid_id, type, ref_type, ref_id) DO NOTHING`,
      )
      .bind(
        amountCents,
        SAVINGS_REF_TRANSFER,
        clientId,
        actorId,
        at,
        kidId,
        amountCents,
        SAVINGS_REF_TRANSFER,
        windowStart,
        MAX_SAVINGS_TRANSFERS_PER_WINDOW,
      ),
    db
      .prepare(
        `INSERT INTO point_ledger
           (kid_id, delta_cents, type, ref_type, ref_id, reason, note, actor_id, created_at)
         SELECT kid_id, -delta_cents, 'refund', ?, id, 'Moved from Savings', NULL, actor_id, created_at
         FROM savings_ledger
         WHERE kid_id = ? AND type = 'withdraw' AND ref_type = ? AND ref_id = ? AND delta_cents = -?
         ON CONFLICT (type, ref_type, ref_id) DO NOTHING`,
      )
      .bind(SAVINGS_POINT_REF_WITHDRAW, kidId, SAVINGS_REF_TRANSFER, clientId, amountCents),
    db
      .prepare(
        `UPDATE users
         SET balance_cents = (SELECT COALESCE(SUM(delta_cents), 0) FROM point_ledger
                              WHERE kid_id = users.id),
             savings_cents = (SELECT COALESCE(SUM(delta_cents), 0) FROM savings_ledger
                              WHERE kid_id = users.id)
         WHERE id = ? AND role = 'kid'`,
      )
      .bind(kidId),
  ]);

  if (insert && insert.meta.changes > 0) {
    const bal = await db
      .prepare('SELECT balance_cents, savings_cents FROM users WHERE id = ?')
      .bind(kidId)
      .first<{ balance_cents: number; savings_cents: number }>();
    return {
      ok: true,
      transferId: insert.meta.last_row_id,
      replay: false,
      amountCents,
      balanceCents: bal?.balance_cents ?? 0,
      savingsCents: bal?.savings_cents ?? 0,
    };
  }

  const earlier = await db
    .prepare(
      `SELECT id, delta_cents
       FROM savings_ledger
       WHERE kid_id = ? AND type = 'withdraw' AND ref_type = ? AND ref_id = ?`,
    )
    .bind(kidId, SAVINGS_REF_TRANSFER, clientId)
    .first<{ id: number; delta_cents: number }>();
  if (earlier) {
    if (earlier.delta_cents === -amountCents) {
      const bal = await db
        .prepare('SELECT balance_cents, savings_cents FROM users WHERE id = ?')
        .bind(kidId)
        .first<{ balance_cents: number; savings_cents: number }>();
      return {
        ok: true,
        transferId: earlier.id,
        replay: true,
        amountCents,
        balanceCents: bal?.balance_cents ?? 0,
        savingsCents: bal?.savings_cents ?? 0,
      };
    }
    return { ok: false, reason: 'client_id_conflict' };
  }

  const user = await db
    .prepare("SELECT id FROM users WHERE id = ? AND role = 'kid' AND active = 1")
    .bind(kidId)
    .first<{ id: number }>();
  if (!user) return { ok: false, reason: 'not_found' };
  const recent = await db
    .prepare(
      `SELECT COUNT(*) AS count
       FROM savings_ledger
       WHERE kid_id = ? AND type IN ('deposit', 'withdraw') AND ref_type = ? AND created_at >= ?`,
    )
    .bind(kidId, SAVINGS_REF_TRANSFER, windowStart)
    .first<{ count: number }>();
  if ((recent?.count ?? 0) >= MAX_SAVINGS_TRANSFERS_PER_WINDOW) {
    return { ok: false, reason: 'too_many_requests' };
  }
  return { ok: false, reason: 'insufficient' };
}

/**
 * Claims all completed unclaimed Savings interest weeks for `kidId` in ONE atomic batch,
 * compounding the payout directly into `savings_ledger` (never Spendable) and recomputing
 * `users.savings_cents` (I7). Keyed by `(kid_id, 'interest', 'savings_interest_week', weekKey)`
 * so concurrent double-taps can never pay the same week twice.
 */
export async function redeemSavingsInterest(
  db: D1Database,
  input: { kidId: number; actorId: number; now: Date },
): Promise<RedeemSavingsInterestResult> {
  const { kidId, actorId, now } = input;
  const user = await db
    .prepare("SELECT id FROM users WHERE id = ? AND role = 'kid' AND active = 1")
    .bind(kidId)
    .first<{ id: number }>();
  if (!user) return { ok: false, reason: 'not_found' };

  const { evaluated, truncated } = await evaluateKidSavings(db, kidId, now);
  if (truncated || evaluated.claimableWeeks.length === 0) {
    return { ok: false, reason: 'nothing_to_redeem' };
  }

  const at = Math.floor(now.getTime() / 1000);
  const statements: D1PreparedStatement[] = evaluated.claimableWeeks.map((week) =>
    db
      .prepare(
        `INSERT INTO savings_ledger
           (kid_id, delta_cents, type, ref_type, ref_id, actor_id, created_at)
         VALUES (?, ?, 'interest', ?, ?, ?, ?)
         ON CONFLICT (kid_id, type, ref_type, ref_id) DO NOTHING`,
      )
      .bind(kidId, week.interestCents, SAVINGS_REF_INTEREST_WEEK, week.weekKey, actorId, at),
  );
  statements.push(
    db
      .prepare(
        `UPDATE users
         SET savings_cents = (SELECT COALESCE(SUM(delta_cents), 0) FROM savings_ledger
                              WHERE kid_id = users.id)
         WHERE id = ? AND role = 'kid'`,
      )
      .bind(kidId),
  );

  const results = await db.batch(statements);
  let redeemedCents = 0;
  const claimedKeys: string[] = [];
  for (let i = 0; i < evaluated.claimableWeeks.length; i += 1) {
    const res = results[i];
    if (res && res.meta.changes > 0) {
      const week = evaluated.claimableWeeks[i]!;
      redeemedCents += week.interestCents;
      claimedKeys.push(week.weekKey);
    }
  }

  if (claimedKeys.length === 0) {
    return { ok: false, reason: 'nothing_to_redeem' };
  }

  const bal = await db
    .prepare('SELECT savings_cents FROM users WHERE id = ?')
    .bind(kidId)
    .first<{ savings_cents: number }>();

  return {
    ok: true,
    redeemedCents,
    weeksCount: claimedKeys.length,
    weekKeys: claimedKeys,
    savingsCents: bal?.savings_cents ?? 0,
  };
}
