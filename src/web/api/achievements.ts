// Weekly/monthly habits, per-chore achievement badges, and countdown challenges API types and
// helpers (ADR 0036). Permanent.
// Why it exists: isolates the achievements/habits/challenges contracts from core chores/rewards.
// Run by: AchievementsSection.tsx, ChallengesAndBadges.tsx, MyChores.tsx, and re-exported through
// src/web/api.ts.

import { api } from './client';
import type { ChoreTier, MonthlyTargetWeeks, StreakTheme } from './core';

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
