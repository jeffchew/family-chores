// Atomic bonus-claim mutations for weekly/monthly habits, per-chore achievement badges, and
// countdown challenges (ADR 0005, ADR 0036). Permanent.
import {
  REF_CHORE_BADGE,
  REF_COUNTDOWN_CHALLENGE,
  REF_HABIT_MONTH_BONUS,
  REF_HABIT_WEEK_BONUS,
} from '../domain/achievements';
import { getKidAchievementsSummary } from './achievements';
export type ClaimResult =
  | { ok: true; alreadyClaimed: boolean; bonusCents: number; balanceCents: number }
  | { ok: false; error: 'not_found' | 'not_eligible' };

async function readKidBalance(db: D1Database, kidId: number): Promise<number> {
  const row = await db
    .prepare('SELECT balance_cents FROM users WHERE id = ?')
    .bind(kidId)
    .first<{ balance_cents: number }>();
  return row?.balance_cents ?? 0;
}

/**
 * Atomically claims a completed weekly habit bonus for one kid, template, and Monday weekStart.
 * Idempotent via UNIQUE(kid_id, template_id, week_start) + point_ledger UNIQUE(type, ref_type, ref_id).
 */
export async function claimHabitWeekBonus(
  db: D1Database,
  params: {
    kidId: number;
    actorId: number;
    templateId: number;
    weekStart: string;
    now: number;
  },
): Promise<ClaimResult> {
  const { kidId, actorId, templateId, weekStart, now } = params;
  const summary = await getKidAchievementsSummary(db, kidId, now);
  const habit = summary.habits.find((h) => h.templateId === templateId);
  if (!habit) {
    // Check if already claimed previously (idempotent replay).
    const existing = await db
      .prepare(
        `SELECT bonus_cents FROM weekly_habit_claims
         WHERE kid_id = ? AND template_id = ? AND week_start = ?`,
      )
      .bind(kidId, templateId, weekStart)
      .first<{ bonus_cents: number }>();
    if (existing) {
      return {
        ok: true,
        alreadyClaimed: true,
        bonusCents: existing.bonus_cents,
        balanceCents: await readKidBalance(db, kidId),
      };
    }
    return { ok: false, error: 'not_found' };
  }

  const week = habit.claimableWeeks.find((w) => w.weekStart === weekStart);
  if (!week) {
    const existing = await db
      .prepare(
        `SELECT bonus_cents FROM weekly_habit_claims
         WHERE kid_id = ? AND template_id = ? AND week_start = ?`,
      )
      .bind(kidId, templateId, weekStart)
      .first<{ bonus_cents: number }>();
    if (existing) {
      return {
        ok: true,
        alreadyClaimed: true,
        bonusCents: existing.bonus_cents,
        balanceCents: await readKidBalance(db, kidId),
      };
    }
    return { ok: false, error: 'not_eligible' };
  }

  const reason = `Weekly streak bonus: ${habit.choreTitle}`;
  const note = `Week of ${week.weekStart} (${week.completedDays}/${week.targetDays} days)`;

  const results = await db.batch([
    db
      .prepare(
        `INSERT OR IGNORE INTO weekly_habit_claims
           (kid_id, template_id, week_start, target_days, completed_days, bonus_cents, actor_id, claimed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        kidId,
        templateId,
        weekStart,
        week.targetDays,
        week.completedDays,
        week.bonusCents,
        actorId,
        now,
      ),
    db
      .prepare(
        `INSERT INTO point_ledger
           (kid_id, delta_cents, type, ref_type, ref_id, reason, note, actor_id, created_at)
         SELECT kid_id, bonus_cents, 'adjustment', ?, id, ?, ?, actor_id, claimed_at
         FROM weekly_habit_claims
         WHERE kid_id = ? AND template_id = ? AND week_start = ? AND bonus_cents > 0
         ON CONFLICT (type, ref_type, ref_id) DO NOTHING`,
      )
      .bind(REF_HABIT_WEEK_BONUS, reason, note, kidId, templateId, weekStart),
    db
      .prepare(
        `UPDATE users
         SET balance_cents = (SELECT COALESCE(SUM(delta_cents), 0)
                              FROM point_ledger WHERE kid_id = users.id)
         WHERE id = ? AND role = 'kid'`,
      )
      .bind(kidId),
  ]);

  return {
    ok: true,
    alreadyClaimed: results[0]!.meta.changes === 0,
    bonusCents: week.bonusCents,
    balanceCents: await readKidBalance(db, kidId),
  };
}

/**
 * Atomically claims a completed monthly streak bonus for one kid, template, and YYYY-MM monthKey.
 * Idempotent via UNIQUE(kid_id, template_id, month_key) + point_ledger UNIQUE(type, ref_type, ref_id).
 */
export async function claimHabitMonthBonus(
  db: D1Database,
  params: {
    kidId: number;
    actorId: number;
    templateId: number;
    monthKey: string;
    now: number;
  },
): Promise<ClaimResult> {
  const { kidId, actorId, templateId, monthKey, now } = params;
  const summary = await getKidAchievementsSummary(db, kidId, now);
  const habit = summary.monthlyHabits.find((h) => h.templateId === templateId);
  if (!habit) {
    const existing = await db
      .prepare(
        `SELECT bonus_cents FROM monthly_habit_claims
         WHERE kid_id = ? AND template_id = ? AND month_key = ?`,
      )
      .bind(kidId, templateId, monthKey)
      .first<{ bonus_cents: number }>();
    if (existing) {
      return {
        ok: true,
        alreadyClaimed: true,
        bonusCents: existing.bonus_cents,
        balanceCents: await readKidBalance(db, kidId),
      };
    }
    return { ok: false, error: 'not_found' };
  }

  const month = habit.claimableMonths.find((m) => m.monthKey === monthKey);
  if (!month) {
    const existing = await db
      .prepare(
        `SELECT bonus_cents FROM monthly_habit_claims
         WHERE kid_id = ? AND template_id = ? AND month_key = ?`,
      )
      .bind(kidId, templateId, monthKey)
      .first<{ bonus_cents: number }>();
    if (existing) {
      return {
        ok: true,
        alreadyClaimed: true,
        bonusCents: existing.bonus_cents,
        balanceCents: await readKidBalance(db, kidId),
      };
    }
    return { ok: false, error: 'not_eligible' };
  }

  const reason = `Monthly streak bonus: ${habit.choreTitle}`;
  const note = `${month.monthKey} (${month.completedWeeks}/${month.targetWeeks} weeks)`;

  const results = await db.batch([
    db
      .prepare(
        `INSERT OR IGNORE INTO monthly_habit_claims
           (kid_id, template_id, month_key, target_weeks, completed_weeks, bonus_cents, actor_id, claimed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        kidId,
        templateId,
        monthKey,
        month.targetWeeks,
        month.completedWeeks,
        month.bonusCents,
        actorId,
        now,
      ),
    db
      .prepare(
        `INSERT INTO point_ledger
           (kid_id, delta_cents, type, ref_type, ref_id, reason, note, actor_id, created_at)
         SELECT kid_id, bonus_cents, 'adjustment', ?, id, ?, ?, actor_id, claimed_at
         FROM monthly_habit_claims
         WHERE kid_id = ? AND template_id = ? AND month_key = ? AND bonus_cents > 0
         ON CONFLICT (type, ref_type, ref_id) DO NOTHING`,
      )
      .bind(REF_HABIT_MONTH_BONUS, reason, note, kidId, templateId, monthKey),
    db
      .prepare(
        `UPDATE users
         SET balance_cents = (SELECT COALESCE(SUM(delta_cents), 0)
                              FROM point_ledger WHERE kid_id = users.id)
         WHERE id = ? AND role = 'kid'`,
      )
      .bind(kidId),
  ]);

  return {
    ok: true,
    alreadyClaimed: results[0]!.meta.changes === 0,
    bonusCents: month.bonusCents,
    balanceCents: await readKidBalance(db, kidId),
  };
}

/**
 * Atomically claims an unlocked per-chore achievement badge for one kid.
 * Idempotent via UNIQUE(kid_id, badge_id) + point_ledger UNIQUE(type, ref_type, ref_id).
 */
export async function claimChoreBadge(
  db: D1Database,
  params: { kidId: number; actorId: number; badgeId: number; now: number },
): Promise<ClaimResult> {
  const { kidId, actorId, badgeId, now } = params;
  const summary = await getKidAchievementsSummary(db, kidId, now);
  const badge = summary.badges.find((b) => b.id === badgeId);
  if (!badge) return { ok: false, error: 'not_found' };
  if (badge.status === 'claimed') {
    return {
      ok: true,
      alreadyClaimed: true,
      bonusCents: badge.claimedBonusCents ?? badge.bonusCents,
      balanceCents: await readKidBalance(db, kidId),
    };
  }
  if (badge.status !== 'claimable') return { ok: false, error: 'not_eligible' };

  const metricLabel =
    badge.metric === 'day_streak'
      ? `${badge.threshold}-day streak`
      : badge.metric === 'weekly_streak'
        ? `${badge.threshold}-week streak`
        : `${badge.threshold} completions`;
  const reason = `Achievement: ${badge.title}`;
  const note = `${badge.choreTitle} (${metricLabel})`;

  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT OR IGNORE INTO chore_badge_claims
           (kid_id, badge_id, bonus_cents, actor_id, claimed_at)
         VALUES (?, ?, ?, ?, ?)`,
      )
      .bind(kidId, badgeId, badge.bonusCents, actorId, now),
  ];
  if (badge.bonusCents > 0) {
    statements.push(
      db
        .prepare(
          `INSERT INTO point_ledger
             (kid_id, delta_cents, type, ref_type, ref_id, reason, note, actor_id, created_at)
           SELECT kid_id, bonus_cents, 'adjustment', ?, id, ?, ?, actor_id, claimed_at
           FROM chore_badge_claims
           WHERE kid_id = ? AND badge_id = ? AND bonus_cents > 0
           ON CONFLICT (type, ref_type, ref_id) DO NOTHING`,
        )
        .bind(REF_CHORE_BADGE, reason, note, kidId, badgeId),
      db
        .prepare(
          `UPDATE users
           SET balance_cents = (SELECT COALESCE(SUM(delta_cents), 0)
                                FROM point_ledger WHERE kid_id = users.id)
           WHERE id = ? AND role = 'kid'`,
        )
        .bind(kidId),
    );
  }

  const results = await db.batch(statements);
  return {
    ok: true,
    alreadyClaimed: results[0]!.meta.changes === 0,
    bonusCents: badge.bonusCents,
    balanceCents: await readKidBalance(db, kidId),
  };
}

/**
 * Atomically claims a completed countdown challenge for one kid.
 * Idempotent via UNIQUE(kid_id, challenge_id) + point_ledger UNIQUE(type, ref_type, ref_id).
 */
export async function claimCountdownChallenge(
  db: D1Database,
  params: { kidId: number; actorId: number; challengeId: number; now: number },
): Promise<ClaimResult> {
  const { kidId, actorId, challengeId, now } = params;
  const summary = await getKidAchievementsSummary(db, kidId, now);
  const challenge = summary.challenges.find((c) => c.id === challengeId);
  if (!challenge) return { ok: false, error: 'not_found' };
  if (challenge.status === 'claimed') {
    return {
      ok: true,
      alreadyClaimed: true,
      bonusCents: challenge.claimedBonusCents ?? challenge.bonusCents,
      balanceCents: await readKidBalance(db, kidId),
    };
  }
  if (challenge.status !== 'claimable') return { ok: false, error: 'not_eligible' };

  const cappedCount = Math.min(challenge.completedCount, challenge.targetCount);
  const reason = `Challenge: ${challenge.title}`;
  const note = `${cappedCount}/${challenge.targetCount} completed (${challenge.startsOn} to ${challenge.endsOn})`;

  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT OR IGNORE INTO countdown_challenge_claims
           (kid_id, challenge_id, completed_count, bonus_cents, actor_id, claimed_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .bind(kidId, challengeId, challenge.completedCount, challenge.bonusCents, actorId, now),
  ];
  if (challenge.bonusCents > 0) {
    statements.push(
      db
        .prepare(
          `INSERT INTO point_ledger
             (kid_id, delta_cents, type, ref_type, ref_id, reason, note, actor_id, created_at)
           SELECT kid_id, bonus_cents, 'adjustment', ?, id, ?, ?, actor_id, claimed_at
           FROM countdown_challenge_claims
           WHERE kid_id = ? AND challenge_id = ? AND bonus_cents > 0
           ON CONFLICT (type, ref_type, ref_id) DO NOTHING`,
        )
        .bind(REF_COUNTDOWN_CHALLENGE, reason, note, kidId, challengeId),
      db
        .prepare(
          `UPDATE users
           SET balance_cents = (SELECT COALESCE(SUM(delta_cents), 0)
                                FROM point_ledger WHERE kid_id = users.id)
           WHERE id = ? AND role = 'kid'`,
        )
        .bind(kidId),
    );
  }

  const results = await db.batch(statements);
  return {
    ok: true,
    alreadyClaimed: results[0]!.meta.changes === 0,
    bonusCents: challenge.bonusCents,
    balanceCents: await readKidBalance(db, kidId),
  };
}
