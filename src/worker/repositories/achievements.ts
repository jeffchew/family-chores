// Repository for weekly habit streaks, per-chore achievement badges, and reusable countdown
// challenges (migrations/0025_habits_achievements_challenges.sql, ADR 0036). Permanent.
//
// Why a repository: ADR 0003 requires all SQL to live in src/worker/repositories, and every
// kid-facing query filters by kid_id directly. Claim operations write the claim row, append-only
// point_ledger row, and users.balance_cents recomputation in a single atomic db.batch() (ADR 0005).
import {
  computeDayStreakSince,
  effectiveSubmissionDay,
  evaluateChoreBadgeProgress,
  evaluateCountdownChallenge,
  evaluateMonthlyHabit,
  evaluateWeeklyHabit,
  filterSubmissionDaysByTiers,
  isStreakTheme,
  weekEndSunday,
  weekStartMonday,
  type ApprovedSubmissionPoint,
  type ChoreBadgeMetric,
  type ClaimableHabitMonth,
  type ClaimableHabitWeek,
  type CountdownChallengeStatus,
  type MonthlyTargetWeeks,
  type StreakTheme,
} from '../domain/achievements';
import { localDate } from '../domain/recurrence';
import {
  allBadgesQuery,
  allChallengeChoresQuery,
  allChallengesQuery,
  mapChallengeRecords,
  toBadgeRecord,
  type ChallengeChoreRow,
  type ChallengeRow,
  type ChoreBadgeRecord,
  type ChoreBadgeRow,
  type CountdownChallengeRecord,
} from './achievementAdmin';

export {
  archiveChoreBadge,
  archiveCountdownChallenge,
  createChoreBadges,
  createCountdownChallenge,
  getChoreBadge,
  getCountdownChallenge,
  listChoreBadges,
  listCountdownChallenges,
  updateChoreBadge,
  updateCountdownChallenge,
  type ChoreBadgeRecord,
  type CountdownChallengeInput,
  type CountdownChallengeRecord,
  type CreateChoreBadgeInput,
} from './achievementAdmin';
export {
  claimChoreBadge,
  claimCountdownChallenge,
  claimHabitMonthBonus,
  claimHabitWeekBonus,
  type ClaimResult,
} from './achievementClaims';

const SUBMISSION_SCAN_LIMIT = 5000;

export interface KidWeeklyHabitView {
  templateId: number;
  choreTitle: string;
  choreIcon: string | null;
  streakTheme: StreakTheme | null;
  weeklyTargetDays: number;
  weeklyBonusCents: number;
  habitStartedOn: string;
  thisWeekStart: string;
  thisWeekEnd: string;
  thisWeekCompletedDays: number;
  /** 7 booleans for Monday..Sunday of the current calendar week. */
  thisWeekDays: boolean[];
  currentWeekStreak: number;
  bestWeekStreak: number;
  currentDayStreak: number;
  claimableWeeks: ClaimableHabitWeek[];
}

export interface KidMonthlyHabitView {
  templateId: number;
  choreTitle: string;
  choreIcon: string | null;
  streakTheme: StreakTheme | null;
  /** 0 = every week of the month (auto 4 or 5), 3 or 4 = fixed weekly completions per month. */
  monthlyTargetWeeks: MonthlyTargetWeeks;
  monthlyBonusCents: number;
  habitStartedOn: string;
  thisMonthKey: string;
  thisMonthTotalWeeks: number;
  thisMonthTargetWeeks: number;
  thisMonthCompletedWeeks: number;
  /** 4 or 5 booleans for each Mon–Sun ISO week belonging to thisMonthKey. */
  thisMonthWeeks: boolean[];
  /** 0-based index of the current week inside thisMonthWeeks. */
  thisMonthCurrentWeekIndex: number;
  currentMonthStreak: number;
  bestMonthStreak: number;
  claimableMonths: ClaimableHabitMonth[];
}

export type KidChoreBadgeStatus = 'in_progress' | 'claimable' | 'claimed';

export interface KidChoreBadgeView {
  id: number;
  templateId: number;
  choreTitle: string;
  title: string;
  profileTitle: string;
  description: string;
  seasonLabel: string;
  metric: ChoreBadgeMetric;
  threshold: number;
  progress: number;
  bonusCents: number;
  icon: string | null;
  qualifyingTiers: string[] | null;
  startsOn: string;
  endsOn: string | null;
  status: KidChoreBadgeStatus;
  claimedAt: number | null;
  claimedBonusCents: number | null;
}

export interface KidCountdownChallengeView {
  id: number;
  title: string;
  profileTitle: string | null;
  description: string;
  seasonLabel: string;
  startsOn: string;
  endsOn: string;
  daysLeft: number;
  targetCount: number;
  completedCount: number;
  bonusCents: number;
  icon: string | null;
  choreIds: number[];
  choreTitles: string[];
  status: CountdownChallengeStatus;
  claimedAt: number | null;
  claimedBonusCents: number | null;
}

export interface KidAchievementsSummary {
  today: string;
  currentWeekStart: string;
  currentWeekEnd: string;
  habits: KidWeeklyHabitView[];
  monthlyHabits: KidMonthlyHabitView[];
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
  monthlyHabits: KidMonthlyHabitView[];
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

interface ApprovedSubmissionRow {
  template_id: number;
  period_key: string;
  submitted_at: number;
  tier_label: string | null;
}

interface KidAssignedTemplateRow {
  template_id: number;
  title: string;
  icon: string | null;
  weekly_target_days: number | null;
  monthly_target_weeks: number | null;
  weekly_bonus_cents: number;
  streak_theme: string | null;
  habit_started_on: string | null;
}

interface HabitClaimRow {
  template_id: number;
  week_start: string;
  bonus_cents: number;
  claimed_at: number;
}

interface MonthlyHabitClaimRow {
  template_id: number;
  month_key: string;
  bonus_cents: number;
  claimed_at: number;
}

interface BadgeClaimRow {
  badge_id: number;
  bonus_cents: number;
  claimed_at: number;
}

interface ChallengeClaimRow {
  challenge_id: number;
  completed_count: number;
  bonus_cents: number;
  claimed_at: number;
}

function kidAchievementStatements(db: D1Database, kidId: number): D1PreparedStatement[] {
  return [
    db
      .prepare(
        `SELECT t.id AS template_id, t.title, t.icon,
                CASE WHEN a.habit_enabled = 1 THEN t.weekly_target_days ELSE NULL END AS weekly_target_days,
                CASE WHEN a.habit_enabled = 1 THEN t.monthly_target_weeks ELSE NULL END AS monthly_target_weeks,
                COALESCE(a.weekly_bonus_cents, t.weekly_bonus_cents) AS weekly_bonus_cents,
                t.streak_theme,
                COALESCE(a.habit_started_on, t.habit_started_on) AS habit_started_on
         FROM chore_assignments a
         JOIN chore_templates t ON t.id = a.template_id
         WHERE a.kid_id = ? AND a.archived = 0 AND t.archived = 0
         ORDER BY t.title ASC, a.id DESC`,
      )
      .bind(kidId),
    db
      .prepare(
        `SELECT a.template_id, o.period_key, s.submitted_at, s.tier_label
         FROM chore_submissions s
         JOIN chore_occurrences o ON o.id = s.occurrence_id
         JOIN chore_assignments a ON a.id = o.assignment_id
         WHERE s.kid_id = ? AND s.status = 'approved'
         ORDER BY s.submitted_at DESC
         LIMIT ${SUBMISSION_SCAN_LIMIT}`,
      )
      .bind(kidId),
    db
      .prepare(
        `SELECT template_id, week_start, bonus_cents, claimed_at
         FROM weekly_habit_claims
         WHERE kid_id = ?
         ORDER BY claimed_at DESC`,
      )
      .bind(kidId),
    db
      .prepare(
        `SELECT template_id, month_key, bonus_cents, claimed_at
         FROM monthly_habit_claims
         WHERE kid_id = ?
         ORDER BY claimed_at DESC`,
      )
      .bind(kidId),
    db
      .prepare(
        `SELECT badge_id, bonus_cents, claimed_at
         FROM chore_badge_claims
         WHERE kid_id = ?
         ORDER BY claimed_at DESC`,
      )
      .bind(kidId),
    db
      .prepare(
        `SELECT challenge_id, completed_count, bonus_cents, claimed_at
         FROM countdown_challenge_claims
         WHERE kid_id = ?
         ORDER BY claimed_at DESC`,
      )
      .bind(kidId),
  ];
}

/**
 * Loads and evaluates a single kid's weekly/monthly streaks, per-chore achievement badges, and
 * countdown challenges in one D1 batch. Strictly scoped to `kidId` (ADR 0003).
 */
export async function getKidAchievementsSummary(
  db: D1Database,
  kidId: number,
  nowSeconds: number,
): Promise<KidAchievementsSummary> {
  const [
    templatesRes,
    approvedRes,
    habitClaimsRes,
    monthlyHabitClaimsRes,
    badgeClaimsRes,
    challengeClaimsRes,
    badgesRes,
    challengesRes,
    challengeChoresRes,
  ] = await db.batch([
    ...kidAchievementStatements(db, kidId),
    allBadgesQuery(db, true),
    allChallengesQuery(db, true),
    allChallengeChoresQuery(db),
  ]);

  const allBadges = ((badgesRes?.results ?? []) as ChoreBadgeRow[]).map(toBadgeRecord);
  const allChallenges = mapChallengeRecords(
    (challengesRes?.results ?? []) as ChallengeRow[],
    (challengeChoresRes?.results ?? []) as ChallengeChoreRow[],
  );

  return evaluateKidAchievementsFromRows(
    {
      assignedTemplates: (templatesRes?.results ?? []) as KidAssignedTemplateRow[],
      approvedRows: (approvedRes?.results ?? []) as ApprovedSubmissionRow[],
      habitClaimRows: (habitClaimsRes?.results ?? []) as HabitClaimRow[],
      monthlyHabitClaimRows: (monthlyHabitClaimsRes?.results ?? []) as MonthlyHabitClaimRow[],
      badgeClaimRows: (badgeClaimsRes?.results ?? []) as BadgeClaimRow[],
      challengeClaimRows: (challengeClaimsRes?.results ?? []) as ChallengeClaimRow[],
    },
    allBadges,
    allChallenges,
    nowSeconds,
  );
}

function evaluateKidAchievementsFromRows(
  rows: {
    assignedTemplates: KidAssignedTemplateRow[];
    approvedRows: ApprovedSubmissionRow[];
    habitClaimRows: HabitClaimRow[];
    monthlyHabitClaimRows: MonthlyHabitClaimRow[];
    badgeClaimRows: BadgeClaimRow[];
    challengeClaimRows: ChallengeClaimRow[];
  },
  allBadges: readonly ChoreBadgeRecord[],
  allChallenges: readonly CountdownChallengeRecord[],
  nowSeconds: number,
): KidAchievementsSummary {
  const {
    assignedTemplates,
    approvedRows,
    habitClaimRows,
    monthlyHabitClaimRows,
    badgeClaimRows,
    challengeClaimRows,
  } = rows;
  const today = localDate(new Date(nowSeconds * 1000));
  const currentWeekStart = weekStartMonday(today);
  const currentWeekEnd = weekEndSunday(currentWeekStart);

  const submissions: ApprovedSubmissionPoint[] = approvedRows.map((r) => ({
    templateId: r.template_id,
    effectiveDay: effectiveSubmissionDay(r.period_key, r.submitted_at),
    tierLabel: r.tier_label,
  }));

  const daysByTemplate = new Map<number, string[]>();
  const submissionsByTemplate = new Map<number, ApprovedSubmissionPoint[]>();
  for (const s of submissions) {
    let list = daysByTemplate.get(s.templateId);
    if (!list) {
      list = [];
      daysByTemplate.set(s.templateId, list);
    }
    list.push(s.effectiveDay);

    let subList = submissionsByTemplate.get(s.templateId);
    if (!subList) {
      subList = [];
      submissionsByTemplate.set(s.templateId, subList);
    }
    subList.push(s);
  }

  const claimedWeeksByTemplate = new Map<number, Set<string>>();
  let totalHabitPaidCents = 0;
  for (const c of habitClaimRows) {
    totalHabitPaidCents += c.bonus_cents;
    let set = claimedWeeksByTemplate.get(c.template_id);
    if (!set) {
      set = new Set<string>();
      claimedWeeksByTemplate.set(c.template_id, set);
    }
    set.add(c.week_start);
  }

  const claimedMonthsByTemplate = new Map<number, Set<string>>();
  for (const c of monthlyHabitClaimRows) {
    totalHabitPaidCents += c.bonus_cents;
    let set = claimedMonthsByTemplate.get(c.template_id);
    if (!set) {
      set = new Set<string>();
      claimedMonthsByTemplate.set(c.template_id, set);
    }
    set.add(c.month_key);
  }

  // Evaluate weekly and monthly streaks for every active assigned chore where this kid is enrolled.
  // Deduplicate by template_id (newest assignment wins) in case legacy duplicate assignments exist.
  const assignedByTemplate = new Map<number, KidAssignedTemplateRow>();
  for (const t of assignedTemplates) {
    if (!assignedByTemplate.has(t.template_id)) assignedByTemplate.set(t.template_id, t);
  }
  const assignedTemplateIds = new Set(assignedByTemplate.keys());
  const habits: KidWeeklyHabitView[] = [];
  const monthlyHabits: KidMonthlyHabitView[] = [];
  for (const t of assignedByTemplate.values()) {
    const streakTheme = isStreakTheme(t.streak_theme) ? t.streak_theme : null;
    if (t.weekly_target_days !== null) {
      const habitStartedOn = t.habit_started_on ?? today;
      const days = daysByTemplate.get(t.template_id) ?? [];
      const evaluated = evaluateWeeklyHabit({
        approvedDays: days,
        weeklyTargetDays: t.weekly_target_days,
        weeklyBonusCents: t.weekly_bonus_cents,
        habitStartedOn,
        claimedWeekStarts: claimedWeeksByTemplate.get(t.template_id) ?? new Set(),
        today,
      });
      const { currentDayStreak } = computeDayStreakSince(days, habitStartedOn, today);
      habits.push({
        templateId: t.template_id,
        choreTitle: t.title,
        choreIcon: t.icon,
        streakTheme,
        weeklyTargetDays: t.weekly_target_days,
        weeklyBonusCents: t.weekly_bonus_cents,
        habitStartedOn,
        thisWeekStart: evaluated.thisWeekStart,
        thisWeekEnd: evaluated.thisWeekEnd,
        thisWeekCompletedDays: evaluated.thisWeekCompletedDays,
        thisWeekDays: evaluated.thisWeekDays,
        currentWeekStreak: evaluated.currentWeekStreak,
        bestWeekStreak: evaluated.bestWeekStreak,
        currentDayStreak,
        claimableWeeks: evaluated.claimableWeeks,
      });
    } else if (
      t.monthly_target_weeks === 0 ||
      t.monthly_target_weeks === 3 ||
      t.monthly_target_weeks === 4
    ) {
      const habitStartedOn = t.habit_started_on ?? today;
      const days = daysByTemplate.get(t.template_id) ?? [];
      const evaluated = evaluateMonthlyHabit({
        approvedDays: days,
        monthlyTargetWeeks: t.monthly_target_weeks,
        monthlyBonusCents: t.weekly_bonus_cents,
        habitStartedOn,
        claimedMonthKeys: claimedMonthsByTemplate.get(t.template_id) ?? new Set(),
        today,
      });
      monthlyHabits.push({
        templateId: t.template_id,
        choreTitle: t.title,
        choreIcon: t.icon,
        streakTheme,
        monthlyTargetWeeks: t.monthly_target_weeks,
        monthlyBonusCents: t.weekly_bonus_cents,
        habitStartedOn,
        thisMonthKey: evaluated.thisMonthKey,
        thisMonthTotalWeeks: evaluated.thisMonthTotalWeeks,
        thisMonthTargetWeeks: evaluated.thisMonthTargetWeeks,
        thisMonthCompletedWeeks: evaluated.thisMonthCompletedWeeks,
        thisMonthWeeks: evaluated.thisMonthWeeks,
        thisMonthCurrentWeekIndex: evaluated.thisMonthCurrentWeekIndex,
        currentMonthStreak: evaluated.currentMonthStreak,
        bestMonthStreak: evaluated.bestMonthStreak,
        claimableMonths: evaluated.claimableMonths,
      });
    }
  }

  // Evaluate per-chore badges: include active badges for chores assigned to this kid (or with any
  // progress), plus any archived badge this kid already claimed so trophies never disappear.
  const badgeClaimById = new Map(badgeClaimRows.map((c) => [c.badge_id, c]));
  const badges: KidChoreBadgeView[] = [];
  for (const b of allBadges) {
    const claim = badgeClaimById.get(b.id);
    if (b.archived && !claim) continue;
    // Queued future-season badges stay hidden from kids until startsOn arrives.
    if (!claim && today < b.startsOn) continue;
    const subDays = filterSubmissionDaysByTiers(
      submissionsByTemplate.get(b.templateId) ?? [],
      b.qualifyingTiers,
    );
    if (!claim && !assignedTemplateIds.has(b.templateId) && subDays.length === 0) continue;
    const assignedTemplate = assignedByTemplate.get(b.templateId);
    // Hide unclaimed weekly_streak badges when this kid is opted out of the chore's weekly habit.
    if (
      !claim &&
      b.metric === 'weekly_streak' &&
      assignedTemplate &&
      assignedTemplate.weekly_target_days === null
    ) {
      continue;
    }

    const { progress, qualified } = evaluateChoreBadgeProgress({
      metric: b.metric,
      threshold: b.threshold,
      startsOn: b.startsOn,
      endsOn: b.endsOn,
      today,
      submissionDays: subDays,
      weeklyTargetDays: b.choreWeeklyTargetDays,
    });

    // Expired seasonal badges hide once ended unless claimed or already qualified to claim.
    if (!claim && !qualified && b.endsOn !== null && today > b.endsOn) continue;

    const status: KidChoreBadgeStatus = claim ? 'claimed' : qualified ? 'claimable' : 'in_progress';

    badges.push({
      id: b.id,
      templateId: b.templateId,
      choreTitle: b.choreTitle,
      title: b.title,
      profileTitle: b.profileTitle.trim() || b.title,
      description: b.description,
      seasonLabel: b.seasonLabel,
      metric: b.metric,
      threshold: b.threshold,
      progress: claim ? Math.max(progress, b.threshold) : progress,
      bonusCents: b.bonusCents,
      icon: b.icon,
      qualifyingTiers: b.qualifyingTiers,
      startsOn: b.startsOn,
      endsOn: b.endsOn,
      status,
      claimedAt: claim?.claimed_at ?? null,
      claimedBonusCents: claim?.bonus_cents ?? null,
    });
  }

  // Evaluate countdown challenges: include active/upcoming/claimable non-archived challenges plus
  // any claimed challenge (archived or ended) so earned challenge trophies remain visible.
  const challengeClaimById = new Map(challengeClaimRows.map((c) => [c.challenge_id, c]));
  const challenges: KidCountdownChallengeView[] = [];
  for (const ch of allChallenges) {
    const claim = challengeClaimById.get(ch.id);
    if (ch.archived && !claim) continue;
    // Skip challenges restricted solely to chores not assigned to this kid unless they have progress/claim.
    const qualifyingSet = new Set(ch.choreIds);
    const { completedCount, daysLeft, status } = evaluateCountdownChallenge({
      startsOn: ch.startsOn,
      endsOn: ch.endsOn,
      targetCount: ch.targetCount,
      qualifyingTemplateIds: qualifyingSet,
      submissions,
      claimed: Boolean(claim),
      today,
    });
    if (
      !claim &&
      qualifyingSet.size > 0 &&
      completedCount === 0 &&
      !ch.choreIds.some((id) => assignedTemplateIds.has(id))
    ) {
      continue;
    }
    if (status === 'ended' && !claim) continue;

    challenges.push({
      id: ch.id,
      title: ch.title,
      profileTitle: ch.profileTitle.trim() || null,
      description: ch.description,
      seasonLabel: ch.seasonLabel,
      startsOn: ch.startsOn,
      endsOn: ch.endsOn,
      daysLeft,
      targetCount: ch.targetCount,
      completedCount: claim ? Math.max(completedCount, claim.completed_count) : completedCount,
      bonusCents: ch.bonusCents,
      icon: ch.icon,
      choreIds: ch.choreIds,
      choreTitles: ch.choreTitles,
      status,
      claimedAt: claim?.claimed_at ?? null,
      claimedBonusCents: claim?.bonus_cents ?? null,
    });
  }

  // Totals for ready-to-claim CTA and Trophy Case summary.
  let readyToClaimCount = 0;
  let readyToClaimCents = 0;
  for (const h of habits) {
    for (const w of h.claimableWeeks) {
      readyToClaimCount += 1;
      readyToClaimCents += w.bonusCents;
    }
  }
  for (const mh of monthlyHabits) {
    for (const m of mh.claimableMonths) {
      readyToClaimCount += 1;
      readyToClaimCents += m.bonusCents;
    }
  }
  let totalEarnedCount = 0;
  let totalEarnedBonusCents = totalHabitPaidCents;
  for (const b of badges) {
    if (b.status === 'claimable') {
      readyToClaimCount += 1;
      readyToClaimCents += b.bonusCents;
    } else if (b.status === 'claimed') {
      totalEarnedCount += 1;
      totalEarnedBonusCents += b.claimedBonusCents ?? 0;
    }
  }
  for (const ch of challenges) {
    if (ch.status === 'claimable') {
      readyToClaimCount += 1;
      readyToClaimCents += ch.bonusCents;
    } else if (ch.status === 'claimed') {
      totalEarnedCount += 1;
      totalEarnedBonusCents += ch.claimedBonusCents ?? 0;
    }
  }

  return {
    today,
    currentWeekStart,
    currentWeekEnd,
    habits,
    monthlyHabits,
    badges,
    challenges,
    readyToClaimCount,
    readyToClaimCents,
    totalEarnedCount,
    totalEarnedBonusCents,
  };
}

/** Parent Insights overview of every active kid's weekly habits, challenges, and badges. */
export async function getParentAchievementsInsights(
  db: D1Database,
  nowSeconds: number,
): Promise<ParentAchievementsInsights> {
  const today = localDate(new Date(nowSeconds * 1000));
  const currentWeekStart = weekStartMonday(today);
  const currentWeekEnd = weekEndSunday(currentWeekStart);

  // Batch 1: read active kids + shared badges/challenges catalog once for the whole household.
  const [kidsRes, badgesRes, challengesRes, challengeChoresRes, habitCountRes] = await db.batch([
    db.prepare(
      `SELECT u.id, u.display_name, a.updated_at AS avatar_version
       FROM users u
       LEFT JOIN user_avatars a ON a.user_id = u.id
       WHERE u.role = 'kid' AND u.active = 1
       ORDER BY u.display_name ASC, u.id ASC`,
    ),
    allBadgesQuery(db, true),
    allChallengesQuery(db, true),
    allChallengeChoresQuery(db),
    db.prepare(
      `SELECT COUNT(*) AS cnt
       FROM chore_templates t
       WHERE t.archived = 0
         AND (t.weekly_target_days IS NOT NULL OR t.monthly_target_weeks IS NOT NULL)
         AND EXISTS (
           SELECT 1 FROM chore_assignments a
           WHERE a.template_id = t.id AND a.archived = 0 AND a.habit_enabled = 1
         )`,
    ),
  ]);

  const kidRows = (kidsRes?.results ?? []) as {
    id: number;
    display_name: string;
    avatar_version: number | null;
  }[];
  const allBadges = ((badgesRes?.results ?? []) as ChoreBadgeRow[]).map(toBadgeRecord);
  const allChallenges = mapChallengeRecords(
    (challengesRes?.results ?? []) as ChallengeRow[],
    (challengeChoresRes?.results ?? []) as ChallengeChoreRow[],
  );
  const activeBadges = allBadges.filter((b) => !b.archived);
  const activeChallenges = allChallenges.filter((c) => !c.archived);
  const habitTemplateCount = (habitCountRes?.results ?? []) as { cnt: number }[];

  // Batch 2: read all per-kid achievement data in one D1 batch (6 statements per kid).
  const perKidResults =
    kidRows.length > 0
      ? await db.batch(kidRows.flatMap((k) => kidAchievementStatements(db, k.id)))
      : [];

  const kidOverviews: ParentKidAchievementsOverview[] = kidRows.map((k, idx) => {
    const base = idx * 6;
    const habitClaimRows = (perKidResults[base + 2]?.results ?? []) as HabitClaimRow[];
    const monthlyHabitClaimRows = (perKidResults[base + 3]?.results ??
      []) as MonthlyHabitClaimRow[];
    const summary = evaluateKidAchievementsFromRows(
      {
        assignedTemplates: (perKidResults[base]?.results ?? []) as KidAssignedTemplateRow[],
        approvedRows: (perKidResults[base + 1]?.results ?? []) as ApprovedSubmissionRow[],
        habitClaimRows,
        monthlyHabitClaimRows,
        badgeClaimRows: (perKidResults[base + 4]?.results ?? []) as BadgeClaimRow[],
        challengeClaimRows: (perKidResults[base + 5]?.results ?? []) as ChallengeClaimRow[],
      },
      allBadges,
      allChallenges,
      nowSeconds,
    );
    const earnedBadgesCount = summary.badges.filter((b) => b.status === 'claimed').length;
    const earnedChallengesCount = summary.challenges.filter((c) => c.status === 'claimed').length;
    return {
      kidId: k.id,
      displayName: k.display_name,
      avatarVersion: k.avatar_version,
      habits: summary.habits,
      monthlyHabits: summary.monthlyHabits,
      badges: summary.badges,
      challenges: summary.challenges,
      readyToClaimCount: summary.readyToClaimCount,
      readyToClaimCents: summary.readyToClaimCents,
      earnedBadgesCount,
      earnedChallengesCount,
      claimedHabitWeeksCount: habitClaimRows.length + monthlyHabitClaimRows.length,
      totalPaidBonusCents: summary.totalEarnedBonusCents,
    };
  });

  const totalEarnedBadges = kidOverviews.reduce(
    (sum, k) => sum + k.earnedBadgesCount + k.earnedChallengesCount,
    0,
  );
  const totalPaidBonusCents = kidOverviews.reduce((sum, k) => sum + k.totalPaidBonusCents, 0);

  return {
    today,
    currentWeekStart,
    currentWeekEnd,
    kids: kidOverviews,
    totals: {
      activeHabitsCount: habitTemplateCount[0]?.cnt ?? 0,
      activeChallengesCount: activeChallenges.filter((c) => c.endsOn >= today).length,
      activeBadgesCount: activeBadges.length,
      totalEarnedBadges,
      totalPaidBonusCents,
    },
  };
}
