// Repository for Kid Investments / Time Vault CDs (migrations/0023_investments.sql, ADR 0034).
// Permanent.
//
// Why a dedicated repository: ADR 0003 keeps all SQL inside src/worker/repositories and enforces
// sibling isolation by scoping every read and write with kid_id. Every money movement executes in
// a single atomic db.batch() with UNIQUE (type, ref_type, ref_id) idempotency and recomputes
// users.balance_cents (ADR 0005, invariant I1).
import {
  computeInvestmentBonusCents,
  findInvestmentTerm,
  INVESTMENT_REF_BONUS,
  INVESTMENT_REF_BUY,
  INVESTMENT_REF_CANCEL,
  INVESTMENT_REF_PRINCIPAL,
  isPresetPrincipalCents,
  isValidGiftPrincipalCents,
  MAX_ACTIVE_INVESTMENTS,
  SECONDS_PER_DAY,
} from '../domain/investments';
import {
  SAVINGS_REF_CD_BUY,
  SAVINGS_REF_CD_REDEEM,
  type InvestmentBucket,
} from '../domain/savings';
import { evaluateKidSavings, SAVINGS_FAST_PATH_LIMIT, type RawSavingsRow } from './savings';

export type InvestmentStatus = 'active' | 'redeemed' | 'cancelled';

export interface InvestmentCard {
  id: number;
  kidId: number;
  principalCents: number;
  durationDays: number;
  bonusBps: number;
  bonusCents: number;
  maturityCents: number;
  fundingSource: InvestmentBucket;
  payoutDestination: InvestmentBucket | null;
  status: InvestmentStatus;
  /** True when a parent paid for this Time Vault (ADR 0045). Gifts cannot be cancelled early. */
  isGift: boolean;
  giftNote: string | null;
  createdAt: number;
  maturesAt: number;
  resolvedAt: number | null;
  matured: boolean;
}

export interface KidInvestmentTotals {
  investingCents: number;
  readyInvestmentsCount: number;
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

export interface KidInvestmentsPayload {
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

export type BuyInvestmentResult =
  | {
      ok: true;
      investmentId: number;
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
  | {
      ok: false;
      reason:
        | 'invalid_preset'
        | 'not_found'
        | 'insufficient'
        | 'max_active_reached'
        | 'client_id_conflict';
    };

export type RedeemInvestmentResult =
  | {
      ok: true;
      investmentId: number;
      destination: InvestmentBucket;
      principalCents: number;
      bonusCents: number;
      maturityCents: number;
      durationDays: number;
      balanceCents: number;
      savingsCents: number;
      investingCents: number;
    }
  | { ok: false; reason: 'not_found' | 'not_matured' | 'already_redeemed' | 'not_active' };

export type CancelInvestmentResult =
  | {
      ok: true;
      investmentId: number;
      principalCents: number;
      balanceCents: number;
      savingsCents: number;
      investingCents: number;
    }
  | { ok: false; reason: 'not_found' | 'already_matured' | 'not_active' | 'gift_locked' };

export type GiftInvestmentResult =
  | {
      ok: true;
      investmentId: number;
      replay: boolean;
      principalCents: number;
      durationDays: number;
      bonusCents: number;
      maturityCents: number;
      maturesAt: number;
      giftNote: string | null;
    }
  | {
      ok: false;
      reason: 'invalid_input' | 'not_found' | 'max_active_reached' | 'client_id_conflict';
    };

interface InvestmentRow {
  id: number;
  kid_id: number;
  principal_cents: number;
  duration_days: number;
  bonus_bps: number;
  bonus_cents: number;
  maturity_cents: number;
  funding_source: InvestmentBucket;
  payout_destination: InvestmentBucket | null;
  status: InvestmentStatus;
  is_gift: number;
  gift_note: string | null;
  created_at: number;
  matures_at: number;
  resolved_at: number | null;
}

function mapRow(r: InvestmentRow, nowEpoch: number): InvestmentCard {
  return {
    id: r.id,
    kidId: r.kid_id,
    principalCents: r.principal_cents,
    durationDays: r.duration_days,
    bonusBps: r.bonus_bps,
    bonusCents: r.bonus_cents,
    maturityCents: r.maturity_cents,
    fundingSource: r.funding_source,
    payoutDestination: r.payout_destination,
    status: r.status,
    isGift: r.is_gift === 1,
    giftNote: r.gift_note,
    createdAt: r.created_at,
    maturesAt: r.matures_at,
    resolvedAt: r.resolved_at,
    matured: r.status === 'active' && r.matures_at <= nowEpoch,
  };
}

export interface KidBalanceWithInvestments extends KidInvestmentTotals {
  balanceCents: number;
  savingsCents: number;
  savingsInterestReadyCents: number;
  savingsInterestReadyWeeks: number;
}

/**
 * Returns one kid's cached spendable and savings balances alongside active investing principal,
 * matured Time Vault count, and ready-to-redeem Savings interest in a single D1 batch (ADR 0002,
 * ADR 0034, ADR 0035).
 */
export async function getKidBalanceWithInvestments(
  db: D1Database,
  kidId: number,
  now: Date = new Date(),
): Promise<KidBalanceWithInvestments> {
  const at = Math.floor(now.getTime() / 1000);
  const [summaryRes, savingsRes] = await db.batch([
    db
      .prepare(
        `SELECT
           u.balance_cents AS balance_cents,
           u.savings_cents AS savings_cents,
           COALESCE(SUM(i.principal_cents), 0) AS investing_cents,
           COALESCE(SUM(CASE WHEN i.matures_at <= ? THEN 1 ELSE 0 END), 0) AS ready_count
         FROM users u
         LEFT JOIN investments i ON i.kid_id = u.id AND i.status = 'active'
         WHERE u.id = ?
         GROUP BY u.id`,
      )
      .bind(at, kidId),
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
  const row = (summaryRes?.results?.[0] ?? null) as {
    balance_cents: number;
    savings_cents: number;
    investing_cents: number;
    ready_count: number;
  } | null;
  const rawEvents = (savingsRes?.results ?? []) as RawSavingsRow[];
  const { evaluated } = await evaluateKidSavings(db, kidId, now, rawEvents);
  return {
    balanceCents: row?.balance_cents ?? 0,
    savingsCents: row?.savings_cents ?? 0,
    investingCents: row?.investing_cents ?? 0,
    readyInvestmentsCount: row?.ready_count ?? 0,
    savingsInterestReadyCents: evaluated.unclaimedInterestCents,
    savingsInterestReadyWeeks: evaluated.claimableWeeks.length,
  };
}

/**
 * Returns one kid's active investment principal total and count of matured (ready-to-redeem) CDs.
 * Uses the investments_kid_status_matures composite index (ADR 0002).
 */
export async function getKidInvestmentTotals(
  db: D1Database,
  kidId: number,
  now: Date = new Date(),
): Promise<KidInvestmentTotals> {
  const at = Math.floor(now.getTime() / 1000);
  const row = await db
    .prepare(
      `SELECT
         COALESCE(SUM(principal_cents), 0) AS investing_cents,
         COALESCE(SUM(CASE WHEN matures_at <= ? THEN 1 ELSE 0 END), 0) AS ready_count
       FROM investments
       WHERE kid_id = ? AND status = 'active'`,
    )
    .bind(at, kidId)
    .first<{ investing_cents: number; ready_count: number }>();
  return {
    investingCents: row?.investing_cents ?? 0,
    readyInvestmentsCount: row?.ready_count ?? 0,
  };
}

/**
 * Returns a map of kidId -> active investing principal cents across all active kids.
 * Used by Parent Home and Insights net-worth charts in a single indexed aggregate query.
 */
export async function getInvestingTotalsByKid(db: D1Database): Promise<Map<number, number>> {
  const { results } = await db
    .prepare(
      `SELECT kid_id, COALESCE(SUM(principal_cents), 0) AS investing_cents
       FROM investments
       WHERE status = 'active'
       GROUP BY kid_id`,
    )
    .all<{ kid_id: number; investing_cents: number }>();
  const map = new Map<number, number>();
  for (const r of results) {
    map.set(r.kid_id, r.investing_cents);
  }
  return map;
}

/**
 * Loads the kid's Investments screen payload: spendable & savings balances, active Time Vaults
 * (ready-to-redeem first, then soonest to mature), total currently investing, and lifetime bonus.
 */
export async function listKidInvestments(
  db: D1Database,
  kidId: number,
  now: Date = new Date(),
): Promise<KidInvestmentsPayload> {
  const at = Math.floor(now.getTime() / 1000);
  const [userRes, activeRes, bonusRes] = await db.batch([
    db
      .prepare('SELECT balance_cents, reserved_cents, savings_cents FROM users WHERE id = ?')
      .bind(kidId),
    db
      .prepare(
        `SELECT id, kid_id, principal_cents, duration_days, bonus_bps, bonus_cents,
                maturity_cents, funding_source, payout_destination, status,
                is_gift, gift_note, created_at, matures_at, resolved_at
         FROM investments
         WHERE kid_id = ? AND status = 'active'
         ORDER BY CASE WHEN matures_at <= ? THEN 0 ELSE 1 END ASC, matures_at ASC, id ASC
         LIMIT 50`,
      )
      .bind(kidId, at),
    db
      .prepare(
        `SELECT COALESCE(SUM(bonus_cents), 0) AS lifetime_bonus
         FROM investments
         WHERE kid_id = ? AND status = 'redeemed'`,
      )
      .bind(kidId),
  ]);

  const user = (userRes?.results?.[0] ?? null) as {
    balance_cents: number;
    reserved_cents: number;
    savings_cents: number;
  } | null;
  const activeRows = (activeRes?.results ?? []) as InvestmentRow[];
  const bonusRow = (bonusRes?.results?.[0] ?? null) as { lifetime_bonus: number } | null;

  const balanceCents = user?.balance_cents ?? 0;
  const reservedCents = user?.reserved_cents ?? 0;
  const availableCents = Math.max(0, balanceCents - reservedCents);
  const savingsCents = user?.savings_cents ?? 0;
  const active = activeRows.map((r) => mapRow(r, at));
  let investingCents = 0;
  let readyInvestmentsCount = 0;
  for (const cd of active) {
    investingCents += cd.principalCents;
    if (cd.matured) readyInvestmentsCount += 1;
  }

  return {
    balanceCents,
    reservedCents,
    availableCents,
    savingsCents,
    investingCents,
    readyInvestmentsCount,
    lifetimeBonusCents: bonusRow?.lifetime_bonus ?? 0,
    maxActive: MAX_ACTIVE_INVESTMENTS,
    serverNow: at,
    active,
  };
}

/**
 * Lists active parent-gifted Time Vaults that the kid has not yet dismissed from their Home screen
 * (ADR 0045). Uses the partial index `investments_kid_gift_undismissed` so empty households read
 * zero table rows on GET /api/me/home.
 */
export async function listUndismissedKidGiftedVaults(
  db: D1Database,
  kidId: number,
): Promise<HomeGiftedVault[]> {
  const { results } = await db
    .prepare(
      `SELECT i.id, i.principal_cents, i.duration_days, i.bonus_cents, i.maturity_cents,
              i.gift_note, i.created_at, i.matures_at,
              u.display_name AS gifted_by_name
       FROM investments i
       JOIN users u ON u.id = i.created_by
       WHERE i.kid_id = ? AND i.is_gift = 1 AND i.gift_dismissed_at IS NULL AND i.status = 'active'
       ORDER BY i.created_at DESC, i.id DESC
       LIMIT 20`,
    )
    .bind(kidId)
    .all<{
      id: number;
      principal_cents: number;
      duration_days: number;
      bonus_cents: number;
      maturity_cents: number;
      gift_note: string | null;
      created_at: number;
      matures_at: number;
      gifted_by_name: string;
    }>();
  return results.map((r) => ({
    id: r.id,
    principalCents: r.principal_cents,
    durationDays: r.duration_days,
    bonusCents: r.bonus_cents,
    maturityCents: r.maturity_cents,
    giftNote: r.gift_note,
    giftedByName: r.gifted_by_name,
    createdAt: r.created_at,
    maturesAt: r.matures_at,
  }));
}

/**
 * Dismisses a parent-gifted Time Vault notification from Kid Home (ADR 0045). Scoped strictly to
 * `kidId` and `is_gift = 1` so siblings and self-funded vaults answer `not_found` (404).
 * Idempotent: dismissing an already-dismissed gift preserves the original timestamp and answers ok.
 * Never touches `point_ledger`, `savings_ledger`, or cached balances.
 */
export async function dismissGiftedInvestment(
  db: D1Database,
  input: { investmentId: number; kidId: number; now: Date },
): Promise<{ ok: true } | { ok: false; reason: 'not_found' }> {
  const at = Math.floor(input.now.getTime() / 1000);
  const res = await db
    .prepare(
      `UPDATE investments
       SET gift_dismissed_at = COALESCE(gift_dismissed_at, ?)
       WHERE id = ? AND kid_id = ? AND is_gift = 1`,
    )
    .bind(at, input.investmentId, input.kidId)
    .run();
  if (res.meta.changes > 0) return { ok: true };
  return { ok: false, reason: 'not_found' };
}

/**
 * Opens a new fixed-term Time Vault (CD) atomically from either Spendable or Savings (ADR 0005,
 * ADR 0034, ADR 0035).
 *
 * Enforces in one batch:
 * 1. Kid is active, holds fewer than MAX_ACTIVE_INVESTMENTS active vaults, and has sufficient
 *    funds in the chosen source (`balance_cents - reserved_cents` for Spendable, `savings_cents`
 *    for Savings).
 * 2. Deducts principal from the chosen append-only ledger (`point_ledger` or `savings_ledger`).
 * 3. Recomputes the affected cached balance projection (`balance_cents` I1 or `savings_cents` I7).
 *
 * `actorId` is always the signed-in user (parent ID during View as kid preview, ADR 0022).
 */
export async function buyInvestment(
  db: D1Database,
  input: {
    kidId: number;
    actorId: number;
    principalCents: number;
    durationDays: number;
    source?: InvestmentBucket;
    clientId: string;
    now: Date;
  },
): Promise<BuyInvestmentResult> {
  const { kidId, actorId, principalCents, durationDays, clientId } = input;
  const source: InvestmentBucket = input.source ?? 'spendable';
  const term = findInvestmentTerm(durationDays);
  if (!isPresetPrincipalCents(principalCents) || !term) {
    return { ok: false, reason: 'invalid_preset' };
  }

  const bonusCents = computeInvestmentBonusCents(principalCents, term.bonusBps);
  const maturityCents = principalCents + bonusCents;
  const at = Math.floor(input.now.getTime() / 1000);
  const maturesAt = at + durationDays * SECONDS_PER_DAY;
  const note = `${durationDays}-day Time Vault`;

  const fundCheckSql =
    source === 'savings' ? 'u.savings_cents >= ?' : '(u.balance_cents - u.reserved_cents) >= ?';

  const debitStatements: D1PreparedStatement[] =
    source === 'savings'
      ? [
          db
            .prepare(
              `INSERT INTO savings_ledger
                 (kid_id, delta_cents, type, ref_type, ref_id, actor_id, created_at)
               SELECT kid_id, -principal_cents, 'cd_buy', ?, CAST(id AS TEXT), created_by, created_at
               FROM investments
               WHERE client_id = ? AND kid_id = ? AND principal_cents = ? AND duration_days = ?
                 AND funding_source = 'savings'
               ON CONFLICT (kid_id, type, ref_type, ref_id) DO NOTHING`,
            )
            .bind(SAVINGS_REF_CD_BUY, clientId, kidId, principalCents, durationDays),
          db
            .prepare(
              `UPDATE users
               SET savings_cents = (SELECT COALESCE(SUM(delta_cents), 0) FROM savings_ledger
                                    WHERE kid_id = users.id)
               WHERE id = ? AND role = 'kid'`,
            )
            .bind(kidId),
        ]
      : [
          db
            .prepare(
              `INSERT INTO point_ledger
                 (kid_id, delta_cents, type, ref_type, ref_id, reason, note, actor_id, created_at)
               SELECT kid_id, -principal_cents, 'adjustment', ?, id, 'CD investment', ?, created_by, created_at
               FROM investments
               WHERE client_id = ? AND kid_id = ? AND principal_cents = ? AND duration_days = ?
                 AND funding_source = 'spendable'
               ON CONFLICT (type, ref_type, ref_id) DO NOTHING`,
            )
            .bind(INVESTMENT_REF_BUY, note, clientId, kidId, principalCents, durationDays),
          db
            .prepare(
              `UPDATE users
               SET balance_cents = (SELECT COALESCE(SUM(delta_cents), 0) FROM point_ledger
                                    WHERE kid_id = users.id)
               WHERE id = ? AND role = 'kid'`,
            )
            .bind(kidId),
        ];

  const [insert] = await db.batch([
    db
      .prepare(
        `INSERT INTO investments
           (kid_id, principal_cents, duration_days, bonus_bps, bonus_cents, maturity_cents,
            funding_source, status, client_id, created_by, created_at, matures_at)
         SELECT u.id, ?, ?, ?, ?, ?, ?, 'active', ?, ?, ?, ?
         FROM users u
         WHERE u.id = ? AND u.role = 'kid' AND u.active = 1
           AND ${fundCheckSql}
           AND (SELECT COUNT(*) FROM investments WHERE kid_id = u.id AND status = 'active') < ?
         ON CONFLICT (client_id) DO NOTHING`,
      )
      .bind(
        principalCents,
        durationDays,
        term.bonusBps,
        bonusCents,
        maturityCents,
        source,
        clientId,
        actorId,
        at,
        maturesAt,
        kidId,
        principalCents,
        MAX_ACTIVE_INVESTMENTS,
      ),
    ...debitStatements,
  ]);

  if (insert && insert.meta.changes > 0) {
    const [balRow, totals] = await Promise.all([
      db
        .prepare('SELECT balance_cents, savings_cents FROM users WHERE id = ?')
        .bind(kidId)
        .first<{ balance_cents: number; savings_cents: number }>(),
      getKidInvestmentTotals(db, kidId, input.now),
    ]);
    return {
      ok: true,
      investmentId: insert.meta.last_row_id,
      replay: false,
      source,
      principalCents,
      bonusCents,
      maturityCents,
      maturesAt,
      balanceCents: balRow?.balance_cents ?? 0,
      savingsCents: balRow?.savings_cents ?? 0,
      investingCents: totals.investingCents,
    };
  }

  // Nothing was inserted: either an idempotent replay, client_id conflict, cap, or funds issue.
  const earlier = await db
    .prepare(
      `SELECT id, kid_id, principal_cents, duration_days, bonus_cents, maturity_cents, matures_at,
              funding_source
       FROM investments
       WHERE client_id = ?`,
    )
    .bind(clientId)
    .first<{
      id: number;
      kid_id: number;
      principal_cents: number;
      duration_days: number;
      bonus_cents: number;
      maturity_cents: number;
      matures_at: number;
      funding_source: InvestmentBucket;
    }>();
  if (earlier) {
    if (
      earlier.kid_id === kidId &&
      earlier.principal_cents === principalCents &&
      earlier.duration_days === durationDays &&
      earlier.funding_source === source
    ) {
      const [balRow, totals] = await Promise.all([
        db
          .prepare('SELECT balance_cents, savings_cents FROM users WHERE id = ?')
          .bind(kidId)
          .first<{ balance_cents: number; savings_cents: number }>(),
        getKidInvestmentTotals(db, kidId, input.now),
      ]);
      return {
        ok: true,
        investmentId: earlier.id,
        replay: true,
        source: earlier.funding_source,
        principalCents: earlier.principal_cents,
        bonusCents: earlier.bonus_cents,
        maturityCents: earlier.maturity_cents,
        maturesAt: earlier.matures_at,
        balanceCents: balRow?.balance_cents ?? 0,
        savingsCents: balRow?.savings_cents ?? 0,
        investingCents: totals.investingCents,
      };
    }
    return { ok: false, reason: 'client_id_conflict' };
  }

  const check = await db
    .prepare(
      `SELECT u.id, u.balance_cents, u.reserved_cents, u.savings_cents,
              (SELECT COUNT(*) FROM investments WHERE kid_id = u.id AND status = 'active') AS active_count
       FROM users u
       WHERE u.id = ? AND u.role = 'kid' AND u.active = 1`,
    )
    .bind(kidId)
    .first<{
      id: number;
      balance_cents: number;
      reserved_cents: number;
      savings_cents: number;
      active_count: number;
    }>();
  if (!check) return { ok: false, reason: 'not_found' };
  if (check.active_count >= MAX_ACTIVE_INVESTMENTS) {
    return { ok: false, reason: 'max_active_reached' };
  }
  return { ok: false, reason: 'insufficient' };
}

/**
 * Redeems a matured Time Vault in ONE atomic batch to either Spendable or Savings (ADR 0034,
 * ADR 0035):
 * 1. Marks status = 'redeemed' and payout_destination only if still active AND `matures_at <= now`.
 * 2. Credits principal + bonus to `point_ledger` (Spendable) OR full maturity payout to
 *    `savings_ledger` (Savings).
 * 3. Recomputes the affected cached balance (`users.balance_cents` I1 or `users.savings_cents` I7).
 */
export async function redeemInvestment(
  db: D1Database,
  input: {
    investmentId: number;
    kidId: number;
    actorId: number;
    destination?: InvestmentBucket;
    now: Date;
  },
): Promise<RedeemInvestmentResult> {
  const { investmentId, kidId, actorId } = input;
  const destination: InvestmentBucket = input.destination ?? 'spendable';
  const at = Math.floor(input.now.getTime() / 1000);

  const creditStatements: D1PreparedStatement[] =
    destination === 'savings'
      ? [
          db
            .prepare(
              `INSERT INTO savings_ledger
                 (kid_id, delta_cents, type, ref_type, ref_id, actor_id, created_at)
               SELECT kid_id, maturity_cents, 'cd_redeem', ?, CAST(id AS TEXT), resolved_by, resolved_at
               FROM investments
               WHERE id = ? AND kid_id = ? AND status = 'redeemed' AND payout_destination = 'savings'
               ON CONFLICT (kid_id, type, ref_type, ref_id) DO NOTHING`,
            )
            .bind(SAVINGS_REF_CD_REDEEM, investmentId, kidId),
          db
            .prepare(
              `UPDATE users
               SET savings_cents = (SELECT COALESCE(SUM(delta_cents), 0) FROM savings_ledger
                                    WHERE kid_id = users.id)
               WHERE id = ? AND role = 'kid'`,
            )
            .bind(kidId),
        ]
      : [
          db
            .prepare(
              `INSERT INTO point_ledger
                 (kid_id, delta_cents, type, ref_type, ref_id, reason, note, actor_id, created_at)
               SELECT kid_id, principal_cents, 'refund', ?, id, 'CD matured',
                      duration_days || '-day Time Vault', resolved_by, resolved_at
               FROM investments
               WHERE id = ? AND kid_id = ? AND status = 'redeemed' AND payout_destination = 'spendable'
               ON CONFLICT (type, ref_type, ref_id) DO NOTHING`,
            )
            .bind(INVESTMENT_REF_PRINCIPAL, investmentId, kidId),
          db
            .prepare(
              `INSERT INTO point_ledger
                 (kid_id, delta_cents, type, ref_type, ref_id, reason, note, actor_id, created_at)
               SELECT kid_id, bonus_cents, 'adjustment', ?, id, 'CD bonus',
                      duration_days || '-day Time Vault', resolved_by, resolved_at
               FROM investments
               WHERE id = ? AND kid_id = ? AND status = 'redeemed' AND payout_destination = 'spendable'
               ON CONFLICT (type, ref_type, ref_id) DO NOTHING`,
            )
            .bind(INVESTMENT_REF_BONUS, investmentId, kidId),
          db
            .prepare(
              `UPDATE users
               SET balance_cents = (SELECT COALESCE(SUM(delta_cents), 0) FROM point_ledger
                                    WHERE kid_id = users.id)
               WHERE id = ? AND role = 'kid'`,
            )
            .bind(kidId),
        ];

  const [mark] = await db.batch([
    db
      .prepare(
        `UPDATE investments
         SET status = 'redeemed',
             payout_destination = ?,
             resolved_at = ?,
             resolved_by = ?,
             gift_dismissed_at = CASE WHEN is_gift = 1 THEN COALESCE(gift_dismissed_at, ?) ELSE gift_dismissed_at END
         WHERE id = ? AND kid_id = ? AND status = 'active' AND matures_at <= ?`,
      )
      .bind(destination, at, actorId, at, investmentId, kidId, at),
    ...creditStatements,
  ]);

  if (mark && mark.meta.changes > 0) {
    const [row, balRow, totals] = await Promise.all([
      db
        .prepare(
          `SELECT principal_cents, bonus_cents, maturity_cents, duration_days
           FROM investments WHERE id = ? AND kid_id = ?`,
        )
        .bind(investmentId, kidId)
        .first<{
          principal_cents: number;
          bonus_cents: number;
          maturity_cents: number;
          duration_days: number;
        }>(),
      db
        .prepare('SELECT balance_cents, savings_cents FROM users WHERE id = ?')
        .bind(kidId)
        .first<{ balance_cents: number; savings_cents: number }>(),
      getKidInvestmentTotals(db, kidId, input.now),
    ]);
    return {
      ok: true,
      investmentId,
      destination,
      principalCents: row?.principal_cents ?? 0,
      bonusCents: row?.bonus_cents ?? 0,
      maturityCents: row?.maturity_cents ?? 0,
      durationDays: row?.duration_days ?? 0,
      balanceCents: balRow?.balance_cents ?? 0,
      savingsCents: balRow?.savings_cents ?? 0,
      investingCents: totals.investingCents,
    };
  }

  const existing = await db
    .prepare('SELECT status, matures_at FROM investments WHERE id = ? AND kid_id = ?')
    .bind(investmentId, kidId)
    .first<{ status: InvestmentStatus; matures_at: number }>();
  if (!existing) return { ok: false, reason: 'not_found' };
  if (existing.status === 'active' && existing.matures_at > at) {
    return { ok: false, reason: 'not_matured' };
  }
  if (existing.status === 'redeemed') return { ok: false, reason: 'already_redeemed' };
  return { ok: false, reason: 'not_active' };
}

/**
 * Creates a parent-gifted Time Vault for a kid in ONE atomic INSERT (ADR 0045, Issue #36).
 *
 * A gift never touches `point_ledger`, `savings_ledger`, or the kid's cached balances, because the
 * kid does not pay for it (I1 and I7 stay exact). The principal enters the kid's books as earned
 * income at `created_at` (Insights read it from this row) and `users.balance_cents` /
 * `users.savings_cents` only change when the kid redeems at maturity, through the same append-only
 * principal and bonus rows as a self-funded Time Vault. Gifts follow the same 10-active cap.
 * `funding_source` keeps its default 'spendable' so the existing CHECK constraint is untouched.
 *
 * `actorId` is the signed-in parent; it is recorded as `created_by`.
 */
export async function giftInvestment(
  db: D1Database,
  input: {
    kidId: number;
    actorId: number;
    principalCents: number;
    durationDays: number;
    giftNote: string | null;
    clientId: string;
    now: Date;
  },
): Promise<GiftInvestmentResult> {
  const { kidId, actorId, principalCents, durationDays, giftNote, clientId } = input;
  const term = findInvestmentTerm(durationDays);
  if (!isValidGiftPrincipalCents(principalCents) || !term) {
    return { ok: false, reason: 'invalid_input' };
  }

  const bonusCents = computeInvestmentBonusCents(principalCents, term.bonusBps);
  const maturityCents = principalCents + bonusCents;
  const at = Math.floor(input.now.getTime() / 1000);
  const maturesAt = at + durationDays * SECONDS_PER_DAY;

  const insert = await db
    .prepare(
      `INSERT INTO investments
         (kid_id, principal_cents, duration_days, bonus_bps, bonus_cents, maturity_cents,
          funding_source, status, is_gift, gift_note, client_id, created_by, created_at, matures_at)
       SELECT u.id, ?, ?, ?, ?, ?, 'spendable', 'active', 1, ?, ?, ?, ?, ?
       FROM users u
       WHERE u.id = ? AND u.role = 'kid' AND u.active = 1
         AND (SELECT COUNT(*) FROM investments WHERE kid_id = u.id AND status = 'active') < ?
       ON CONFLICT (client_id) DO NOTHING`,
    )
    .bind(
      principalCents,
      durationDays,
      term.bonusBps,
      bonusCents,
      maturityCents,
      giftNote,
      clientId,
      actorId,
      at,
      maturesAt,
      kidId,
      MAX_ACTIVE_INVESTMENTS,
    )
    .run();

  if (insert.meta.changes > 0) {
    return {
      ok: true,
      investmentId: insert.meta.last_row_id,
      replay: false,
      principalCents,
      durationDays,
      bonusCents,
      maturityCents,
      maturesAt,
      giftNote,
    };
  }

  // Nothing was inserted: an idempotent replay, a client_id conflict, an unknown kid, or the cap.
  const earlier = await db
    .prepare(
      `SELECT id, kid_id, principal_cents, duration_days, bonus_cents, maturity_cents, matures_at,
              is_gift, gift_note
       FROM investments
       WHERE client_id = ?`,
    )
    .bind(clientId)
    .first<{
      id: number;
      kid_id: number;
      principal_cents: number;
      duration_days: number;
      bonus_cents: number;
      maturity_cents: number;
      matures_at: number;
      is_gift: number;
      gift_note: string | null;
    }>();
  if (earlier) {
    if (
      earlier.is_gift === 1 &&
      earlier.kid_id === kidId &&
      earlier.principal_cents === principalCents &&
      earlier.duration_days === durationDays &&
      earlier.gift_note === giftNote
    ) {
      return {
        ok: true,
        investmentId: earlier.id,
        replay: true,
        principalCents: earlier.principal_cents,
        durationDays: earlier.duration_days,
        bonusCents: earlier.bonus_cents,
        maturityCents: earlier.maturity_cents,
        maturesAt: earlier.matures_at,
        giftNote: earlier.gift_note,
      };
    }
    return { ok: false, reason: 'client_id_conflict' };
  }

  const kid = await db
    .prepare(`SELECT id FROM users WHERE id = ? AND role = 'kid' AND active = 1`)
    .bind(kidId)
    .first<{ id: number }>();
  return { ok: false, reason: kid ? 'max_active_reached' : 'not_found' };
}

/**
 * Cancels an unmatured Time Vault early in ONE atomic batch, returning 100% of original principal
 * to Spendable and forfeiting the bonus. Refuses if the CD has already matured so a kid cannot
 * lose an earned bonus by mistake. Parent-gifted Time Vaults are locked until maturity (ADR 0045),
 * so cancelling one answers `gift_locked`.
 */
export async function cancelInvestment(
  db: D1Database,
  input: { investmentId: number; kidId: number; actorId: number; now: Date },
): Promise<CancelInvestmentResult> {
  const { investmentId, kidId, actorId } = input;
  const at = Math.floor(input.now.getTime() / 1000);

  const [mark] = await db.batch([
    db
      .prepare(
        `UPDATE investments
         SET status = 'cancelled', resolved_at = ?, resolved_by = ?
         WHERE id = ? AND kid_id = ? AND status = 'active' AND matures_at > ? AND is_gift = 0`,
      )
      .bind(at, actorId, investmentId, kidId, at),
    db
      .prepare(
        `INSERT INTO point_ledger
           (kid_id, delta_cents, type, ref_type, ref_id, reason, note, actor_id, created_at)
         SELECT kid_id, principal_cents, 'refund', ?, id, 'CD cancelled',
                duration_days || '-day Time Vault', resolved_by, resolved_at
         FROM investments
         WHERE id = ? AND kid_id = ? AND status = 'cancelled'
         ON CONFLICT (type, ref_type, ref_id) DO NOTHING`,
      )
      .bind(INVESTMENT_REF_CANCEL, investmentId, kidId),
    db
      .prepare(
        `UPDATE users
         SET balance_cents = (SELECT COALESCE(SUM(delta_cents), 0) FROM point_ledger
                              WHERE kid_id = users.id)
         WHERE id = ? AND role = 'kid'`,
      )
      .bind(kidId),
  ]);

  if (mark && mark.meta.changes > 0) {
    const [row, balRow, totals] = await Promise.all([
      db
        .prepare('SELECT principal_cents FROM investments WHERE id = ? AND kid_id = ?')
        .bind(investmentId, kidId)
        .first<{ principal_cents: number }>(),
      db
        .prepare('SELECT balance_cents, savings_cents FROM users WHERE id = ?')
        .bind(kidId)
        .first<{ balance_cents: number; savings_cents: number }>(),
      getKidInvestmentTotals(db, kidId, input.now),
    ]);
    return {
      ok: true,
      investmentId,
      principalCents: row?.principal_cents ?? 0,
      balanceCents: balRow?.balance_cents ?? 0,
      savingsCents: balRow?.savings_cents ?? 0,
      investingCents: totals.investingCents,
    };
  }

  const existing = await db
    .prepare('SELECT status, matures_at, is_gift FROM investments WHERE id = ? AND kid_id = ?')
    .bind(investmentId, kidId)
    .first<{ status: InvestmentStatus; matures_at: number; is_gift: number }>();
  if (!existing) return { ok: false, reason: 'not_found' };
  if (existing.status === 'active' && existing.is_gift === 1 && existing.matures_at > at) {
    return { ok: false, reason: 'gift_locked' };
  }
  if (existing.status === 'active' && existing.matures_at <= at) {
    return { ok: false, reason: 'already_matured' };
  }
  return { ok: false, reason: 'not_active' };
}
