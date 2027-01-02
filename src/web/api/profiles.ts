// Kid profiles and seasonal badge showcase API types and helpers (ADR 0046). Permanent.
// Why it exists: keeps the online-only household profile showcase endpoints grouped together.
// Run by: App.tsx, KidProfile.tsx, ParentHome.tsx, and re-exported through src/web/api.ts.

import { send } from './client';

export type ProfileBadgeKind = 'badge' | 'challenge';

export interface HouseholdProfileSummary {
  id: number;
  displayName: string;
  avatarVersion: number | null;
  featuredTitle: string | null;
  totalEarnedBadges: number;
}

export interface ProfileBadgeItem {
  key: string;
  kind: ProfileBadgeKind;
  id: number;
  title: string;
  profileTitle: string | null;
  milestoneText?: string;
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

/** Lists active kids in the household with their public badge showcase summary. */
export function getHouseholdProfiles(): Promise<{ profiles: HouseholdProfileSummary[] }> {
  return send<{ profiles: HouseholdProfileSummary[] }>('GET', '/api/profiles');
}

/** Loads one active kid's money-free profile and seasonal badge showcase. */
export function getKidProfile(kidId: number): Promise<KidProfilePayload> {
  return send<KidProfilePayload>('GET', `/api/profiles/${kidId}`);
}

/** Saves a kid's equipped title and pinned favorite badges (own profile or View-as-kid). */
export function updateKidProfile(params: {
  featuredBadgeKey: string | null;
  pinnedBadgeKeys: string[];
  previewKidId?: number;
}): Promise<{ ok: true; featuredBadgeKey: string | null; pinnedBadgeKeys: string[] }> {
  const path =
    params.previewKidId !== undefined
      ? `/api/admin/kids/${params.previewKidId}/profile`
      : '/api/me/profile';
  return send('PATCH', path, {
    featuredBadgeKey: params.featuredBadgeKey,
    pinnedBadgeKeys: params.pinnedBadgeKeys,
  });
}
