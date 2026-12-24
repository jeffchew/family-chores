// Shared lightweight UI helpers for weekly & monthly streaks, achievement badges, and countdown
// challenges. Permanent. Kept separate from AchievementsSection.tsx so Kid Home's banner does not
// pull the full Trophy Case and Parent Achievements views into the entry boot bundle.
import { Checkmark, Fire, Gift } from '@carbon/icons-react';
import { Tag, Tile } from '@carbon/react';
import type {
  ChoreBadgeMetric,
  KidCountdownChallengeView,
  KidMonthlyHabitView,
  KidWeeklyHabitView,
  StreakTheme,
} from '../api';
import { formatDate, formatDollars } from '../format';
import { IconBadge } from '../IconBadge';
import { iconChoice } from '../icons';

const WEEKDAY_LETTERS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'];
const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
const MONTH_SHORT = [
  'Jan',
  'Feb',
  'Mar',
  'Apr',
  'May',
  'Jun',
  'Jul',
  'Aug',
  'Sep',
  'Oct',
  'Nov',
  'Dec',
];
const RING_RADIUS = 45;
const RING_CIRCUMFERENCE = 2 * Math.PI * RING_RADIUS;
const MS_PER_DAY = 86_400_000;

export type StreakStage = 0 | 1 | 2 | 3;

export const STREAK_THEME_CHOICES: { value: StreakTheme | null; label: string }[] = [
  { value: null, label: 'Auto' },
  { value: 'reading', label: 'Reading' },
  { value: 'piano', label: 'Piano' },
  { value: 'typing', label: 'Typing' },
  { value: 'toilet', label: 'Toilet' },
  { value: 'sink', label: 'Bathroom sink' },
  { value: 'flame', label: 'Flame' },
];

/** Resolves a streak's artwork theme from an explicit choice, chore title keywords, or icon. */
export function resolveStreakTheme(params: {
  streakTheme?: StreakTheme | null;
  choreTitle?: string | null;
  choreIcon?: string | null;
}): StreakTheme {
  if (params.streakTheme) return params.streakTheme;
  const title = params.choreTitle?.toLowerCase() ?? '';
  if (/\b(toilets?|commodes?|wc)\b/.test(title)) return 'toilet';
  if (/\b(sinks?|vanit(?:y|ies)|faucets?|basins?)\b/.test(title)) return 'sink';
  if (/(read|book|story|chapter)/.test(title)) return 'reading';
  if (/(piano|music|violin|guitar|instrument)/.test(title)) return 'piano';
  if (/(typ|keyboard|computer|coding)/.test(title)) return 'typing';

  const icon = params.choreIcon?.toLowerCase() ?? '';
  if (icon === 'book') return 'reading';
  if (icon === 'music') return 'piano';
  if (icon === 'laptop') return 'typing';
  return 'flame';
}

/** Public URL for a themed streak stage's 256x256 transparent WebP emblem. */
export function streakStageArtSrc(stage: StreakStage, theme: StreakTheme = 'flame'): string {
  if (theme === 'flame') return `/badges/streak-stage-${stage}.webp`;
  return `/badges/streak-${theme}-${stage}.webp`;
}

/** Maps a kid's weekly streak progress to one of four evolving enamel-pin emblems. */
export function streakStage(habit: KidWeeklyHabitView): StreakStage {
  if (habit.currentWeekStreak >= 2) return 3;
  if (habit.thisWeekCompletedDays >= habit.weeklyTargetDays) return 2;
  if (habit.thisWeekCompletedDays > 0) return 1;
  return 0;
}

/** Maps a kid's monthly streak progress to one of four evolving enamel-pin emblems. */
export function monthlyStreakStage(habit: KidMonthlyHabitView): StreakStage {
  if (habit.currentMonthStreak >= 2) return 3;
  if (habit.thisMonthCompletedWeeks >= habit.thisMonthTargetWeeks) return 2;
  if (habit.thisMonthCompletedWeeks > 0) return 1;
  return 0;
}

/** Formats "2026-12" into "December" or "Dec 2026". */
export function formatMonthKey(monthKey: string, style: 'long' | 'shortYear' = 'long'): string {
  const [yStr, mStr] = monthKey.split('-');
  const idx = Number(mStr) - 1;
  if (idx < 0 || idx > 11) return monthKey;
  if (style === 'shortYear') return `${MONTH_SHORT[idx]} ${yStr}`;
  return MONTH_NAMES[idx] ?? monthKey;
}

// Whole-day index (0 = Mon .. 6 = Sun) of `today` inside the Mon–Sun week starting at `weekStart`.
function todayIndexInWeek(weekStart: string, today?: string): number {
  if (!today) return -1;
  const parseUtcDay = (ymd: string): number | null => {
    const parts = ymd.split('-').map(Number);
    if (parts.length !== 3 || parts.some((n) => Number.isNaN(n))) return null;
    return Date.UTC(parts[0]!, parts[1]! - 1, parts[2]!) / MS_PER_DAY;
  };
  const start = parseUtcDay(weekStart);
  const now = parseUtcDay(today);
  if (start === null || now === null) return -1;
  const delta = now - start;
  return delta >= 0 && delta <= 6 ? delta : -1;
}

export function badgeGoalText(metric: ChoreBadgeMetric, threshold: number): string {
  if (metric === 'day_streak') return `${threshold}-day streak`;
  if (metric === 'weekly_streak') return `${threshold}-week streak`;
  return `${threshold} completions`;
}

export function countdownLabel(ch: KidCountdownChallengeView): string {
  if (ch.status === 'claimed') return 'Completed!';
  if (ch.status === 'claimable') return 'Goal reached!';
  if (ch.status === 'upcoming') return `Starts ${formatDate(ch.startsOn)}`;
  if (ch.daysLeft === 0) return 'Last day!';
  if (ch.daysLeft === 1) return '1 day left';
  return `${ch.daysLeft} days left`;
}

/** Mon–Sun day tracker with checkmarks for completed days and a distinct highlight for today. */
export function WeekDots({ days, todayIndex = -1 }: { days: boolean[]; todayIndex?: number }) {
  const doneCount = days.filter(Boolean).length;
  return (
    <div
      className="habit-week-dots"
      role="img"
      aria-label={`${doneCount} of 7 days completed this week`}
    >
      {WEEKDAY_LETTERS.map((letter, idx) => {
        const done = Boolean(days[idx]);
        const isToday = idx === todayIndex;
        return (
          <span
            key={idx}
            className={`streak-day-slot${isToday ? ' streak-day-slot-today' : ''}`}
            aria-hidden="true"
          >
            <span
              className={`streak-day-circle${done ? ' streak-day-circle-done' : ''}${
                isToday && !done ? ' streak-day-circle-today' : ''
              }`}
            >
              {done ? (
                <Checkmark size={14} aria-hidden="true" />
              ) : isToday ? (
                <span className="streak-today-pip" />
              ) : null}
            </span>
            <span
              className={`streak-day-letter${done || isToday ? ' streak-day-letter-active' : ''}`}
            >
              {letter}
            </span>
          </span>
        );
      })}
    </div>
  );
}

/** 4- or 5-week monthly tracker with checkmarks for finished weeks and a highlight on this week. */
export function MonthWeekDots({
  weeks,
  currentWeekIndex = -1,
}: {
  weeks: boolean[];
  currentWeekIndex?: number;
}) {
  const doneCount = weeks.filter(Boolean).length;
  return (
    <div
      className="habit-month-dots"
      role="img"
      aria-label={`${doneCount} of ${weeks.length} weeks completed this month`}
    >
      {weeks.map((done, idx) => {
        const isCurrent = idx === currentWeekIndex;
        return (
          <span
            key={idx}
            className={`streak-day-slot${isCurrent ? ' streak-day-slot-today' : ''}`}
            aria-hidden="true"
          >
            <span
              className={`streak-day-circle${done ? ' streak-day-circle-done' : ''}${
                isCurrent && !done ? ' streak-day-circle-today' : ''
              }`}
            >
              {done ? (
                <Checkmark size={14} aria-hidden="true" />
              ) : isCurrent ? (
                <span className="streak-today-pip" />
              ) : null}
            </span>
            <span
              className={`streak-day-letter${done || isCurrent ? ' streak-day-letter-active' : ''}`}
            >
              W{idx + 1}
            </span>
          </span>
        );
      })}
    </div>
  );
}

/**
 * Illustrated weekly streak card featuring a 4-stage evolving themed medallion wrapped in a
 * circular progress ring, an upgraded Mon–Sun day tracker, motivational countdown text, and a
 * highlighted weekly bonus prize pill.
 */
export function StreakCard({
  habit,
  today,
  showBestStreak = false,
  compact = false,
}: {
  habit: KidWeeklyHabitView;
  today?: string;
  showBestStreak?: boolean;
  compact?: boolean;
}) {
  const hit = habit.thisWeekCompletedDays >= habit.weeklyTargetDays;
  const remaining = Math.max(0, habit.weeklyTargetDays - habit.thisWeekCompletedDays);
  const stage = streakStage(habit);
  const theme = resolveStreakTheme({
    streakTheme: habit.streakTheme,
    choreTitle: habit.choreTitle,
    choreIcon: habit.choreIcon,
  });
  const ratio = Math.min(1, habit.thisWeekCompletedDays / Math.max(1, habit.weeklyTargetDays));
  const dashOffset = RING_CIRCUMFERENCE * (1 - ratio);
  const todayIdx = todayIndexInWeek(habit.thisWeekStart, today);

  const statusText =
    hit && habit.currentWeekStreak >= 2
      ? `On fire! ${habit.currentWeekStreak} weeks in a row`
      : hit
        ? 'Goal hit! Keep the streak rolling'
        : remaining === 1
          ? 'Just 1 more day to hit your goal!'
          : habit.thisWeekCompletedDays > 0
            ? `${remaining} more days to hit your goal`
            : `Finish ${habit.weeklyTargetDays} days Mon–Sun to spark`;

  return (
    <Tile
      className={`streak-card streak-card-stage-${stage}${hit ? ' streak-card-hit' : ''}${
        compact ? ' streak-card-compact' : ''
      }`}
    >
      <div className="streak-card-media" aria-hidden="true">
        <div className="streak-ring-wrap">
          <svg className="streak-ring-svg" viewBox="0 0 100 100">
            <circle className="streak-ring-track" cx="50" cy="50" r={RING_RADIUS} />
            <circle
              className={`streak-ring-fill streak-ring-fill-stage-${stage}`}
              cx="50"
              cy="50"
              r={RING_RADIUS}
              strokeDasharray={RING_CIRCUMFERENCE}
              strokeDashoffset={dashOffset}
            />
          </svg>
          <img
            src={streakStageArtSrc(stage, theme)}
            alt=""
            className="streak-emblem-img"
            loading="lazy"
            decoding="async"
          />
        </div>
        {habit.currentWeekStreak > 0 && (
          <span className="streak-week-pill">
            <Fire size={12} aria-hidden="true" />
            <span>{habit.currentWeekStreak} wk</span>
          </span>
        )}
      </div>

      <div className="streak-card-body">
        <div className="streak-card-top">
          <div className="streak-card-name">
            {iconChoice(habit.choreIcon) && <IconBadge iconKey={habit.choreIcon} size={18} />}
            <span>{habit.choreTitle}</span>
          </div>
          <Tag type={hit ? 'green' : stage === 3 ? 'purple' : 'teal'} size="sm">
            {habit.thisWeekCompletedDays}/{habit.weeklyTargetDays} days
          </Tag>
        </div>

        <p className="streak-card-status">{statusText}</p>

        <WeekDots days={habit.thisWeekDays} todayIndex={todayIdx} />

        {(habit.weeklyBonusCents > 0 || (showBestStreak && habit.bestWeekStreak > 0)) && (
          <div className="streak-card-footer">
            {habit.weeklyBonusCents > 0 && (
              <span className={`streak-prize-pill${hit ? ' streak-prize-pill-unlocked' : ''}`}>
                <Gift size={14} aria-hidden="true" />
                <span>
                  {hit
                    ? `${formatDollars(habit.weeklyBonusCents)} ready Monday`
                    : `${formatDollars(habit.weeklyBonusCents)} weekly bonus`}
                </span>
              </span>
            )}
            {showBestStreak && habit.bestWeekStreak > 0 && (
              <span className="streak-best-meta">Best: {habit.bestWeekStreak} wk</span>
            )}
          </div>
        )}
      </div>
    </Tile>
  );
}

/**
 * Illustrated monthly streak card for once-a-week chores (e.g., Clean toilets, Clean bathroom
 * sink), showing W1..W4 (or W1..W5 in 5-week months), themed 4-stage artwork, and monthly bonus.
 */
export function MonthlyStreakCard({
  habit,
  showBestStreak = false,
  compact = false,
}: {
  habit: KidMonthlyHabitView;
  showBestStreak?: boolean;
  compact?: boolean;
}) {
  const hit = habit.thisMonthCompletedWeeks >= habit.thisMonthTargetWeeks;
  const remaining = Math.max(0, habit.thisMonthTargetWeeks - habit.thisMonthCompletedWeeks);
  const stage = monthlyStreakStage(habit);
  const theme = resolveStreakTheme({
    streakTheme: habit.streakTheme,
    choreTitle: habit.choreTitle,
    choreIcon: habit.choreIcon,
  });
  const ratio = Math.min(
    1,
    habit.thisMonthCompletedWeeks / Math.max(1, habit.thisMonthTargetWeeks),
  );
  const dashOffset = RING_CIRCUMFERENCE * (1 - ratio);
  const monthLabel = formatMonthKey(habit.thisMonthKey, 'long');
  const shortMonth = MONTH_SHORT[Number(habit.thisMonthKey.split('-')[1]) - 1] ?? monthLabel;

  const statusText =
    hit && habit.currentMonthStreak >= 2
      ? `On fire! ${habit.currentMonthStreak} months in a row`
      : hit
        ? `${monthLabel} goal hit! Ready after ${shortMonth}`
        : remaining === 1
          ? `${monthLabel} · Just 1 more week to hit your goal!`
          : habit.thisMonthCompletedWeeks > 0
            ? `${monthLabel} · ${remaining} more weeks to hit your goal`
            : `${monthLabel} · Finish ${habit.thisMonthTargetWeeks} of ${habit.thisMonthTotalWeeks} weeks`;

  return (
    <Tile
      className={`streak-card streak-card-stage-${stage}${hit ? ' streak-card-hit' : ''}${
        compact ? ' streak-card-compact' : ''
      }`}
    >
      <div className="streak-card-media" aria-hidden="true">
        <div className="streak-ring-wrap">
          <svg className="streak-ring-svg" viewBox="0 0 100 100">
            <circle className="streak-ring-track" cx="50" cy="50" r={RING_RADIUS} />
            <circle
              className={`streak-ring-fill streak-ring-fill-stage-${stage}`}
              cx="50"
              cy="50"
              r={RING_RADIUS}
              strokeDasharray={RING_CIRCUMFERENCE}
              strokeDashoffset={dashOffset}
            />
          </svg>
          <img
            src={streakStageArtSrc(stage, theme)}
            alt=""
            className="streak-emblem-img"
            loading="lazy"
            decoding="async"
          />
        </div>
        {habit.currentMonthStreak > 0 && (
          <span className="streak-week-pill">
            <Fire size={12} aria-hidden="true" />
            <span>{habit.currentMonthStreak} mo</span>
          </span>
        )}
      </div>

      <div className="streak-card-body">
        <div className="streak-card-top">
          <div className="streak-card-name">
            {iconChoice(habit.choreIcon) && <IconBadge iconKey={habit.choreIcon} size={18} />}
            <span>{habit.choreTitle}</span>
          </div>
          <Tag type={hit ? 'green' : stage === 3 ? 'purple' : 'teal'} size="sm">
            {habit.thisMonthCompletedWeeks}/{habit.thisMonthTargetWeeks} wks
          </Tag>
        </div>

        <p className="streak-card-status">{statusText}</p>

        <MonthWeekDots
          weeks={habit.thisMonthWeeks}
          currentWeekIndex={habit.thisMonthCurrentWeekIndex}
        />

        {(habit.monthlyBonusCents > 0 || (showBestStreak && habit.bestMonthStreak > 0)) && (
          <div className="streak-card-footer">
            {habit.monthlyBonusCents > 0 && (
              <span className={`streak-prize-pill${hit ? ' streak-prize-pill-unlocked' : ''}`}>
                <Gift size={14} aria-hidden="true" />
                <span>
                  {hit
                    ? `${formatDollars(habit.monthlyBonusCents)} ready after ${shortMonth}`
                    : `${formatDollars(habit.monthlyBonusCents)} monthly bonus`}
                </span>
              </span>
            )}
            {showBestStreak && habit.bestMonthStreak > 0 && (
              <span className="streak-best-meta">Best: {habit.bestMonthStreak} mo</span>
            )}
          </div>
        )}
      </div>
    </Tile>
  );
}
