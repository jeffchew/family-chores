// Repository for household kid profiles and seasonal badge showcases (migrations/0039_kid_profiles.sql,
// ADR 0046). Permanent.
//
// Why a dedicated repository: enforces the money-free, chore-free household showcase boundary in
// SQL (ADR 0003). Queries here never read balances, ledgers, bonus payouts, or chore templates —
// only active kids' display names, avatars, earned badges/challenges, personalization, and
// non-money milestone counts.
import type { ChoreBadgeMetric } from '../domain/achievements';
import {
  computeOverallDailyStreak,
  formatChallengeMilestone,
  formatChoreBadgeMilestone,
  groupBadgesBySeason,
  makeProfileBadgeKey,
  MAX_PINNED_BADGES,
  parseProfileBadgeKey,
  parseStoredPinnedBadgeKeys,
  type ProfileBadgeItem,
  type ProfileSeasonGroup,
} from '../domain/profiles';
import { localDate } from '../domain/recurrence';

const MAX_PROFILE_BADGES = 200;
const MAX_STREAK_SUBMISSIONS = 1000;

export interface HouseholdProfileSummary {
  id: number;
  displayName: string;
  avatarVersion: number | null;
  featuredTitle: string | null;
  totalEarnedBadges: number;
}

export interface KidProfileStats {
  totalBadgesEarned: number;
  allTimeChoresCompleted: number;
  bestDailyStreak: number;
  currentDailyStreak: number;
  streakMilestonesHit: number;
  goalsCompleted: number;
  vaultsMatured: number;
  seasonsCount: number;
}

export interface KidProfilePayload {
  kid: {
    id: number;
    displayName: string;
    avatarVersion: number | null;
    memberSince: number;
    featuredBadgeKey: string | null;
    featuredTitle: string | null;
    pinnedBadges: ProfileBadgeItem[];
  };
  stats: KidProfileStats;
  seasons: ProfileSeasonGroup[];
}

interface ActiveKidListRow {
  id: number;
  display_name: string;
  avatar_version: number | null;
  featured_badge_key: string | null;
  badge_count: number;
  challenge_count: number;
  featured_title: string | null;
}

interface KidHeaderRow {
  id: number;
  display_name: string;
  created_at: number;
  avatar_version: number | null;
  featured_badge_key: string | null;
  pinned_badges_json: string | null;
}

interface ClaimedBadgeRow {
  badge_id: number;
  claimed_at: number;
  title: string;
  profile_title: string;
  description: string;
  metric: ChoreBadgeMetric;
  threshold: number;
  season_label: string;
  icon: string | null;
  ends_on: string | null;
}

interface ClaimedChallengeRow {
  challenge_id: number;
  claimed_at: number;
  completed_count: number;
  title: string;
  profile_title: string;
  description: string;
  target_count: number;
  season_label: string;
  icon: string | null;
  ends_on: string;
}

interface CountRow {
  count: number;
}

interface SubmittedAtRow {
  submitted_at: number;
}

/** True when `kidId` is an active kid account (never true for parents or deactivated users). */
export async function isActiveKidForProfile(db: D1Database, kidId: number): Promise<boolean> {
  const row = await db
    .prepare("SELECT id FROM users WHERE id = ? AND role = 'kid' AND active = 1")
    .bind(kidId)
    .first<{ id: number }>();
  return row !== null;
}

/**
 * Lists all active kids in the household with their public profile summary (avatar version,
 * verified equipped title, and total earned badges) in one SQL query.
 */
export async function listHouseholdKidProfiles(db: D1Database): Promise<HouseholdProfileSummary[]> {
  const { results } = await db
    .prepare(
      `SELECT u.id,
              u.display_name,
              a.updated_at AS avatar_version,
              p.featured_badge_key,
              (SELECT COUNT(*) FROM chore_badge_claims bc WHERE bc.kid_id = u.id) AS badge_count,
              (SELECT COUNT(*) FROM countdown_challenge_claims cc WHERE cc.kid_id = u.id) AS challenge_count,
              COALESCE(
                (SELECT COALESCE(NULLIF(TRIM(b.profile_title), ''), b.title)
                 FROM chore_badge_claims bc
                 JOIN chore_badges b ON b.id = bc.badge_id
                 WHERE bc.kid_id = u.id
                   AND p.featured_badge_key = ('badge:' || bc.badge_id)
                 LIMIT 1),
                (SELECT NULLIF(TRIM(ch.profile_title), '')
                 FROM countdown_challenge_claims cc
                 JOIN countdown_challenges ch ON ch.id = cc.challenge_id
                 WHERE cc.kid_id = u.id
                   AND p.featured_badge_key = ('challenge:' || cc.challenge_id)
                 LIMIT 1)
              ) AS featured_title
       FROM users u
       LEFT JOIN user_avatars a ON a.user_id = u.id
       LEFT JOIN kid_profiles p ON p.kid_id = u.id
       WHERE u.role = 'kid' AND u.active = 1
       ORDER BY lower(u.display_name) ASC, u.id ASC`,
    )
    .all<ActiveKidListRow>();

  return results.map((r) => ({
    id: r.id,
    displayName: r.display_name,
    avatarVersion: r.avatar_version,
    featuredTitle: r.featured_title ?? null,
    totalEarnedBadges: (r.badge_count ?? 0) + (r.challenge_count ?? 0),
  }));
}

/**
 * Loads one active kid's money-free profile showcase in a single D1 batch (ADR 0046).
 * Returns null if `kidId` does not belong to an active kid.
 */
export async function getKidProfile(
  db: D1Database,
  kidId: number,
  nowSeconds: number,
): Promise<KidProfilePayload | null> {
  const [
    kidRes,
    badgeClaimsRes,
    challengeClaimsRes,
    weeklyClaimsRes,
    monthlyClaimsRes,
    goalsCompletedRes,
    vaultsMaturedRes,
    choresCountRes,
    streakRowsRes,
  ] = await db.batch([
    db
      .prepare(
        `SELECT u.id, u.display_name, u.created_at,
                a.updated_at AS avatar_version,
                p.featured_badge_key, p.pinned_badges_json
         FROM users u
         LEFT JOIN user_avatars a ON a.user_id = u.id
         LEFT JOIN kid_profiles p ON p.kid_id = u.id
         WHERE u.id = ? AND u.role = 'kid' AND u.active = 1`,
      )
      .bind(kidId),
    db
      .prepare(
        `SELECT c.badge_id, c.claimed_at,
                b.title, b.profile_title, b.description, b.metric, b.threshold,
                b.season_label, b.icon, b.ends_on
         FROM chore_badge_claims c
         JOIN chore_badges b ON b.id = c.badge_id
         WHERE c.kid_id = ?
         ORDER BY c.claimed_at DESC
         LIMIT ${MAX_PROFILE_BADGES}`,
      )
      .bind(kidId),
    db
      .prepare(
        `SELECT c.challenge_id, c.claimed_at, c.completed_count,
                ch.title, ch.profile_title, ch.description, ch.target_count,
                ch.season_label, ch.icon, ch.ends_on
         FROM countdown_challenge_claims c
         JOIN countdown_challenges ch ON ch.id = c.challenge_id
         WHERE c.kid_id = ?
         ORDER BY c.claimed_at DESC
         LIMIT ${MAX_PROFILE_BADGES}`,
      )
      .bind(kidId),
    db.prepare('SELECT COUNT(*) AS count FROM weekly_habit_claims WHERE kid_id = ?').bind(kidId),
    db.prepare('SELECT COUNT(*) AS count FROM monthly_habit_claims WHERE kid_id = ?').bind(kidId),
    db
      .prepare(
        "SELECT COUNT(*) AS count FROM savings_goals WHERE kid_id = ? AND status = 'completed'",
      )
      .bind(kidId),
    db
      .prepare("SELECT COUNT(*) AS count FROM investments WHERE kid_id = ? AND status = 'redeemed'")
      .bind(kidId),
    db
      .prepare(
        "SELECT COUNT(*) AS count FROM chore_submissions WHERE kid_id = ? AND status = 'approved'",
      )
      .bind(kidId),
    db
      .prepare(
        `SELECT submitted_at
         FROM chore_submissions
         WHERE kid_id = ? AND status = 'approved'
         ORDER BY submitted_at DESC
         LIMIT ${MAX_STREAK_SUBMISSIONS}`,
      )
      .bind(kidId),
  ]);

  const kidRow = ((kidRes?.results ?? []) as KidHeaderRow[])[0];
  if (!kidRow) return null;

  const badgeRows = (badgeClaimsRes?.results ?? []) as ClaimedBadgeRow[];
  const challengeRows = (challengeClaimsRes?.results ?? []) as ClaimedChallengeRow[];

  const allItems: ProfileBadgeItem[] = [
    ...badgeRows.map((b) => {
      const customTitle = (b.profile_title ?? '').trim();
      return {
        key: makeProfileBadgeKey('badge', b.badge_id),
        kind: 'badge' as const,
        id: b.badge_id,
        title: b.title,
        profileTitle: customTitle || b.title,
        milestoneText: formatChoreBadgeMilestone(b.metric, b.threshold),
        description: b.description ?? '',
        icon: b.icon,
        seasonLabel: b.season_label ?? '',
        endsOn: b.ends_on,
        earnedAt: b.claimed_at,
      };
    }),
    ...challengeRows.map((ch) => {
      const customTitle = (ch.profile_title ?? '').trim();
      return {
        key: makeProfileBadgeKey('challenge', ch.challenge_id),
        kind: 'challenge' as const,
        id: ch.challenge_id,
        title: ch.title,
        profileTitle: customTitle || null,
        milestoneText: formatChallengeMilestone(ch.completed_count, ch.target_count),
        description: ch.description ?? '',
        icon: ch.icon,
        seasonLabel: ch.season_label ?? '',
        endsOn: ch.ends_on,
        earnedAt: ch.claimed_at,
      };
    }),
  ];

  const { seasons, seasonsCount } = groupBadgesBySeason(allItems);

  // Build lookup from normalized items so pinned badges and equipped title use consistent season labels.
  const itemByKey = new Map<string, ProfileBadgeItem>();
  for (const s of seasons) {
    for (const item of s.badges) {
      itemByKey.set(item.key, item);
    }
  }

  const storedFeatured = parseProfileBadgeKey(kidRow.featured_badge_key);
  const rawFeaturedItem = storedFeatured ? (itemByKey.get(storedFeatured.key) ?? null) : null;
  const featuredItem = rawFeaturedItem?.profileTitle ? rawFeaturedItem : null;

  const pinnedKeys = parseStoredPinnedBadgeKeys(kidRow.pinned_badges_json);
  const pinnedBadges: ProfileBadgeItem[] = [];
  for (const key of pinnedKeys) {
    const item = itemByKey.get(key);
    if (item) pinnedBadges.push(item);
    if (pinnedBadges.length >= MAX_PINNED_BADGES) break;
  }

  const weeklyCount = ((weeklyClaimsRes?.results ?? []) as CountRow[])[0]?.count ?? 0;
  const monthlyCount = ((monthlyClaimsRes?.results ?? []) as CountRow[])[0]?.count ?? 0;
  const goalsCompleted = ((goalsCompletedRes?.results ?? []) as CountRow[])[0]?.count ?? 0;
  const vaultsMatured = ((vaultsMaturedRes?.results ?? []) as CountRow[])[0]?.count ?? 0;
  const allTimeChoresCompleted = ((choresCountRes?.results ?? []) as CountRow[])[0]?.count ?? 0;

  const streakTimes = ((streakRowsRes?.results ?? []) as SubmittedAtRow[]).map(
    (r) => r.submitted_at,
  );
  const todayYmd = localDate(new Date(nowSeconds * 1000));
  const { currentDailyStreak, bestDailyStreak } = computeOverallDailyStreak(streakTimes, todayYmd);

  return {
    kid: {
      id: kidRow.id,
      displayName: kidRow.display_name,
      avatarVersion: kidRow.avatar_version,
      memberSince: kidRow.created_at,
      featuredBadgeKey: featuredItem?.key ?? null,
      featuredTitle: featuredItem?.profileTitle ?? null,
      pinnedBadges,
    },
    stats: {
      totalBadgesEarned: allItems.length,
      allTimeChoresCompleted,
      bestDailyStreak,
      currentDailyStreak,
      streakMilestonesHit: weeklyCount + monthlyCount,
      goalsCompleted,
      vaultsMatured,
      seasonsCount,
    },
    seasons,
  };
}

export type UpdateProfileCustomizationResult =
  | { ok: true; featuredBadgeKey: string | null; pinnedBadgeKeys: string[] }
  | { ok: false; error: 'not_found' | 'invalid_badge' };

/**
 * Updates a kid's equipped title badge and pinned favorite badges after verifying that the target
 * is an active kid and every referenced badge/challenge is actually claimed by that kid.
 */
export async function updateKidProfileCustomization(
  db: D1Database,
  params: {
    kidId: number;
    featuredBadgeKey: string | null;
    pinnedBadgeKeys: readonly string[];
    now: number;
  },
): Promise<UpdateProfileCustomizationResult> {
  const { kidId, featuredBadgeKey, pinnedBadgeKeys, now } = params;

  const [kidRes, badgeClaimsRes, challengeClaimsRes] = await db.batch([
    db.prepare("SELECT id FROM users WHERE id = ? AND role = 'kid' AND active = 1").bind(kidId),
    db.prepare('SELECT badge_id FROM chore_badge_claims WHERE kid_id = ?').bind(kidId),
    db
      .prepare(
        `SELECT c.challenge_id, ch.profile_title
         FROM countdown_challenge_claims c
         JOIN countdown_challenges ch ON ch.id = c.challenge_id
         WHERE c.kid_id = ?`,
      )
      .bind(kidId),
  ]);

  if (((kidRes?.results ?? []) as { id: number }[]).length === 0) {
    return { ok: false, error: 'not_found' };
  }

  const ownedKeys = new Set<string>();
  const titleEligibleKeys = new Set<string>();
  for (const r of (badgeClaimsRes?.results ?? []) as { badge_id: number }[]) {
    const key = makeProfileBadgeKey('badge', r.badge_id);
    ownedKeys.add(key);
    titleEligibleKeys.add(key);
  }
  for (const r of (challengeClaimsRes?.results ?? []) as {
    challenge_id: number;
    profile_title: string;
  }[]) {
    const key = makeProfileBadgeKey('challenge', r.challenge_id);
    ownedKeys.add(key);
    if ((r.profile_title ?? '').trim().length > 0) {
      titleEligibleKeys.add(key);
    }
  }

  if (featuredBadgeKey !== null && !titleEligibleKeys.has(featuredBadgeKey)) {
    return { ok: false, error: 'invalid_badge' };
  }
  for (const key of pinnedBadgeKeys) {
    if (!ownedKeys.has(key)) {
      return { ok: false, error: 'invalid_badge' };
    }
  }

  const cleanPinned = [...pinnedBadgeKeys].slice(0, MAX_PINNED_BADGES);
  await db
    .prepare(
      `INSERT INTO kid_profiles (kid_id, featured_badge_key, pinned_badges_json, updated_at)
       VALUES (?, ?, ?, ?)
       ON CONFLICT (kid_id) DO UPDATE SET
         featured_badge_key = excluded.featured_badge_key,
         pinned_badges_json = excluded.pinned_badges_json,
         updated_at = excluded.updated_at`,
    )
    .bind(kidId, featuredBadgeKey, JSON.stringify(cleanPinned), now)
    .run();

  return {
    ok: true,
    featuredBadgeKey,
    pinnedBadgeKeys: cleanPinned,
  };
}
