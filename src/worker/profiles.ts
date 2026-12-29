// Pure helpers for kid profiles, badge keys, season grouping, and overall daily streaks (ADR 0046).
// Permanent.
//
// Why pure: keeps season normalization, badge key validation, pinned-badge parsing, and overall
// streak math free of D1 and clocks so unit tests cover every boundary cleanly.
import { computeDayStreakSince, type ChoreBadgeMetric } from './achievements';
import { localDate } from './recurrence';

export type ProfileBadgeKind = 'badge' | 'challenge';

/** Maximum number of favorite badges a kid can pin to the top of their profile showcase. */
export const MAX_PINNED_BADGES = 3;

const BADGE_KEY_RE = /^(badge|challenge):([1-9]\d*)$/;
const YEAR_FIRST_SEASON_RE = /^(20\d{2})\s+(winter|spring|summer|fall|autumn)$/i;
const SEASON_FIRST_YEAR_RE = /^(winter|spring|summer|fall|autumn)\s+(20\d{2})$/i;
const YMD_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const FOUR_DIGIT_YEAR_RE = /\b(20\d{2})\b/;

type CanonicalSeasonName = 'Winter' | 'Spring' | 'Summer' | 'Fall';

const SEASON_ORDER: Record<CanonicalSeasonName, number> = {
  Winter: 1,
  Spring: 2,
  Summer: 3,
  Fall: 4,
};

function normalizeSeasonWord(raw: string): CanonicalSeasonName {
  const lower = raw.toLowerCase();
  if (lower === 'winter') return 'Winter';
  if (lower === 'spring') return 'Spring';
  if (lower === 'summer') return 'Summer';
  return 'Fall'; // Covers both 'fall' and 'autumn'.
}

/** Builds a stable profile badge key like `"badge:12"` or `"challenge:4"`. */
export function makeProfileBadgeKey(kind: ProfileBadgeKind, id: number): string {
  return `${kind}:${id}`;
}

/** Parses a profile badge key into its kind and positive integer id, or null if invalid. */
export function parseProfileBadgeKey(
  raw: unknown,
): { kind: ProfileBadgeKind; id: number; key: string } | null {
  if (typeof raw !== 'string') return null;
  const match = BADGE_KEY_RE.exec(raw.trim());
  if (!match) return null;
  const kind = match[1] as ProfileBadgeKind;
  const id = Number(match[2]);
  if (!Number.isSafeInteger(id) || id < 1) return null;
  return { kind, id, key: `${kind}:${id}` };
}

/** Parses the stored `pinned_badges_json` column into up to MAX_PINNED_BADGES valid unique keys. */
export function parseStoredPinnedBadgeKeys(raw: string | null | undefined): string[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const item of parsed) {
      const valid = parseProfileBadgeKey(item);
      if (!valid || seen.has(valid.key)) continue;
      seen.add(valid.key);
      out.push(valid.key);
      if (out.length >= MAX_PINNED_BADGES) break;
    }
    return out;
  } catch {
    return [];
  }
}

export interface ResolvedSeason {
  key: string;
  label: string;
  /** Higher scores sort first; -1 is reserved for the trailing "All-time" bucket. */
  sortScore: number;
  /** False only for the fallback "All-time" bucket (not counted as a distinct season). */
  isSeasonal: boolean;
}

/**
 * Derives a standard season bucket from an inclusive YYYY-MM-DD end date, matching the household
 * season calendar in ChallengesAndBadges.tsx (Dec 21..Mar 19 = Winter of the following/same year).
 */
export function seasonFromDate(ymd: string): ResolvedSeason | null {
  const match = YMD_RE.exec(ymd.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const md = month * 100 + day;

  let season: CanonicalSeasonName;
  let seasonYear = year;
  if (md >= 1221) {
    season = 'Winter';
    seasonYear = year + 1;
  } else if (md <= 319) {
    season = 'Winter';
  } else if (md <= 620) {
    season = 'Spring';
  } else if (md <= 922) {
    season = 'Summer';
  } else {
    season = 'Fall';
  }

  const order = SEASON_ORDER[season];
  return {
    key: `${seasonYear}-${season.toLowerCase()}`,
    label: `${season} ${seasonYear}`,
    sortScore: seasonYear * 10 + order,
    isSeasonal: true,
  };
}

/**
 * Normalizes a badge/challenge's optional `seasonLabel` and optional `endsOn` date into a single
 * canonical season section so `"2027 Winter"`, `"Winter 2027"`, and a late-December 2026 challenge
 * all group cleanly under `"Winter 2027"`.
 */
export function resolveProfileSeason(
  seasonLabel: string | null | undefined,
  endsOn: string | null | undefined,
): ResolvedSeason {
  const trimmed = (seasonLabel ?? '').trim();
  if (trimmed.length > 0) {
    const yearFirst = YEAR_FIRST_SEASON_RE.exec(trimmed);
    if (yearFirst) {
      const year = Number(yearFirst[1]);
      const season = normalizeSeasonWord(yearFirst[2]!);
      return {
        key: `${year}-${season.toLowerCase()}`,
        label: `${season} ${year}`,
        sortScore: year * 10 + SEASON_ORDER[season],
        isSeasonal: true,
      };
    }
    const seasonFirst = SEASON_FIRST_YEAR_RE.exec(trimmed);
    if (seasonFirst) {
      const season = normalizeSeasonWord(seasonFirst[1]!);
      const year = Number(seasonFirst[2]);
      return {
        key: `${year}-${season.toLowerCase()}`,
        label: `${season} ${year}`,
        sortScore: year * 10 + SEASON_ORDER[season],
        isSeasonal: true,
      };
    }
    const yearMatch = FOUR_DIGIT_YEAR_RE.exec(trimmed);
    const customScore = yearMatch ? Number(yearMatch[1]) * 10 : 0;
    return {
      key: `custom:${trimmed.toLowerCase()}`,
      label: trimmed,
      sortScore: customScore,
      isSeasonal: true,
    };
  }

  if (endsOn) {
    const derived = seasonFromDate(endsOn);
    if (derived) return derived;
  }

  return {
    key: 'all-time',
    label: 'All-time',
    sortScore: -1,
    isSeasonal: false,
  };
}

/** Formats a per-chore badge's achieved milestone without exposing chore names or money. */
export function formatChoreBadgeMilestone(metric: ChoreBadgeMetric, threshold: number): string {
  if (metric === 'day_streak') return `${threshold}-day streak`;
  if (metric === 'weekly_streak') return `${threshold}-week streak`;
  return threshold === 1 ? '1 completion' : `${threshold} completions`;
}

/** Formats a countdown challenge's achieved completion count for the profile showcase. */
export function formatChallengeMilestone(completedCount: number, targetCount: number): string {
  const count = Math.max(completedCount, targetCount);
  return count === 1 ? '1 completion' : `${count} completions`;
}

export interface ProfileBadgeItem {
  key: string;
  kind: ProfileBadgeKind;
  id: number;
  title: string;
  /** Equipable profile title (override or badge name for badges; explicit title or null for challenges). */
  profileTitle: string | null;
  /** Non-money milestone achieved to earn this badge, e.g. "21 completions" or "7-day streak". */
  milestoneText: string;
  description: string;
  icon: string | null;
  seasonLabel: string;
  endsOn: string | null;
  earnedAt: number;
}

export interface ProfileSeasonGroup {
  seasonKey: string;
  seasonLabel: string;
  badges: ProfileBadgeItem[];
}

/**
 * Groups earned badges and countdown challenges into seasonal sections ordered newest season first
 * (with open-ended "All-time" badges last). Badges inside each season sort newest-earned first.
 */
export function groupBadgesBySeason(items: readonly ProfileBadgeItem[]): {
  seasons: ProfileSeasonGroup[];
  seasonsCount: number;
} {
  const buckets = new Map<
    string,
    {
      meta: ResolvedSeason;
      latestEarnedAt: number;
      badges: ProfileBadgeItem[];
    }
  >();

  for (const item of items) {
    const meta = resolveProfileSeason(item.seasonLabel, item.endsOn);
    let bucket = buckets.get(meta.key);
    if (!bucket) {
      bucket = { meta, latestEarnedAt: item.earnedAt, badges: [] };
      buckets.set(meta.key, bucket);
    }
    if (item.earnedAt > bucket.latestEarnedAt) {
      bucket.latestEarnedAt = item.earnedAt;
    }
    bucket.badges.push({
      ...item,
      seasonLabel: meta.isSeasonal ? meta.label : '',
    });
  }

  const ordered = [...buckets.values()].sort(
    (a, b) =>
      b.meta.sortScore - a.meta.sortScore ||
      b.latestEarnedAt - a.latestEarnedAt ||
      a.meta.label.localeCompare(b.meta.label),
  );

  let seasonsCount = 0;
  const seasons: ProfileSeasonGroup[] = ordered.map((bucket) => {
    if (bucket.meta.isSeasonal) seasonsCount += 1;
    bucket.badges.sort((a, b) => b.earnedAt - a.earnedAt || a.title.localeCompare(b.title));
    return {
      seasonKey: bucket.meta.key,
      seasonLabel: bucket.meta.label,
      badges: bucket.badges,
    };
  });

  return { seasons, seasonsCount };
}

/**
 * Computes overall current and best consecutive-day chore streaks from approved submission epoch
 * timestamps, matching the local-day streak semantics of My progress (ADR 0031).
 */
export function computeOverallDailyStreak(
  submittedAtList: readonly number[],
  todayYmd: string,
): { currentDailyStreak: number; bestDailyStreak: number } {
  if (submittedAtList.length === 0) {
    return { currentDailyStreak: 0, bestDailyStreak: 0 };
  }
  const days = submittedAtList.map((sec) => localDate(new Date(sec * 1000)));
  const earliest = days.reduce((min, d) => (d < min ? d : min), days[0]!);
  const { currentDayStreak, bestDayStreak } = computeDayStreakSince(days, earliest, todayYmd);
  return {
    currentDailyStreak: currentDayStreak,
    bestDailyStreak: bestDayStreak,
  };
}
