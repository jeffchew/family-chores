// Pure chore-streak analytics helper shared by Kid Insights and unit tests (ADR 0031). Permanent.
import { localDate } from './recurrence';

const MS_PER_DAY = 86_400_000;

function toDayNumber(ymd: string): number {
  const [y = 1970, m = 1, d = 1] = ymd.split('-').map(Number);
  return Date.UTC(y, m - 1, d) / MS_PER_DAY;
}

/** Computes current and best consecutive-day chore streaks in household calendar days. */
export function computeChoreStreaks(
  approvedTimestamps: readonly number[],
  today: string,
): { currentStreakDays: number; bestStreakDays: number; completedToday: boolean } {
  const daySet = new Set<number>();
  for (const ts of approvedTimestamps) {
    daySet.add(toDayNumber(localDate(new Date(ts * 1000))));
  }
  if (daySet.size === 0) {
    return { currentStreakDays: 0, bestStreakDays: 0, completedToday: false };
  }

  const todayNum = toDayNumber(today);
  const completedToday = daySet.has(todayNum);

  // Best streak across sorted unique day numbers.
  const sorted = [...daySet].sort((a, b) => a - b);
  let best = 1;
  let run = 1;
  for (let i = 1; i < sorted.length; i += 1) {
    if (sorted[i]! === sorted[i - 1]! + 1) {
      run += 1;
      if (run > best) best = run;
    } else {
      run = 1;
    }
  }

  // Current streak stays active through today until midnight even if today's first chore is pending.
  let current = 0;
  let cursor = completedToday ? todayNum : todayNum - 1;
  while (daySet.has(cursor)) {
    current += 1;
    cursor -= 1;
  }

  return { currentStreakDays: current, bestStreakDays: best, completedToday };
}
