// Fixed constants and pure weekly interest evaluation for Kid Savings Accounts (ADR 0035).
// Permanent.
//
// Why pure logic separated from SQL: computing time-weighted Mon–Sun average balances across
// America/New_York boundaries (including DST transitions), capping each moment at $500, and
// stacking unclaimed weeks can be unit-tested exhaustively without a database or real clock.
import { getTimeZone, localDate } from './recurrence';

/** Weekly interest rate in basis points: 100 bps = 1% per completed Mon–Sun week (1¢ per $1). */
export const SAVINGS_WEEKLY_RATE_BPS = 100;

/** Maximum Savings balance that earns weekly interest ($500.00 = $5.00/week max payout per kid). */
export const SAVINGS_INTEREST_CAP_CENTS = 50_000;

/** Maximum single Savings deposit or withdrawal amount ($1,000.00, matching transfer bounds). */
export const SAVINGS_MAX_TRANSFER_CENTS = 100_000;

/** point_ledger ref_type values for internal Spendable <-> Savings moves (not earned or spent). */
export const SAVINGS_POINT_REF_DEPOSIT = 'savings_deposit';
export const SAVINGS_POINT_REF_WITHDRAW = 'savings_withdraw';

/** savings_ledger ref_type values for transfers, auto-save sweeps, weekly interest claims, and CD interoperability. */
export const SAVINGS_REF_TRANSFER = 'savings_transfer';
export const SAVINGS_REF_AUTO_SAVE = 'auto_save';
export const SAVINGS_REF_INTEREST_WEEK = 'savings_interest_week';
export const SAVINGS_REF_CD_BUY = 'investment_buy';
export const SAVINGS_REF_CD_REDEEM = 'investment_redeem';

export const AUTO_SAVE_MODES = ['off', 'percent', 'keep_spendable'] as const;
export type AutoSaveMode = (typeof AUTO_SAVE_MODES)[number];
export const MAX_AUTO_SAVE_KEEP_CENTS = SAVINGS_MAX_TRANSFER_CENTS;

export interface AutoSaveConfig {
  mode: AutoSaveMode;
  /** Integer 1..100 for 'percent', integer cents 0..100_000 for 'keep_spendable', or 0 for 'off'. */
  value: number;
}

/**
 * Pure integer-cent calculation for how much to auto-sweep into Savings after crediting
 * `earnedCents` (leaving `availableAfterCreditCents` available in Spendable).
 */
export function computeAutoSaveCents(
  config: AutoSaveConfig,
  earnedCents: number,
  availableAfterCreditCents: number,
): number {
  const safeEarned = Math.max(0, Math.trunc(earnedCents));
  const safeAvail = Math.max(0, Math.trunc(availableAfterCreditCents));
  if (safeEarned <= 0 || safeAvail <= 0) return 0;
  if (config.mode === 'percent') {
    const pct = Math.max(0, Math.min(100, Math.trunc(config.value)));
    return Math.min(safeAvail, Math.floor((safeEarned * pct) / 100));
  }
  if (config.mode === 'keep_spendable') {
    const keep = Math.max(0, Math.trunc(config.value));
    return Math.min(safeAvail, Math.max(0, safeAvail - keep));
  }
  return 0;
}

export type SavingsLedgerType = 'deposit' | 'withdraw' | 'interest' | 'cd_buy' | 'cd_redeem';
export type InvestmentBucket = 'spendable' | 'savings';

/** True when a point_ledger ref_type is an internal Spendable <-> Savings transfer. */
export function isSavingsPointTransferRefType(refType: string): boolean {
  return refType === SAVINGS_POINT_REF_DEPOSIT || refType === SAVINGS_POINT_REF_WITHDRAW;
}

/** Minimal savings_ledger row shape needed for pure weekly interest evaluation. */
export interface SavingsLedgerEvent {
  id: number;
  deltaCents: number;
  type: SavingsLedgerType;
  refType: string;
  refId: string;
  createdAt: number;
}

/** One completed Mon–Sun week with claimable weekly interest. */
export interface ClaimableSavingsWeek {
  /** Monday YYYY-MM-DD in America/New_York identifying the completed week. */
  weekKey: string;
  /** Sunday YYYY-MM-DD in America/New_York (inclusive end of that week). */
  weekEndDate: string;
  /** Time-weighted average Savings balance across that Mon–Sun week, in cents. */
  averageBalanceCents: number;
  /** Time-weighted average balance after capping every moment at $500.00, in cents. */
  qualifyingCents: number;
  /** Exact integer-cent interest earned for this week (1¢ per whole qualifying dollar). */
  interestCents: number;
}

/** Complete lazy-evaluated interest state for a kid's Savings account at `now`. */
export interface SavingsInterestEvaluation {
  /** Current Savings balance reconstructed from ordered savings_ledger rows. */
  savingsCents: number;
  /** Monday YYYY-MM-DD of the current in-progress America/New_York week. */
  currentWeekKey: string;
  /** Exact UTC epoch second of current week's Monday 00:00:00 America/New_York. */
  currentWeekStart: number;
  /** Projected Mon–Sun time-weighted average qualifying balance if current balance holds through Sunday. */
  currentWeekAvgCents: number;
  /** Projected Monday interest if the kid keeps their current Savings balance through Sunday. */
  projectedInterestCents: number;
  /** Exact UTC epoch second of next Monday 00:00:00 America/New_York. */
  nextPayoutAt: number;
  /** All completed unclaimed weeks with interestCents > 0, oldest first. */
  claimableWeeks: ClaimableSavingsWeek[];
  /** Sum of interestCents across all claimableWeeks. */
  unclaimedInterestCents: number;
  /** Total interest already redeemed into Savings over all time. */
  lifetimeInterestCents: number;
}

const MS_PER_DAY = 86_400_000;

/** Converts YYYY-MM-DD to whole days since 1970-01-01 (DST-free). */
function toDayNumber(ymd: string): number {
  const [y = 1970, m = 1, d = 1] = ymd.split('-').map(Number);
  return Date.UTC(y, m - 1, d) / MS_PER_DAY;
}

/** Converts whole days since 1970-01-01 back to YYYY-MM-DD. */
function fromDayNumber(dayNum: number): string {
  return new Date(dayNum * MS_PER_DAY).toISOString().slice(0, 10);
}

/** Shifts a YYYY-MM-DD calendar date by `deltaDays`. */
export function shiftYmd(ymd: string, deltaDays: number): string {
  return fromDayNumber(toDayNumber(ymd) + deltaDays);
}

/** Returns the Monday YYYY-MM-DD of the Mon–Sun calendar week containing `ymd`. */
export function mondayOfWeek(ymd: string): string {
  const dayNum = toDayNumber(ymd);
  // 1970-01-01 was a Thursday (ISO weekday 4). ((dayNum + 3) mod 7) maps Mon->0 ... Sun->6.
  const offsetFromMonday = (((dayNum + 3) % 7) + 7) % 7;
  return fromDayNumber(dayNum - offsetFromMonday);
}

// Reuse one Intl.DateTimeFormat per time zone across all weekly boundary calculations (avoids per-week CPU overhead).
const midnightFormatters = new Map<string, Intl.DateTimeFormat>();

function midnightFormatterFor(tz: string): Intl.DateTimeFormat {
  let fmt = midnightFormatters.get(tz);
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
    midnightFormatters.set(tz, fmt);
  }
  return fmt;
}

/**
 * Turns a local household calendar day (YYYY-MM-DD) into the exact UTC epoch second at
 * local midnight (00:00:00), handling DST transitions cleanly.
 */
export function nyMidnightEpoch(ymd: string, tz: string = getTimeZone()): number {
  const [y = 1970, m = 1, d = 1] = ymd.split('-').map(Number);
  const formatter = midnightFormatterFor(tz);
  let guessMs = Date.UTC(y, m - 1, d, 0, 0, 0);
  for (let i = 0; i < 2; i += 1) {
    const parts = formatter.formatToParts(new Date(guessMs));
    const get = (type: string) => Number(parts.find((p) => p.type === type)?.value ?? 0);
    // Normalize hour 24 -> 0 so an ICU build that emits "24" for midnight cannot shift back 24h.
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
 * Exact integer-cent weekly interest formula (ADR 0035):
 * 1% per completed Mon–Sun week on the time-weighted average qualifying balance, capped at $500.
 */
export function computeWeeklySavingsInterestCents(averageBalanceCents: number): {
  qualifyingCents: number;
  interestCents: number;
} {
  const safeAvg = Math.max(0, Math.trunc(averageBalanceCents));
  const qualifyingCents = Math.min(safeAvg, SAVINGS_INTEREST_CAP_CENTS);
  // 100 bps = 1% = 1 cent per full 100 cents ($1.00). Floor guarantees exact integer cents.
  const interestCents = Math.floor((qualifyingCents * SAVINGS_WEEKLY_RATE_BPS) / 10_000);
  return { qualifyingCents, interestCents };
}

/** Optional pre-aggregated bounds when evaluating a post-cutoff slice of `savings_ledger`. */
export interface EvaluateSavingsOptions {
  /** Exact Savings balance strictly before `startWeekKey` (Monday 00:00 ET), in cents. */
  openingBalanceCents?: number;
  /** Earliest Monday YYYY-MM-DD to evaluate (defaults to the week of `events[0]`). */
  startWeekKey?: string;
  /** Already-claimed week keys from outside the scanned event slice. */
  claimedWeekKeys?: ReadonlySet<string>;
  /** Lifetime redeemed interest across all time (when events are sliced to a cutoff). */
  lifetimeInterestCents?: number;
  /** Exact total Savings balance across all time (when events are sliced to a cutoff). */
  totalBalanceCents?: number;
}

/**
 * Evaluates a kid's ordered savings_ledger history (sorted by createdAt ASC, id ASC) at `now`:
 * - Identifies every completed Mon–Sun America/New_York week not yet claimed via
 *   `type = 'interest' AND ref_type = 'savings_interest_week'`.
 * - Computes each completed week's exact time-weighted average balance across [Mon 00:00, next Mon 00:00),
 *   capping each sub-interval at $500.00 so brief spikes above $500 cannot inflate the weekly average.
 * - Computes the current in-progress week's projected Mon–Sun average and Monday payout assuming
 *   the kid holds their current balance through Sunday night.
 */
export function evaluateSavingsInterest(
  events: readonly SavingsLedgerEvent[],
  now: Date,
  options?: EvaluateSavingsOptions,
): SavingsInterestEvaluation {
  const nowSec = Math.floor(now.getTime() / 1000);
  const todayYmd = localDate(now);
  const currentWeekKey = mondayOfWeek(todayYmd);
  const currentWeekStart = nyMidnightEpoch(currentWeekKey);
  const nextWeekKey = shiftYmd(currentWeekKey, 7);
  const nextPayoutAt = nyMidnightEpoch(nextWeekKey);

  // Track already-claimed week keys and lifetime redeemed interest in a single pass.
  const claimedWeekKeys = new Set<string>(options?.claimedWeekKeys);
  const openingBalanceCents = options?.openingBalanceCents ?? 0;
  let scannedInterestCents = 0;
  let scannedDeltaCents = 0;
  for (const ev of events) {
    scannedDeltaCents += ev.deltaCents;
    if (ev.type === 'interest') {
      scannedInterestCents += ev.deltaCents;
      if (ev.refType === SAVINGS_REF_INTEREST_WEEK) {
        claimedWeekKeys.add(ev.refId);
      }
    }
  }
  const lifetimeInterestCents = options?.lifetimeInterestCents ?? scannedInterestCents;
  const totalBalanceCents = options?.totalBalanceCents ?? openingBalanceCents + scannedDeltaCents;

  if (events.length === 0 && openingBalanceCents <= 0) {
    return {
      savingsCents: Math.max(0, totalBalanceCents),
      currentWeekKey,
      currentWeekStart,
      currentWeekAvgCents: 0,
      projectedInterestCents: 0,
      nextPayoutAt,
      claimableWeeks: [],
      unclaimedInterestCents: 0,
      lifetimeInterestCents,
    };
  }

  // Start walking from the provided cutoff week or the Monday of the week containing the earliest event.
  let weekKey: string;
  if (options?.startWeekKey) {
    weekKey = options.startWeekKey;
  } else if (events.length > 0) {
    const firstEventYmd = localDate(new Date(events[0]!.createdAt * 1000));
    weekKey = mondayOfWeek(firstEventYmd);
  } else {
    weekKey = currentWeekKey;
  }
  let weekStart = nyMidnightEpoch(weekKey);

  // Walk events chronologically in O(N + W) time using BigInt cent-seconds for zero float drift.
  let idx = 0;
  let runningBalance = openingBalanceCents;

  // Advance any events strictly before the initial weekStart (defensive, usually 0).
  while (idx < events.length && events[idx]!.createdAt < weekStart) {
    runningBalance += events[idx]!.deltaCents;
    idx += 1;
  }

  const claimableWeeks: ClaimableSavingsWeek[] = [];
  let unclaimedInterestCents = 0;

  // Evaluate every strictly completed Mon–Sun week before currentWeekKey.
  while (weekKey < currentWeekKey) {
    const nextKey = shiftYmd(weekKey, 7);
    const weekEnd = nyMidnightEpoch(nextKey);
    let cursor = weekStart;
    let weightedRaw = 0n;
    let weightedCapped = 0n;

    while (idx < events.length && events[idx]!.createdAt < weekEnd) {
      const ev = events[idx]!;
      const evTime = Math.max(cursor, ev.createdAt);
      const dt = BigInt(evTime - cursor);
      if (dt > 0n) {
        const rawBal = Math.max(0, runningBalance);
        const capBal = Math.min(rawBal, SAVINGS_INTEREST_CAP_CENTS);
        weightedRaw += BigInt(rawBal) * dt;
        weightedCapped += BigInt(capBal) * dt;
      }
      runningBalance += ev.deltaCents;
      cursor = evTime;
      idx += 1;
    }

    const tailDt = BigInt(Math.max(0, weekEnd - cursor));
    if (tailDt > 0n) {
      const rawBal = Math.max(0, runningBalance);
      const capBal = Math.min(rawBal, SAVINGS_INTEREST_CAP_CENTS);
      weightedRaw += BigInt(rawBal) * tailDt;
      weightedCapped += BigInt(capBal) * tailDt;
    }

    if (!claimedWeekKeys.has(weekKey)) {
      const weekDuration = BigInt(Math.max(1, weekEnd - weekStart));
      const averageBalanceCents = Number(weightedRaw / weekDuration);
      const qualifyingCents = Number(weightedCapped / weekDuration);
      const { interestCents } = computeWeeklySavingsInterestCents(qualifyingCents);
      if (interestCents > 0) {
        claimableWeeks.push({
          weekKey,
          weekEndDate: shiftYmd(weekKey, 6),
          averageBalanceCents,
          qualifyingCents,
          interestCents,
        });
        unclaimedInterestCents += interestCents;
      }
    }

    weekKey = nextKey;
    weekStart = weekEnd;
  }

  // Advance any events strictly before currentWeekStart (handles synthetic future-event clocks).
  while (idx < events.length && events[idx]!.createdAt < currentWeekStart) {
    runningBalance += events[idx]!.deltaCents;
    idx += 1;
  }

  // Current in-progress week: integrate actual history up to `nowSec`, then project the current
  // balance unchanged through `nextPayoutAt` (Monday 00:00 ET).
  let cursor = currentWeekStart;
  let curWeightedCapped = 0n;
  const clampedNow = Math.max(currentWeekStart, Math.min(nowSec, nextPayoutAt));

  while (idx < events.length && events[idx]!.createdAt <= clampedNow) {
    const ev = events[idx]!;
    const evTime = Math.max(cursor, ev.createdAt);
    const dt = BigInt(evTime - cursor);
    if (dt > 0n) {
      const capBal = Math.min(Math.max(0, runningBalance), SAVINGS_INTEREST_CAP_CENTS);
      curWeightedCapped += BigInt(capBal) * dt;
    }
    runningBalance += ev.deltaCents;
    cursor = evTime;
    idx += 1;
  }

  const projectedTailDt = BigInt(Math.max(0, nextPayoutAt - cursor));
  if (projectedTailDt > 0n) {
    const capBal = Math.min(Math.max(0, runningBalance), SAVINGS_INTEREST_CAP_CENTS);
    curWeightedCapped += BigInt(capBal) * projectedTailDt;
  }

  const currentWeekDuration = BigInt(Math.max(1, nextPayoutAt - currentWeekStart));
  const currentWeekAvgCents = Number(curWeightedCapped / currentWeekDuration);
  const { interestCents: projectedInterestCents } =
    computeWeeklySavingsInterestCents(currentWeekAvgCents);

  return {
    savingsCents: Math.max(0, totalBalanceCents),
    currentWeekKey,
    currentWeekStart,
    currentWeekAvgCents,
    projectedInterestCents,
    nextPayoutAt,
    claimableWeeks,
    unclaimedInterestCents,
    lifetimeInterestCents,
  };
}
