// Builders for the achievement data the views read (ADR 0036), shared by the view tests in tests/ui.
// Each takes the fields a test wants to change and fills in a plain, valid value for the rest.
import type {
  KidAchievementsSummary,
  KidChoreBadgeView,
  KidCountdownChallengeView,
  KidMonthlyHabitView,
  KidWeeklyHabitView,
} from '../../src/web/api';

export function weekly(over: Partial<KidWeeklyHabitView> = {}): KidWeeklyHabitView {
  return {
    templateId: 11,
    choreTitle: 'Read a book',
    choreIcon: null,
    streakTheme: null,
    weeklyTargetDays: 5,
    weeklyBonusCents: 250,
    habitStartedOn: '2026-01-05',
    thisWeekStart: '2026-03-02',
    thisWeekEnd: '2026-03-08',
    thisWeekCompletedDays: 2,
    thisWeekDays: [true, true, false, false, false, false, false],
    currentWeekStreak: 0,
    bestWeekStreak: 0,
    currentDayStreak: 0,
    claimableWeeks: [],
    ...over,
  };
}

export function monthly(over: Partial<KidMonthlyHabitView> = {}): KidMonthlyHabitView {
  return {
    templateId: 12,
    choreTitle: 'Clean toilets',
    choreIcon: null,
    streakTheme: null,
    monthlyTargetWeeks: 3,
    monthlyBonusCents: 500,
    habitStartedOn: '2026-01-05',
    thisMonthKey: '2026-03',
    thisMonthTotalWeeks: 4,
    thisMonthTargetWeeks: 3,
    thisMonthCompletedWeeks: 1,
    thisMonthWeeks: [true, false, false, false],
    thisMonthCurrentWeekIndex: 1,
    currentMonthStreak: 0,
    bestMonthStreak: 0,
    claimableMonths: [],
    ...over,
  } as KidMonthlyHabitView;
}

export function badge(over: Partial<KidChoreBadgeView> = {}): KidChoreBadgeView {
  return {
    id: 21,
    templateId: 11,
    choreTitle: 'Dishes',
    title: 'Dish master',
    description: '',
    seasonLabel: '',
    metric: 'day_streak',
    threshold: 7,
    progress: 7,
    bonusCents: 300,
    icon: null,
    startsOn: '2026-01-01',
    endsOn: null,
    status: 'claimable',
    claimedAt: null,
    claimedBonusCents: null,
    ...over,
  };
}

export function challenge(
  over: Partial<KidCountdownChallengeView> = {},
): KidCountdownChallengeView {
  return {
    id: 31,
    title: 'Spring sprint',
    description: 'Do chores all week',
    startsOn: '2026-03-01',
    endsOn: '2026-03-09',
    daysLeft: 5,
    targetCount: 5,
    completedCount: 2,
    bonusCents: 400,
    icon: null,
    choreIds: [],
    choreTitles: [],
    status: 'active',
    claimedAt: null,
    claimedBonusCents: null,
    ...over,
  };
}

export function summary(over: Partial<KidAchievementsSummary> = {}): KidAchievementsSummary {
  return {
    today: '2026-03-04',
    currentWeekStart: '2026-03-02',
    currentWeekEnd: '2026-03-08',
    habits: [],
    monthlyHabits: [],
    badges: [],
    challenges: [],
    readyToClaimCount: 0,
    readyToClaimCents: 0,
    totalEarnedCount: 0,
    totalEarnedBonusCents: 0,
    ...over,
  };
}
