// Tests for kid profiles and seasonal badge showcase (ADR 0046). Permanent.
//
// Covers:
// - Pure season normalization, date-to-season mapping, badge key parsing, pinned badges parsing,
//   and overall daily streak computation (src/worker/profiles.ts).
// - API endpoints: GET /api/profiles, GET /api/profiles/:id, GET /api/profiles/:id/avatar,
//   PATCH /api/me/profile, PATCH /api/admin/kids/:id/profile, and challenge seasonLabel support.
// - Strict money-free, chore-free showcase boundary and sibling/role authorization checks.
import { env } from 'cloudflare:workers';
import { beforeAll, describe, expect, it } from 'vitest';
import {
  computeOverallDailyStreak,
  formatChallengeMilestone,
  formatChoreBadgeMilestone,
  groupBadgesBySeason,
  makeProfileBadgeKey,
  parseProfileBadgeKey,
  parseStoredPinnedBadgeKeys,
  resolveProfileSeason,
  seasonFromDate,
} from '../../../src/worker/domain/profiles';
import { setAvatar } from '../../../src/worker/repositories/avatars';
import { app, call, resetAuthTables, signedIn, type Caller } from '../../helpers';

const ONE_PIXEL_PNG = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, 0x08, 0x06, 0x00, 0x00, 0x00, 0x1f, 0x15, 0xc4,
  0x89, 0x00, 0x00, 0x00, 0x0a, 0x49, 0x44, 0x41, 0x54, 0x78, 0x9c, 0x63, 0x00, 0x01, 0x00, 0x00,
  0x05, 0x00, 0x01, 0x0d, 0x0a, 0x2d, 0xb4, 0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44, 0xae,
  0x42, 0x60, 0x82,
]);

describe('pure profile helpers (src/worker/profiles.ts)', () => {
  it('parses valid badge keys and rejects malformed values', () => {
    expect(parseProfileBadgeKey('badge:12')).toEqual({ kind: 'badge', id: 12, key: 'badge:12' });
    expect(parseProfileBadgeKey('challenge:3')).toEqual({
      kind: 'challenge',
      id: 3,
      key: 'challenge:3',
    });
    expect(parseProfileBadgeKey('badge:0')).toBeNull();
    expect(parseProfileBadgeKey('other:1')).toBeNull();
    expect(parseProfileBadgeKey(42)).toBeNull();
  });

  it('parses stored pinned badge JSON with deduplication and max 3 cap', () => {
    expect(
      parseStoredPinnedBadgeKeys(
        JSON.stringify(['badge:1', 'badge:1', 'challenge:2', 'bad', 'badge:3', 'badge:4']),
      ),
    ).toEqual(['badge:1', 'challenge:2', 'badge:3']);
    expect(parseStoredPinnedBadgeKeys('not-json')).toEqual([]);
    expect(parseStoredPinnedBadgeKeys(null)).toEqual([]);
  });

  it('normalizes season labels and derives seasons from end dates consistently', () => {
    expect(resolveProfileSeason('2027 Winter', null)).toMatchObject({
      key: '2027-winter',
      label: 'Winter 2027',
      isSeasonal: true,
    });
    expect(resolveProfileSeason('winter 2027', null)).toMatchObject({
      key: '2027-winter',
      label: 'Winter 2027',
      isSeasonal: true,
    });
    expect(resolveProfileSeason('2026 Autumn', null)).toMatchObject({
      key: '2026-fall',
      label: 'Fall 2026',
      isSeasonal: true,
    });
    // Late December holiday challenge rolls into the upcoming Winter season.
    expect(seasonFromDate('2026-12-25')).toMatchObject({
      key: '2027-winter',
      label: 'Winter 2027',
    });
    expect(seasonFromDate('2027-03-19')?.label).toBe('Winter 2027');
    expect(seasonFromDate('2027-03-20')?.label).toBe('Spring 2027');
    expect(seasonFromDate('2027-06-21')?.label).toBe('Summer 2027');
    expect(seasonFromDate('2027-09-23')?.label).toBe('Fall 2027');

    // Open-ended badges with no season label or end date land in All-time.
    expect(resolveProfileSeason('', null)).toMatchObject({
      key: 'all-time',
      label: 'All-time',
      isSeasonal: false,
    });
  });

  it('groups badges newest season first with All-time last and counts distinct seasons', () => {
    const grouped = groupBadgesBySeason([
      {
        key: 'badge:1',
        kind: 'badge',
        id: 1,
        title: 'Timeless Helper',
        profileTitle: 'Timeless Helper',
        milestoneText: '10 completions',
        description: '',
        icon: null,
        seasonLabel: '',
        endsOn: null,
        earnedAt: 2000,
      },
      {
        key: 'challenge:1',
        kind: 'challenge',
        id: 1,
        title: 'Christmas Practice Challenge',
        profileTitle: 'Holiday Practice Champ',
        milestoneText: '12 completions',
        description: 'Complete your practice chores before Christmas to earn the holiday bonus!',
        icon: 'badge-2026-christmas-practice',
        seasonLabel: '',
        endsOn: '2026-12-25',
        earnedAt: 1000,
      },
      {
        key: 'badge:2',
        kind: 'badge',
        id: 2,
        title: 'Snowy Page Turner',
        profileTitle: 'Snowy Page Turner',
        milestoneText: '7 completions',
        description: '',
        icon: 'badge-2027-winter-reading-1',
        seasonLabel: '2027 Winter',
        endsOn: '2027-03-19',
        earnedAt: 1500,
      },
      {
        key: 'badge:3',
        kind: 'badge',
        id: 3,
        title: 'Budding Reader',
        profileTitle: 'Budding Reader',
        milestoneText: '7-day streak',
        description: '',
        icon: null,
        seasonLabel: '2027 Spring',
        endsOn: '2027-06-20',
        earnedAt: 2500,
      },
    ]);

    expect(grouped.seasonsCount).toBe(2);
    expect(grouped.seasons.map((s) => s.seasonLabel)).toEqual([
      'Spring 2027',
      'Winter 2027',
      'All-time',
    ]);
    // Both the Dec 2026 Christmas challenge and 2027 Winter badge group under Winter 2027, newest earned first.
    expect(grouped.seasons[1]!.badges.map((b) => b.title)).toEqual([
      'Snowy Page Turner',
      'Christmas Practice Challenge',
    ]);
  });

  it('computes overall current and best daily streaks', () => {
    const noonUtc = (ymd: string) => Math.floor(Date.parse(`${ymd}T17:00:00Z`) / 1000);
    expect(computeOverallDailyStreak([], '2026-12-29')).toEqual({
      currentDailyStreak: 0,
      bestDailyStreak: 0,
    });
    expect(
      computeOverallDailyStreak(
        [
          noonUtc('2026-12-20'),
          noonUtc('2026-12-21'),
          noonUtc('2026-12-22'),
          noonUtc('2026-12-28'),
          noonUtc('2026-12-29'),
        ],
        '2026-12-29',
      ),
    ).toEqual({
      currentDailyStreak: 2,
      bestDailyStreak: 3,
    });
  });

  it('formats milestone labels for badges and challenges with singular/plural grammar', () => {
    expect(formatChoreBadgeMilestone('total_completions', 1)).toBe('1 completion');
    expect(formatChoreBadgeMilestone('total_completions', 21)).toBe('21 completions');
    expect(formatChoreBadgeMilestone('day_streak', 7)).toBe('7-day streak');
    expect(formatChoreBadgeMilestone('weekly_streak', 4)).toBe('4-week streak');
    expect(formatChallengeMilestone(12, 10)).toBe('12 completions');
    expect(formatChallengeMilestone(1, 1)).toBe('1 completion');
  });
});

describe('household kid profiles API (ADR 0046)', () => {
  let parent: Caller;
  let kidA: Caller;
  let kidB: Caller;
  let inactiveKid: Caller;
  let claimedBadgeId: number;
  let customTitleBadgeId: number;
  let claimedChallengeId: number;
  let badgeOnlyChallengeId: number;
  let unearnedBadgeId: number;

  beforeAll(async () => {
    await resetAuthTables();
    parent = await signedIn('parent', 'Pat');
    kidA = await signedIn('kid', 'Maya');
    kidB = await signedIn('kid', 'Leo');
    inactiveKid = await signedIn('kid', 'OldKid');

    await env.DB.prepare('UPDATE users SET active = 0 WHERE id = ?').bind(inactiveKid.id).run();

    // Seed an avatar for Maya and Pat so we can verify sibling avatar access and parent 404.
    await setAvatar(
      env.DB,
      kidA.id,
      { type: 'image/png', bytes: ONE_PIXEL_PNG.buffer },
      1700000001,
    );
    await setAvatar(
      env.DB,
      parent.id,
      { type: 'image/png', bytes: ONE_PIXEL_PNG.buffer },
      1700000002,
    );

    // Create a chore for Maya, submit and approve it so she earns a badge and a countdown challenge.
    const choreRes = await call('POST', '/api/admin/chores', {
      as: parent,
      body: {
        title: 'Reading',
        valueCents: 100,
        kind: 'recurring',
        cadence: { type: 'daily' },
        kidIds: [kidA.id],
      },
    });
    expect(choreRes.status).toBe(201);
    const { id: choreId } = (await choreRes.json()) as { id: number };

    // Create a 2027 Winter badge (1 completion, $2.00) and an unearned badge (10 completions).
    const badgeRes = await call('POST', '/api/admin/chore-badges', {
      as: parent,
      body: {
        templateId: choreId,
        seasonLabel: '2027 Winter',
        metric: 'total_completions',
        startsOn: '2025-01-01',
        endsOn: '2099-12-31',
        tiers: [
          {
            title: 'Snowy Page Turner',
            description: 'Read a chapter in winter!',
            threshold: 1,
            bonusCents: 200,
          },
          {
            title: 'Winter Chapter Milestone',
            profileTitle: 'Winter Book Hero',
            description: 'Hit your winter milestone!',
            threshold: 1,
            bonusCents: 100,
          },
          {
            title: 'Frosty Library Legend',
            description: 'Read all season long!',
            threshold: 10,
            bonusCents: 800,
          },
        ],
      },
    });
    expect(badgeRes.status).toBe(201);
    const { badges } = (await badgeRes.json()) as { badges: { id: number; title: string }[] };
    claimedBadgeId = badges.find((b) => b.title === 'Snowy Page Turner')!.id;
    customTitleBadgeId = badges.find((b) => b.title === 'Winter Chapter Milestone')!.id;
    unearnedBadgeId = badges.find((b) => b.title === 'Frosty Library Legend')!.id;

    // Create a Christmas Practice Challenge with explicit seasonLabel and profileTitle.
    const challengeRes = await call('POST', '/api/admin/challenges', {
      as: parent,
      body: {
        title: 'Christmas Practice Challenge',
        profileTitle: 'Holiday Practice Champ',
        description: 'Complete your practice chores before Christmas to earn the holiday bonus!',
        seasonLabel: 'Winter 2027',
        startsOn: '2025-01-01',
        endsOn: '2099-12-25',
        targetCount: 1,
        bonusCents: 500,
        icon: 'badge-2026-christmas-practice',
        choreIds: [choreId],
      },
    });
    expect(challengeRes.status).toBe(201);
    const { challenge } = (await challengeRes.json()) as {
      challenge: { id: number; seasonLabel: string; profileTitle: string };
    };
    expect(challenge.seasonLabel).toBe('Winter 2027');
    expect(challenge.profileTitle).toBe('Holiday Practice Champ');
    claimedChallengeId = challenge.id;

    // Create a second challenge with blank profileTitle (badge-only, cannot be equipped as title).
    const badgeOnlyRes = await call('POST', '/api/admin/challenges', {
      as: parent,
      body: {
        title: 'New Year Sprint',
        description: 'A quick winter sprint.',
        seasonLabel: 'Winter 2027',
        startsOn: '2025-01-01',
        endsOn: '2099-12-31',
        targetCount: 1,
        bonusCents: 0,
        choreIds: [choreId],
      },
    });
    expect(badgeOnlyRes.status).toBe(201);
    badgeOnlyChallengeId = ((await badgeOnlyRes.json()) as { challenge: { id: number } }).challenge
      .id;

    // Maya completes Reading and parent approves it.
    const choresRes = await call('GET', '/api/me/chores', { as: kidA });
    const { chores } = (await choresRes.json()) as { chores: { id: number }[] };
    const subRes = await call('POST', `/api/me/chores/${chores[0]!.id}/submit`, {
      as: kidA,
      body: { clientId: 'profile-sub-1' },
    });
    expect(subRes.status).toBe(201);
    const { id: submissionId } = (await subRes.json()) as { id: number };
    const approveRes = await call('POST', `/api/admin/submissions/${submissionId}/approve`, {
      as: parent,
      body: {},
    });
    expect(approveRes.status).toBe(200);

    // Maya claims both chore badges and both countdown challenges.
    for (const path of [
      `/api/me/achievements/claim-badge/${claimedBadgeId}`,
      `/api/me/achievements/claim-badge/${customTitleBadgeId}`,
      `/api/me/achievements/claim-challenge/${claimedChallengeId}`,
      `/api/me/achievements/claim-challenge/${badgeOnlyChallengeId}`,
    ]) {
      const claimRes = await call('POST', path, { as: kidA, body: {} });
      expect(claimRes.status).toBe(200);
    }
  });

  it('lists only active kids in GET /api/profiles for kids and parents', async () => {
    const res = await call('GET', '/api/profiles', { as: kidB });
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      profiles: { id: number; displayName: string; totalEarnedBadges: number }[];
    };
    expect(body.profiles.map((p) => p.displayName)).toEqual(['Leo', 'Maya']);
    expect(body.profiles.find((p) => p.id === kidA.id)?.totalEarnedBadges).toBe(4);
    expect(body.profiles.find((p) => p.id === kidB.id)?.totalEarnedBadges).toBe(0);
    expect(body.profiles.some((p) => p.id === parent.id || p.id === inactiveKid.id)).toBe(false);
  });

  it('lets a sibling view earned badges grouped by season without exposing money or chores', async () => {
    const res = await call('GET', `/api/profiles/${kidA.id}`, { as: kidB });
    expect(res.status).toBe(200);
    const payload = (await res.json()) as {
      kid: {
        id: number;
        displayName: string;
        featuredTitle: string | null;
        pinnedBadges: unknown[];
      };
      stats: {
        totalBadgesEarned: number;
        allTimeChoresCompleted: number;
        bestDailyStreak: number;
        seasonsCount: number;
      };
      seasons: {
        seasonKey: string;
        seasonLabel: string;
        badges: { title: string; description: string; milestoneText: string; earnedAt: number }[];
      }[];
    };

    expect(payload.kid.displayName).toBe('Maya');
    expect(payload.stats.totalBadgesEarned).toBe(4);
    expect(payload.stats.allTimeChoresCompleted).toBe(1);
    expect(payload.stats.bestDailyStreak).toBeGreaterThanOrEqual(1);
    expect(payload.stats.seasonsCount).toBe(1);

    // All claimed trophies normalize into the single Winter 2027 season; unearned badge is excluded.
    expect(payload.seasons).toHaveLength(1);
    expect(payload.seasons[0]!.seasonLabel).toBe('Winter 2027');
    const titles = payload.seasons[0]!.badges.map((b) => b.title);
    expect(titles).toContain('Christmas Practice Challenge');
    expect(titles).toContain('Snowy Page Turner');
    expect(titles).toContain('Winter Chapter Milestone');
    expect(titles).toContain('New Year Sprint');
    expect(titles).not.toContain('Frosty Library Legend');

    const chItem = payload.seasons[0]!.badges.find(
      (b) => b.title === 'Christmas Practice Challenge',
    );
    expect(chItem?.description).toBe(
      'Complete your practice chores before Christmas to earn the holiday bonus!',
    );
    expect(chItem?.milestoneText).toBe('1 completion');
    const snowyBadge = payload.seasons[0]!.badges.find((b) => b.title === 'Snowy Page Turner');
    expect(snowyBadge?.milestoneText).toBe('1 completion');

    // Strictly money-free and chore-free payload check.
    const serialized = JSON.stringify(payload);
    expect(serialized).not.toContain('bonusCents');
    expect(serialized).not.toContain('balanceCents');
    expect(serialized).not.toContain('savingsCents');
    expect(serialized).not.toContain('choreTitle');
    expect(serialized).not.toContain('Reading');
  });

  it('returns 404 for parent or inactive kid profiles and 400 for invalid ids', async () => {
    expect((await call('GET', `/api/profiles/${parent.id}`, { as: kidA })).status).toBe(404);
    expect((await call('GET', `/api/profiles/${inactiveKid.id}`, { as: kidA })).status).toBe(404);
    expect((await call('GET', '/api/profiles/999999', { as: kidA })).status).toBe(404);
    expect((await call('GET', '/api/profiles/abc', { as: kidA })).status).toBe(400);
  });

  it('serves active kid avatars to siblings with versioned cache headers and blocks parent avatars', async () => {
    const versioned = await app.fetch(
      new Request(`http://localhost/api/profiles/${kidA.id}/avatar?u=${kidA.id}&v=1700000001`, {
        headers: { Cookie: kidB.cookie },
      }),
      env,
    );
    expect(versioned.status).toBe(200);
    expect(versioned.headers.get('Content-Type')).toBe('image/png');
    expect(versioned.headers.get('Cache-Control')).toContain('immutable');

    const unversioned = await app.fetch(
      new Request(`http://localhost/api/profiles/${kidA.id}/avatar`, {
        headers: { Cookie: kidB.cookie },
      }),
      env,
    );
    expect(unversioned.status).toBe(200);
    expect(unversioned.headers.get('Cache-Control')).toBe('private, no-store');

    // Parent and deactivated kid avatars are hidden behind 404.
    expect((await call('GET', `/api/profiles/${parent.id}/avatar`, { as: kidB })).status).toBe(404);
    expect((await call('GET', `/api/profiles/${inactiveKid.id}/avatar`, { as: kidB })).status).toBe(
      404,
    );
  });

  it('lets a kid customize their own title and pinned badges and blocks invalid or unearned badges', async () => {
    const badgeKey = makeProfileBadgeKey('badge', claimedBadgeId);
    const challengeKey = makeProfileBadgeKey('challenge', claimedChallengeId);
    const unearnedKey = makeProfileBadgeKey('badge', unearnedBadgeId);

    // Rejects unearned badge.
    expect(
      (
        await call('PATCH', '/api/me/profile', {
          as: kidA,
          body: { featuredBadgeKey: unearnedKey, pinnedBadgeKeys: [] },
        })
      ).status,
    ).toBe(400);

    // Rejects sibling's earned badge when kidB tries to equip Maya's badge.
    expect(
      (
        await call('PATCH', '/api/me/profile', {
          as: kidB,
          body: { featuredBadgeKey: badgeKey, pinnedBadgeKeys: [] },
        })
      ).status,
    ).toBe(400);

    // Rejects duplicates and >3 pinned badges.
    expect(
      (
        await call('PATCH', '/api/me/profile', {
          as: kidA,
          body: { featuredBadgeKey: null, pinnedBadgeKeys: [badgeKey, badgeKey] },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await call('PATCH', '/api/me/profile', {
          as: kidA,
          body: {
            featuredBadgeKey: null,
            pinnedBadgeKeys: ['badge:1', 'badge:2', 'badge:3', 'badge:4'],
          },
        })
      ).status,
    ).toBe(400);

    // Parent has no kid profile of their own on PATCH /api/me/profile (returns 404 like /api/me/goal).
    expect(
      (
        await call('PATCH', '/api/me/profile', {
          as: parent,
          body: { featuredBadgeKey: null, pinnedBadgeKeys: [] },
        })
      ).status,
    ).toBe(404);

    // Valid save by Maya.
    const saveRes = await call('PATCH', '/api/me/profile', {
      as: kidA,
      body: { featuredBadgeKey: badgeKey, pinnedBadgeKeys: [challengeKey, badgeKey] },
    });
    expect(saveRes.status).toBe(200);

    // Sibling sees Maya's updated equipped title and pinned badges in both list and detail endpoints.
    const listRes = await call('GET', '/api/profiles', { as: kidB });
    const listBody = (await listRes.json()) as {
      profiles: { id: number; featuredTitle: string | null }[];
    };
    expect(listBody.profiles.find((p) => p.id === kidA.id)?.featuredTitle).toBe(
      'Snowy Page Turner',
    );

    const detailRes = await call('GET', `/api/profiles/${kidA.id}`, { as: kidB });
    const detail = (await detailRes.json()) as {
      kid: {
        featuredBadgeKey: string | null;
        featuredTitle: string | null;
        pinnedBadges: { key: string; title: string }[];
      };
    };
    expect(detail.kid.featuredBadgeKey).toBe(badgeKey);
    expect(detail.kid.featuredTitle).toBe('Snowy Page Turner');
    expect(detail.kid.pinnedBadges.map((b) => b.key)).toEqual([challengeKey, badgeKey]);

    // Parent View-as-kid parity: parent equips the challenge's custom profileTitle ("Holiday Practice Champ").
    const adminSave = await call('PATCH', `/api/admin/kids/${kidA.id}/profile`, {
      as: parent,
      body: { featuredBadgeKey: challengeKey, pinnedBadgeKeys: [badgeKey] },
    });
    expect(adminSave.status).toBe(200);

    const chTitleDetail = (await (
      await call('GET', `/api/profiles/${kidA.id}`, { as: kidB })
    ).json()) as { kid: { featuredTitle: string | null } };
    expect(chTitleDetail.kid.featuredTitle).toBe('Holiday Practice Champ');

    // Equipping a chore badge with a custom profileTitle override uses the override.
    const customBadgeKey = makeProfileBadgeKey('badge', customTitleBadgeId);
    const customBadgeSave = await call('PATCH', '/api/me/profile', {
      as: kidA,
      body: { featuredBadgeKey: customBadgeKey, pinnedBadgeKeys: [badgeKey] },
    });
    expect(customBadgeSave.status).toBe(200);
    const customBadgeDetail = (await (
      await call('GET', `/api/profiles/${kidA.id}`, { as: kidB })
    ).json()) as { kid: { featuredTitle: string | null } };
    expect(customBadgeDetail.kid.featuredTitle).toBe('Winter Book Hero');

    // Badge-only challenge (blank profileTitle) can be pinned, but cannot be equipped as a title.
    const badgeOnlyKey = makeProfileBadgeKey('challenge', badgeOnlyChallengeId);
    expect(
      (
        await call('PATCH', '/api/me/profile', {
          as: kidA,
          body: { featuredBadgeKey: badgeOnlyKey, pinnedBadgeKeys: [] },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await call('PATCH', '/api/me/profile', {
          as: kidA,
          body: { featuredBadgeKey: null, pinnedBadgeKeys: [badgeOnlyKey] },
        })
      ).status,
    ).toBe(200);

    // Parent route rejects non-kid ids with 404.
    expect(
      (
        await call('PATCH', `/api/admin/kids/${parent.id}/profile`, {
          as: parent,
          body: { featuredBadgeKey: null, pinnedBadgeKeys: [] },
        })
      ).status,
    ).toBe(404);
  });
});
