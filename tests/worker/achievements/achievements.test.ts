// Unit and API integration tests for weekly habit streaks, per-chore achievement badges, and
// reusable countdown challenges (ADR 0036). Permanent.
//
// Why this exists: verifies pure Mon–Sun weekly math, starts_on no-back-pay enforcement, multi-tier
// chore badge ladders, reusable countdown challenges, instant claim idempotency, ledger invariant
// I1 (users.balance_cents === SUM(point_ledger.delta_cents)), sibling isolation (ADR 0003), parent
// View-as-kid parity & audit attribution (ADR 0022), and Parent Insights summaries.
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  computeDayStreakSince,
  evaluateChoreBadgeProgress,
  evaluateCountdownChallenge,
  evaluateMonthlyHabit,
  evaluateWeeklyHabit,
  filterSubmissionDaysByTiers,
  monthWeeks,
  prevMonthKey,
  shiftYmd,
  weekMonthKey,
  weekStartMonday,
} from '../../../src/worker/domain/achievements';
import { parseBadgeQualifyingTiers } from '../../../src/worker/domain/choreTiers';
import { localDate } from '../../../src/worker/domain/recurrence';
import { call, resetAuthTables, signedIn, type Caller } from '../../helpers';

let parent: Caller;
let ava: Caller;
let ben: Caller;

/** Checks Invariant I1: users.balance_cents equals SUM(point_ledger.delta_cents). */
async function expectLedgerInvariant(kidId: number): Promise<number> {
  const user = await env.DB.prepare('SELECT balance_cents FROM users WHERE id = ?')
    .bind(kidId)
    .first<{ balance_cents: number }>();
  const sum = await env.DB.prepare(
    'SELECT COALESCE(SUM(delta_cents), 0) AS total FROM point_ledger WHERE kid_id = ?',
  )
    .bind(kidId)
    .first<{ total: number }>();
  expect(user).not.toBeNull();
  expect(user!.balance_cents).toBe(sum!.total);
  return user!.balance_cents;
}

/** Inserts an approved chore submission on a specific YYYY-MM-DD period_key directly for testing. */
async function seedApprovedChoreDay(params: {
  templateId: number;
  kidId: number;
  day: string;
  seq?: number;
  tierLabel?: string | null;
}): Promise<void> {
  const { templateId, kidId, day, seq = 1, tierLabel = null } = params;
  const assign = await env.DB.prepare(
    'SELECT id FROM chore_assignments WHERE template_id = ? AND kid_id = ? AND archived = 0',
  )
    .bind(templateId, kidId)
    .first<{ id: number }>();
  if (!assign) throw new Error('assignment not found');
  const now = Math.floor(Date.now() / 1000);
  await env.DB.prepare(
    `INSERT OR IGNORE INTO chore_occurrences (assignment_id, kid_id, period_key, due_on, status, created_at)
     VALUES (?, ?, ?, ?, 'done', ?)`,
  )
    .bind(assign.id, kidId, day, day, now)
    .run();
  const occ = await env.DB.prepare(
    'SELECT id FROM chore_occurrences WHERE assignment_id = ? AND period_key = ?',
  )
    .bind(assign.id, day)
    .first<{ id: number }>();
  await env.DB.prepare(
    `INSERT INTO chore_submissions
       (occurrence_id, kid_id, seq, client_id, submitted_at, status, reviewed_by, reviewed_at,
        cents_awarded, tier_label)
     VALUES (?, ?, ?, ?, ?, 'approved', ?, ?, 0, ?)`,
  )
    .bind(
      occ!.id,
      kidId,
      seq,
      `test-${templateId}-${kidId}-${day}-${seq}`,
      now,
      parent.id,
      now,
      tierLabel,
    )
    .run();
}

beforeEach(async () => {
  await resetAuthTables();
  parent = await signedIn('parent', 'Pat');
  ava = await signedIn('kid', 'Ava');
  ben = await signedIn('kid', 'Ben');
});

describe('pure weekly habit, badge, and countdown math (ADR 0036)', () => {
  it('computes Monday week starts, weekly streaks, and claimable completed weeks without back-pay', () => {
    expect(weekStartMonday('2026-12-15')).toBe('2026-12-14'); // Tuesday -> Monday
    expect(weekStartMonday('2026-12-20')).toBe('2026-12-14'); // Sunday -> Monday
    expect(weekStartMonday('2026-12-21')).toBe('2026-12-21'); // Monday -> Monday

    const res = evaluateWeeklyHabit({
      approvedDays: [
        // Prior week BEFORE habitStartedOn (must NOT qualify for back-pay):
        '2026-12-01',
        '2026-12-02',
        '2026-12-03',
        '2026-12-04',
        // Completed week starting 2026-12-07 (4/4 met -> claimable):
        '2026-12-07',
        '2026-12-08',
        '2026-12-10',
        '2026-12-12',
        // Current week starting 2026-12-14 (2/4 in progress):
        '2026-12-14',
        '2026-12-15',
      ],
      weeklyTargetDays: 4,
      weeklyBonusCents: 100,
      habitStartedOn: '2026-12-09', // Week of 2026-12-07 qualifies; week of 2026-11-30 does not.
      claimedWeekStarts: new Set(),
      today: '2026-12-15',
    });

    expect(res.thisWeekCompletedDays).toBe(2);
    expect(res.thisWeekDays).toEqual([true, true, false, false, false, false, false]);
    expect(res.currentWeekStreak).toBe(1);
    expect(res.bestWeekStreak).toBe(1);
    expect(res.claimableWeeks).toEqual([
      {
        weekStart: '2026-12-07',
        weekEnd: '2026-12-13',
        completedDays: 4,
        targetDays: 4,
        bonusCents: 100,
      },
    ]);
  });

  it('enforces startsOn strictly on chore badges (no retroactive credit)', () => {
    const days = [
      '2026-12-10',
      '2026-12-11',
      '2026-12-12',
      '2026-12-13',
      '2026-12-14',
      '2026-12-15',
    ];
    expect(computeDayStreakSince(days, '2026-12-13', '2026-12-15')).toEqual({
      currentDayStreak: 3,
      bestDayStreak: 3,
    });

    const dayStreak = evaluateChoreBadgeProgress({
      metric: 'day_streak',
      threshold: 4,
      startsOn: '2026-12-13',
      today: '2026-12-15',
      submissionDays: days,
      weeklyTargetDays: null,
    });
    expect(dayStreak).toEqual({ progress: 3, qualified: false });

    // Multiple approved submissions of the same chore on one day count as 1 day.
    const total = evaluateChoreBadgeProgress({
      metric: 'total_completions',
      threshold: 3,
      startsOn: '2026-12-13',
      today: '2026-12-15',
      submissionDays: [...days, '2026-12-15', '2026-12-15'],
      weeklyTargetDays: null,
    });
    expect(total).toEqual({ progress: 3, qualified: true });
  });

  it('evaluates countdown challenge daysLeft, per-chore-per-day dedup, and status transitions', () => {
    const res = evaluateCountdownChallenge({
      startsOn: '2026-12-15',
      endsOn: '2026-12-25',
      targetCount: 3,
      qualifyingTemplateIds: new Set([10, 11]),
      submissions: [
        { templateId: 10, effectiveDay: '2026-12-14' }, // before start -> ignored
        { templateId: 99, effectiveDay: '2026-12-15' }, // wrong chore -> ignored
        { templateId: 10, effectiveDay: '2026-12-15' },
        { templateId: 10, effectiveDay: '2026-12-15' }, // same chore same day -> still 1!
        { templateId: 11, effectiveDay: '2026-12-15' }, // different chore same day -> counts (+1)
      ],
      claimed: false,
      today: '2026-12-15',
    });
    expect(res).toEqual({ completedCount: 2, daysLeft: 10, status: 'active' });
  });

  it('parses qualifying badge tiers and filters submission days by selected tiers', () => {
    const tiers = [
      { label: 'Small', valueCents: 25 },
      { label: 'Medium', valueCents: 50 },
      { label: 'Large', valueCents: 100 },
    ];
    expect(parseBadgeQualifyingTiers(undefined, tiers)).toBeNull();
    expect(parseBadgeQualifyingTiers(null, tiers)).toBeNull();
    expect(parseBadgeQualifyingTiers([], tiers)).toBeNull();
    // Selecting all tiers normalizes to null ("any size").
    expect(parseBadgeQualifyingTiers(['Large', 'Small', 'Medium'], tiers)).toBeNull();
    // Subset preserves template tier order and canonical casing.
    expect(parseBadgeQualifyingTiers(['large', 'MEDIUM'], tiers)).toEqual(['Medium', 'Large']);
    // Rejects unknown labels, non-arrays, and filtering on untiered chores.
    expect(parseBadgeQualifyingTiers(['Huge'], tiers)).toBeUndefined();
    expect(parseBadgeQualifyingTiers('Medium', tiers)).toBeUndefined();
    expect(parseBadgeQualifyingTiers(['Medium'], null)).toBeUndefined();

    const subs = [
      { effectiveDay: '2026-12-15', tierLabel: 'Small' },
      { effectiveDay: '2026-12-16', tierLabel: 'Medium' },
      { effectiveDay: '2026-12-16', tierLabel: 'Small' },
      { effectiveDay: '2026-12-17', tierLabel: 'Large' },
      { effectiveDay: '2026-12-18', tierLabel: null },
    ];
    expect(filterSubmissionDaysByTiers(subs, null)).toEqual([
      '2026-12-15',
      '2026-12-16',
      '2026-12-16',
      '2026-12-17',
      '2026-12-18',
    ]);
    expect(filterSubmissionDaysByTiers(subs, ['Medium', 'Large'])).toEqual([
      '2026-12-16',
      '2026-12-17',
    ]);
  });
});

describe('weekly habit goals, chore badges, and countdown challenges API (ADR 0036)', () => {
  it('validates weeklyTargetDays 3..7 on chores and pays out end-of-week habit bonuses idempotently', async () => {
    // Rejects invalid weeklyTargetDays (< 3 or > 7).
    const badRes = await call('POST', '/api/admin/chores', {
      as: parent,
      body: {
        title: 'Reading',
        valueCents: 50,
        maxPerPeriod: 1,
        kind: 'recurring',
        cadence: { type: 'daily' },
        kidIds: [ava.id],
        weeklyTargetDays: 2,
        weeklyBonusCents: 100,
      },
    });
    expect(badRes.status).toBe(400);

    // Creates Reading with 4 days/week target and $1.00 weekly bonus.
    const createRes = await call('POST', '/api/admin/chores', {
      as: parent,
      body: {
        title: 'Reading',
        valueCents: 50,
        maxPerPeriod: 1,
        kind: 'recurring',
        cadence: { type: 'daily' },
        kidIds: [ava.id],
        weeklyTargetDays: 4,
        weeklyBonusCents: 100,
      },
    });
    expect(createRes.status).toBe(201);
    const { id: readingId } = (await createRes.json()) as { id: number };

    // Backdate habit_started_on to last week so we can simulate a finished prior week.
    const today = localDate(new Date());
    const lastWeekMon = shiftYmd(weekStartMonday(today), -7);
    await env.DB.prepare('UPDATE chore_templates SET habit_started_on = ? WHERE id = ?')
      .bind(lastWeekMon, readingId)
      .run();

    for (let i = 0; i < 4; i += 1) {
      await seedApprovedChoreDay({
        templateId: readingId,
        kidId: ava.id,
        day: shiftYmd(lastWeekMon, i),
      });
    }

    // Ava sees the completed prior week ready to claim; Ben does not (sibling isolation).
    const avaSummaryRes = await call('GET', '/api/me/achievements', { as: ava });
    expect(avaSummaryRes.status).toBe(200);
    const avaSummary = (await avaSummaryRes.json()) as {
      readyToClaimCount: number;
      readyToClaimCents: number;
      habits: { templateId: number; claimableWeeks: { weekStart: string; bonusCents: number }[] }[];
    };
    expect(avaSummary.readyToClaimCount).toBe(1);
    expect(avaSummary.readyToClaimCents).toBe(100);
    expect(avaSummary.habits[0]?.claimableWeeks[0]?.weekStart).toBe(lastWeekMon);

    const benSummary = (await (await call('GET', '/api/me/achievements', { as: ben })).json()) as {
      habits: unknown[];
      readyToClaimCount: number;
    };
    expect(benSummary.habits).toEqual([]);
    expect(benSummary.readyToClaimCount).toBe(0);

    // Ava claims the weekly habit bonus.
    const claimRes = await call('POST', '/api/me/achievements/claim-habit-week', {
      as: ava,
      body: { templateId: readingId, weekStart: lastWeekMon },
    });
    expect(claimRes.status).toBe(200);
    const claimData = (await claimRes.json()) as {
      ok: boolean;
      alreadyClaimed: boolean;
      bonusCents: number;
      balanceCents: number;
    };
    expect(claimData).toEqual({
      ok: true,
      alreadyClaimed: false,
      bonusCents: 100,
      balanceCents: 100,
    });
    expect(await expectLedgerInvariant(ava.id)).toBe(100);

    // Replaying the same claim is idempotent and never double-pays.
    const replayRes = await call('POST', '/api/me/achievements/claim-habit-week', {
      as: ava,
      body: { templateId: readingId, weekStart: lastWeekMon },
    });
    expect(replayRes.status).toBe(200);
    const replayData = (await replayRes.json()) as {
      alreadyClaimed: boolean;
      balanceCents: number;
    };
    expect(replayData.alreadyClaimed).toBe(true);
    expect(replayData.balanceCents).toBe(100);
    expect(await expectLedgerInvariant(ava.id)).toBe(100);
  });

  it('creates multi-tier chore badges counting only from creation date, supports instant claim, and preserves archived trophies', async () => {
    const createChore = await call('POST', '/api/admin/chores', {
      as: parent,
      body: {
        title: 'Wash Dishes',
        valueCents: 50,
        maxPerPeriod: 2,
        kind: 'recurring',
        cadence: { type: 'daily' },
        kidIds: [ava.id, ben.id],
      },
    });
    const { id: dishesId } = (await createChore.json()) as { id: number };

    const today = localDate(new Date());
    const yesterday = shiftYmd(today, -1);

    // Historical completion BEFORE the badge is created must NOT count.
    await seedApprovedChoreDay({ templateId: dishesId, kidId: ava.id, day: yesterday, seq: 1 });

    // Parent creates a 2-tier badge ladder for Wash Dishes.
    const ladderRes = await call('POST', '/api/admin/chore-badges', {
      as: parent,
      body: {
        templateId: dishesId,
        metric: 'total_completions',
        tiers: [
          { title: 'Bubble Rookie', threshold: 1, bonusCents: 50 },
          { title: 'Dish Defender', threshold: 2, bonusCents: 100 },
        ],
      },
    });
    expect(ladderRes.status).toBe(201);
    const { badges } = (await ladderRes.json()) as {
      badges: { id: number; title: string; startsOn: string }[];
    };
    expect(badges).toHaveLength(2);
    expect(badges[0]!.startsOn).toBe(today);

    // Before doing any dish wash today, progress is 0 (yesterday's completion was ignored!).
    const before = (await (await call('GET', '/api/me/achievements', { as: ava })).json()) as {
      badges: { id: number; progress: number; status: string }[];
    };
    expect(before.badges.find((b) => b.id === badges[0]!.id)).toMatchObject({
      progress: 0,
      status: 'in_progress',
    });

    // Claiming before qualifying returns 409 not_eligible.
    const earlyClaim = await call('POST', `/api/me/achievements/claim-badge/${badges[0]!.id}`, {
      as: ava,
    });
    expect(earlyClaim.status).toBe(409);

    // Complete dishes today -> Tier 1 becomes claimable.
    await seedApprovedChoreDay({ templateId: dishesId, kidId: ava.id, day: today, seq: 1 });

    // Claim via parent View-as-kid twin route and verify actor_id is parent.id (ADR 0022).
    const previewClaim = await call(
      'POST',
      `/api/admin/kids/${ava.id}/achievements/claim-badge/${badges[0]!.id}`,
      { as: parent },
    );
    expect(previewClaim.status).toBe(200);
    expect(await expectLedgerInvariant(ava.id)).toBe(50);

    const claimRow = await env.DB.prepare(
      'SELECT actor_id FROM chore_badge_claims WHERE kid_id = ? AND badge_id = ?',
    )
      .bind(ava.id, badges[0]!.id)
      .first<{ actor_id: number }>();
    expect(claimRow?.actor_id).toBe(parent.id);

    // Archiving the badge keeps the claimed trophy visible for Ava, but hides it from Ben.
    const archRes = await call('POST', `/api/admin/chore-badges/${badges[0]!.id}/archive`, {
      as: parent,
    });
    expect(archRes.status).toBe(200);

    const avaAfter = (await (await call('GET', '/api/me/achievements', { as: ava })).json()) as {
      badges: { id: number; status: string }[];
    };
    expect(avaAfter.badges.find((b) => b.id === badges[0]!.id)?.status).toBe('claimed');

    const benAfter = (await (await call('GET', '/api/me/achievements', { as: ben })).json()) as {
      badges: { id: number }[];
    };
    expect(benAfter.badges.find((b) => b.id === badges[0]!.id)).toBeUndefined();
  });

  it('runs a Countdown Challenge, tracks qualifying chores, pays on claim, and reports in Parent Insights', async () => {
    const createChore = await call('POST', '/api/admin/chores', {
      as: parent,
      body: {
        title: 'Practice Piano',
        valueCents: 50,
        maxPerPeriod: 2,
        kind: 'recurring',
        cadence: { type: 'daily' },
        kidIds: [ava.id, ben.id],
      },
    });
    const { id: pianoId } = (await createChore.json()) as { id: number };

    const today = localDate(new Date());
    const yesterday = shiftYmd(today, -1);
    const endDay = shiftYmd(today, 10);

    const chRes = await call('POST', '/api/admin/challenges', {
      as: parent,
      body: {
        title: 'Christmas Practice Challenge',
        description: 'Practice piano before Christmas!',
        startsOn: yesterday,
        endsOn: endDay,
        targetCount: 2,
        bonusCents: 300,
        choreIds: [pianoId],
      },
    });
    expect(chRes.status).toBe(201);
    const { challenge } = (await chRes.json()) as { challenge: { id: number } };

    // Doing Piano twice on the same day counts only once (not yet claimable).
    await seedApprovedChoreDay({ templateId: pianoId, kidId: ava.id, day: today, seq: 1 });
    await seedApprovedChoreDay({ templateId: pianoId, kidId: ava.id, day: today, seq: 2 });
    const earlyClaim = await call('POST', `/api/me/achievements/claim-challenge/${challenge.id}`, {
      as: ava,
    });
    expect(earlyClaim.status).toBe(409);

    // Completing Piano on a second day reaches 2/2 and unlocks the challenge.
    await seedApprovedChoreDay({ templateId: pianoId, kidId: ava.id, day: yesterday, seq: 1 });

    const claimRes = await call('POST', `/api/me/achievements/claim-challenge/${challenge.id}`, {
      as: ava,
    });
    expect(claimRes.status).toBe(200);
    expect(await expectLedgerInvariant(ava.id)).toBe(300);

    // Parent Insights -> Habits & badges reflects Ava's completed challenge and payout.
    const insightsRes = await call('GET', '/api/admin/insights/achievements', { as: parent });
    expect(insightsRes.status).toBe(200);
    const insights = (await insightsRes.json()) as {
      totals: {
        activeChallengesCount: number;
        totalEarnedBadges: number;
        totalPaidBonusCents: number;
      };
      kids: { kidId: number; earnedChallengesCount: number; totalPaidBonusCents: number }[];
    };
    expect(insights.totals.activeChallengesCount).toBe(1);
    expect(insights.totals.totalEarnedBadges).toBe(1);
    expect(insights.totals.totalPaidBonusCents).toBe(300);
    expect(insights.kids.find((k) => k.kidId === ava.id)).toMatchObject({
      earnedChallengesCount: 1,
      totalPaidBonusCents: 300,
    });
  });

  it('queues future seasonal badges hidden from kids until startsOn and enforces endsOn cutoff', async () => {
    const createChore = await call('POST', '/api/admin/chores', {
      as: parent,
      body: {
        title: 'Reading',
        valueCents: 100,
        maxPerPeriod: 1,
        kind: 'recurring',
        cadence: { type: 'daily' },
        kidIds: [ava.id],
      },
    });
    const { id: readingId } = (await createChore.json()) as { id: number };

    const today = localDate(new Date());
    const futureStart = shiftYmd(today, 30);
    const futureEnd = shiftYmd(today, 120);

    // Queue a future "2027 Spring" badge ladder.
    const springRes = await call('POST', '/api/admin/chore-badges', {
      as: parent,
      body: {
        templateId: readingId,
        seasonLabel: '2027 Spring',
        startsOn: futureStart,
        endsOn: futureEnd,
        metric: 'total_completions',
        tiers: [{ title: 'Spring Sprout', threshold: 5, bonusCents: 50 }],
      },
    });
    expect(springRes.status).toBe(201);
    const { badges: springBadges } = (await springRes.json()) as {
      badges: { id: number; seasonLabel: string; startsOn: string; endsOn: string | null }[];
    };
    expect(springBadges[0]).toMatchObject({
      seasonLabel: '2027 Spring',
      startsOn: futureStart,
      endsOn: futureEnd,
    });

    // Parent sees the queued badge; kid does NOT see it yet.
    const parentList = (await (
      await call('GET', '/api/admin/chore-badges', { as: parent })
    ).json()) as { badges: { id: number }[] };
    expect(parentList.badges.some((b) => b.id === springBadges[0]!.id)).toBe(true);

    const kidBefore = (await (await call('GET', '/api/me/achievements', { as: ava })).json()) as {
      badges: { id: number }[];
    };
    expect(kidBefore.badges.some((b) => b.id === springBadges[0]!.id)).toBe(false);

    // Pure endsOn cutoff: completions after endsOn do not count toward an expired season badge.
    const bounded = evaluateChoreBadgeProgress({
      metric: 'total_completions',
      threshold: 2,
      startsOn: '2026-12-15',
      endsOn: '2027-03-19',
      today: '2027-03-25',
      submissionDays: ['2027-03-18', '2027-03-20', '2027-03-21'],
      weeklyTargetDays: null,
    });
    expect(bounded).toEqual({ progress: 1, qualified: false });
  });

  it('supports per-kid weekly habit enrollment, per-kid bonus amounts, and no back-pay on late enrollment', async () => {
    const baseChore = {
      title: 'Reading',
      valueCents: 50,
      maxPerPeriod: 1,
      kind: 'recurring',
      cadence: { type: 'daily' },
      kidIds: [ava.id, ben.id],
    };

    // Validation: rejects empty habitKidIds, unassigned kids, bonuses for opted-out kids, or habit
    // per-kid fields when weeklyTargetDays is null.
    const invalidPayloads = [
      { ...baseChore, weeklyTargetDays: 4, weeklyBonusCents: 100, habitKidIds: [] },
      { ...baseChore, kidIds: [ava.id], weeklyTargetDays: 4, habitKidIds: [ben.id] },
      { ...baseChore, weeklyTargetDays: null, habitKidIds: [ava.id] },
      { ...baseChore, weeklyTargetDays: null, kidWeeklyBonuses: { [ava.id]: 200 } },
      {
        ...baseChore,
        weeklyTargetDays: 4,
        weeklyBonusCents: 200,
        habitKidIds: [ava.id],
        kidWeeklyBonuses: { [ben.id]: 100 },
      },
      {
        ...baseChore,
        weeklyTargetDays: 4,
        weeklyBonusCents: 200,
        kidWeeklyBonuses: { [ava.id]: -50 },
      },
      {
        ...baseChore,
        weeklyTargetDays: 4,
        weeklyBonusCents: 200,
        kidWeeklyBonuses: { [ava.id]: 100001 },
      },
    ];
    for (const payload of invalidPayloads) {
      const res = await call('POST', '/api/admin/chores', { as: parent, body: payload });
      expect(res.status).toBe(400);
    }

    // 1. Create Reading for both kids, but apply the weekly habit ONLY to Ava ($2.00 bonus).
    const createRes = await call('POST', '/api/admin/chores', {
      as: parent,
      body: {
        ...baseChore,
        weeklyTargetDays: 4,
        weeklyBonusCents: 200,
        habitKidIds: [ava.id],
      },
    });
    expect(createRes.status).toBe(201);
    const { id: readingId } = (await createRes.json()) as { id: number };

    const detail1 = (await (
      await call('GET', `/api/admin/chores/${readingId}`, { as: parent })
    ).json()) as {
      chore: {
        kids: { id: number; habitEnabled: boolean; weeklyBonusCents: number }[];
      };
    };
    expect(detail1.chore.kids.find((k) => k.id === ava.id)).toMatchObject({
      habitEnabled: true,
      weeklyBonusCents: 200,
    });
    expect(detail1.chore.kids.find((k) => k.id === ben.id)).toMatchObject({
      habitEnabled: false,
      weeklyBonusCents: 0,
    });

    // Backdate template habit_started_on to last week and seed 4 approved days for BOTH kids.
    const today = localDate(new Date());
    const lastWeekMon = shiftYmd(weekStartMonday(today), -7);
    await env.DB.prepare('UPDATE chore_templates SET habit_started_on = ? WHERE id = ?')
      .bind(lastWeekMon, readingId)
      .run();
    for (let i = 0; i < 4; i += 1) {
      await seedApprovedChoreDay({
        templateId: readingId,
        kidId: ava.id,
        day: shiftYmd(lastWeekMon, i),
      });
      await seedApprovedChoreDay({
        templateId: readingId,
        kidId: ben.id,
        day: shiftYmd(lastWeekMon, i),
      });
    }

    // Ava sees the $2.00 weekly habit and can claim it; Ben does NOT see it and cannot claim it.
    const avaSummary = (await (await call('GET', '/api/me/achievements', { as: ava })).json()) as {
      readyToClaimCount: number;
      readyToClaimCents: number;
      habits: {
        templateId: number;
        weeklyBonusCents: number;
        claimableWeeks: { weekStart: string; bonusCents: number }[];
      }[];
    };
    expect(avaSummary.readyToClaimCount).toBe(1);
    expect(avaSummary.readyToClaimCents).toBe(200);
    expect(avaSummary.habits[0]?.weeklyBonusCents).toBe(200);
    expect(avaSummary.habits[0]?.claimableWeeks[0]?.bonusCents).toBe(200);

    const benSummaryBefore = (await (
      await call('GET', '/api/me/achievements', { as: ben })
    ).json()) as { habits: unknown[]; readyToClaimCount: number };
    expect(benSummaryBefore.habits).toEqual([]);
    expect(benSummaryBefore.readyToClaimCount).toBe(0);

    const benBlockedClaim = await call('POST', '/api/me/achievements/claim-habit-week', {
      as: ben,
      body: { templateId: readingId, weekStart: lastWeekMon },
    });
    expect(benBlockedClaim.status).toBe(404);

    // Parent insights shows the habit for Ava only.
    const insightsBefore = (await (
      await call('GET', '/api/admin/insights/achievements', { as: parent })
    ).json()) as {
      kids: { kidId: number; habits: { templateId: number; weeklyBonusCents: number }[] }[];
    };
    expect(insightsBefore.kids.find((k) => k.kidId === ava.id)?.habits).toHaveLength(1);
    expect(insightsBefore.kids.find((k) => k.kidId === ben.id)?.habits).toHaveLength(0);

    // Ava claims her $2.00 bonus.
    const avaClaimRes = await call('POST', '/api/me/achievements/claim-habit-week', {
      as: ava,
      body: { templateId: readingId, weekStart: lastWeekMon },
    });
    expect(avaClaimRes.status).toBe(200);
    expect(await avaClaimRes.json()).toMatchObject({
      ok: true,
      alreadyClaimed: false,
      bonusCents: 200,
      balanceCents: 200,
    });
    expect(await expectLedgerInvariant(ava.id)).toBe(200);

    // 2. Edit Reading to enroll BOTH kids with per-kid bonuses: $2.00 for Ava, $1.00 for Ben.
    const updateRes = await call('PUT', `/api/admin/chores/${readingId}`, {
      as: parent,
      body: {
        ...baseChore,
        weeklyTargetDays: 4,
        weeklyBonusCents: 200,
        habitKidIds: [ava.id, ben.id],
        kidWeeklyBonuses: { [ava.id]: 200, [ben.id]: 100 },
      },
    });
    expect(updateRes.status).toBe(200);

    const detail2 = (await (
      await call('GET', `/api/admin/chores/${readingId}`, { as: parent })
    ).json()) as {
      chore: {
        kids: { id: number; habitEnabled: boolean; weeklyBonusCents: number }[];
      };
    };
    expect(detail2.chore.kids.find((k) => k.id === ava.id)).toMatchObject({
      habitEnabled: true,
      weeklyBonusCents: 200,
    });
    expect(detail2.chore.kids.find((k) => k.id === ben.id)).toMatchObject({
      habitEnabled: true,
      weeklyBonusCents: 100,
    });

    // Ben was freshly enrolled today: he sees the habit ($1.00/wk) with NO retroactive payout for
    // last week's completions.
    const benAfterEnroll = (await (
      await call('GET', '/api/me/achievements', { as: ben })
    ).json()) as {
      readyToClaimCount: number;
      habits: {
        templateId: number;
        weeklyBonusCents: number;
        habitStartedOn: string;
        claimableWeeks: unknown[];
      }[];
    };
    expect(benAfterEnroll.habits).toHaveLength(1);
    expect(benAfterEnroll.habits[0]?.weeklyBonusCents).toBe(100);
    expect(benAfterEnroll.habits[0]?.habitStartedOn).toBe(today);
    expect(benAfterEnroll.habits[0]?.claimableWeeks).toEqual([]);
    expect(benAfterEnroll.readyToClaimCount).toBe(0);

    // Once Ben completes a week on/after his habit_started_on (simulated by backdating his
    // assignment's habit_started_on), he claims his $1.00 bonus (not Ava's $2.00).
    await env.DB.prepare(
      'UPDATE chore_assignments SET habit_started_on = ? WHERE template_id = ? AND kid_id = ?',
    )
      .bind(lastWeekMon, readingId, ben.id)
      .run();

    const benClaimRes = await call('POST', '/api/me/achievements/claim-habit-week', {
      as: ben,
      body: { templateId: readingId, weekStart: lastWeekMon },
    });
    expect(benClaimRes.status).toBe(200);
    expect(await benClaimRes.json()).toMatchObject({
      ok: true,
      alreadyClaimed: false,
      bonusCents: 100,
      balanceCents: 100,
    });
    expect(await expectLedgerInvariant(ben.id)).toBe(100);
  });

  it('evaluates monthly streaks across 4-week and 5-week months and pays out idempotently per kid', async () => {
    // Pure math: Dec 2026 has 5 ISO weeks; Jan 2027 has 4 ISO weeks.
    const decWeeks = monthWeeks('2026-12');
    const janWeeks = monthWeeks('2027-01');
    expect(decWeeks).toHaveLength(5);
    expect(janWeeks).toHaveLength(4);

    // "Every week" (0) requires all 5 weeks in Dec 2026 and 4 weeks in Jan 2027.
    const pureRes = evaluateMonthlyHabit({
      approvedDays: [
        ...decWeeks, // All 5 weeks of Dec 2026 met!
        janWeeks[0]!,
        janWeeks[1]!, // 2 of 4 weeks in Jan 2027 so far.
      ],
      monthlyTargetWeeks: 0,
      monthlyBonusCents: 500,
      habitStartedOn: '2026-12-03',
      claimedMonthKeys: new Set(),
      today: '2027-01-15',
    });
    expect(pureRes.thisMonthKey).toBe('2027-01');
    expect(pureRes.thisMonthTotalWeeks).toBe(4);
    expect(pureRes.thisMonthTargetWeeks).toBe(4);
    expect(pureRes.thisMonthCompletedWeeks).toBe(2);
    expect(pureRes.currentMonthStreak).toBe(1);
    expect(pureRes.claimableMonths).toEqual([
      {
        monthKey: '2026-12',
        completedWeeks: 5,
        targetWeeks: 5,
        totalWeeks: 5,
        bonusCents: 500,
      },
    ]);

    // Rejects setting both weeklyTargetDays and monthlyTargetWeeks, or invalid monthlyTargetWeeks/theme.
    const badMonthly = [
      { weeklyTargetDays: 4, monthlyTargetWeeks: 0 },
      { monthlyTargetWeeks: 2 },
      { monthlyTargetWeeks: 5 },
      { monthlyTargetWeeks: 0, streakTheme: 'invalid-theme' },
    ];
    for (const extra of badMonthly) {
      const res = await call('POST', '/api/admin/chores', {
        as: parent,
        body: {
          title: 'Clean toilet',
          valueCents: 100,
          maxPerPeriod: 1,
          kind: 'recurring',
          cadence: { type: 'weekly' },
          kidIds: [ava.id],
          ...extra,
        },
      });
      expect(res.status).toBe(400);
    }

    // Create a weekly "Clean toilet" chore with Every-week monthly streak, toilet theme, and
    // per-kid bonuses ($5 for Ava, $3 for Ben).
    const createRes = await call('POST', '/api/admin/chores', {
      as: parent,
      body: {
        title: 'Clean toilet',
        valueCents: 100,
        maxPerPeriod: 1,
        kind: 'recurring',
        cadence: { type: 'weekly' },
        kidIds: [ava.id, ben.id],
        weeklyTargetDays: null,
        monthlyTargetWeeks: 0,
        weeklyBonusCents: 500,
        streakTheme: 'toilet',
        habitKidIds: [ava.id, ben.id],
        kidWeeklyBonuses: { [ava.id]: 500, [ben.id]: 300 },
      },
    });
    expect(createRes.status).toBe(201);
    const { id: toiletId } = (await createRes.json()) as { id: number };

    // Simulate last calendar month completed for both kids by backdating habit_started_on.
    const today = localDate(new Date());
    const thisMonthKey = weekMonthKey(weekStartMonday(today));
    const prevMonth = prevMonthKey(thisMonthKey);
    const prevMonthMondays = monthWeeks(prevMonth);

    await env.DB.prepare('UPDATE chore_templates SET habit_started_on = ? WHERE id = ?')
      .bind(prevMonthMondays[0]!, toiletId)
      .run();

    for (const mon of prevMonthMondays) {
      await seedApprovedChoreDay({ templateId: toiletId, kidId: ava.id, day: mon });
      await seedApprovedChoreDay({ templateId: toiletId, kidId: ben.id, day: mon });
    }

    // Ava sees $5.00 ready to claim; Ben sees $3.00 ready to claim.
    const avaSummary = (await (await call('GET', '/api/me/achievements', { as: ava })).json()) as {
      readyToClaimCount: number;
      readyToClaimCents: number;
      monthlyHabits: {
        templateId: number;
        streakTheme: string | null;
        monthlyBonusCents: number;
        claimableMonths: { monthKey: string; bonusCents: number }[];
      }[];
    };
    expect(avaSummary.readyToClaimCount).toBe(1);
    expect(avaSummary.readyToClaimCents).toBe(500);
    expect(avaSummary.monthlyHabits[0]).toMatchObject({
      templateId: toiletId,
      streakTheme: 'toilet',
      monthlyBonusCents: 500,
    });

    const claimAva = await call('POST', '/api/me/achievements/claim-habit-month', {
      as: ava,
      body: { templateId: toiletId, monthKey: prevMonth },
    });
    expect(claimAva.status).toBe(200);
    expect(await claimAva.json()).toMatchObject({
      ok: true,
      alreadyClaimed: false,
      bonusCents: 500,
      balanceCents: 500,
    });
    expect(await expectLedgerInvariant(ava.id)).toBe(500);

    // Idempotent replay does not double-pay.
    const replayAva = await call('POST', '/api/me/achievements/claim-habit-month', {
      as: ava,
      body: { templateId: toiletId, monthKey: prevMonth },
    });
    expect(replayAva.status).toBe(200);
    expect(await replayAva.json()).toMatchObject({ alreadyClaimed: true, balanceCents: 500 });
    expect(await expectLedgerInvariant(ava.id)).toBe(500);

    // Parent View-as-kid claims Ben's $3.00 monthly bonus.
    const claimBen = await call(
      'POST',
      `/api/admin/kids/${ben.id}/achievements/claim-habit-month`,
      {
        as: parent,
        body: { templateId: toiletId, monthKey: prevMonth },
      },
    );
    expect(claimBen.status).toBe(200);
    expect(await claimBen.json()).toMatchObject({
      ok: true,
      alreadyClaimed: false,
      bonusCents: 300,
      balanceCents: 300,
    });
    expect(await expectLedgerInvariant(ben.id)).toBe(300);
  });

  it('filters chore badge progress by qualifyingTiers and validates tier subsets on create and edit', async () => {
    const tieredRes = await call('POST', '/api/admin/chores', {
      as: parent,
      body: {
        title: 'Wash dishes',
        valueCents: 25,
        maxPerPeriod: 3,
        kind: 'recurring',
        cadence: { type: 'daily' },
        kidIds: [ava.id, ben.id],
        tiers: [
          { label: 'Small', valueCents: 25 },
          { label: 'Medium', valueCents: 50 },
          { label: 'Large', valueCents: 100 },
        ],
      },
    });
    expect(tieredRes.status).toBe(201);
    const { id: dishesId } = (await tieredRes.json()) as { id: number };

    const flatRes = await call('POST', '/api/admin/chores', {
      as: parent,
      body: {
        title: 'Make bed',
        valueCents: 25,
        maxPerPeriod: 1,
        kind: 'recurring',
        cadence: { type: 'daily' },
        kidIds: [ava.id],
      },
    });
    expect(flatRes.status).toBe(201);
    const { id: bedId } = (await flatRes.json()) as { id: number };

    // Rejects unknown tier labels and tier filters on non-tiered chores.
    expect(
      (
        await call('POST', '/api/admin/chore-badges', {
          as: parent,
          body: {
            templateId: dishesId,
            metric: 'total_completions',
            qualifyingTiers: ['Huge'],
            tiers: [{ title: 'Bad Tier', threshold: 1, bonusCents: 100 }],
          },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await call('POST', '/api/admin/chore-badges', {
          as: parent,
          body: {
            templateId: bedId,
            metric: 'total_completions',
            qualifyingTiers: ['Medium'],
            tiers: [{ title: 'Bad Flat', threshold: 1, bonusCents: 100 }],
          },
        })
      ).status,
    ).toBe(400);

    // Create a Dish badge that excludes Small loads (only Medium and Large count).
    const createBadgeRes = await call('POST', '/api/admin/chore-badges', {
      as: parent,
      body: {
        templateId: dishesId,
        metric: 'total_completions',
        qualifyingTiers: ['Large', 'Medium'],
        tiers: [{ title: 'Bubble Rookie', threshold: 1, bonusCents: 200 }],
      },
    });
    expect(createBadgeRes.status).toBe(201);
    const { badge } = (await createBadgeRes.json()) as {
      badge: { id: number; qualifyingTiers: string[] | null; choreTiers: unknown[] | null };
    };
    expect(badge.qualifyingTiers).toEqual(['Medium', 'Large']);
    expect(badge.choreTiers).toHaveLength(3);

    const today = localDate(new Date());

    // Small load does NOT advance badge progress and cannot be claimed.
    await seedApprovedChoreDay({
      templateId: dishesId,
      kidId: ava.id,
      day: today,
      seq: 1,
      tierLabel: 'Small',
    });
    const afterSmall = (await (await call('GET', '/api/me/achievements', { as: ava })).json()) as {
      badges: {
        id: number;
        progress: number;
        status: string;
        qualifyingTiers: string[] | null;
      }[];
    };
    expect(afterSmall.badges.find((b) => b.id === badge.id)).toMatchObject({
      progress: 0,
      status: 'in_progress',
      qualifyingTiers: ['Medium', 'Large'],
    });
    expect(
      (await call('POST', `/api/me/achievements/claim-badge/${badge.id}`, { as: ava })).status,
    ).toBe(409);

    // Medium load on the same day DOES count -> badge becomes claimable for Ava (Ben still 0).
    await seedApprovedChoreDay({
      templateId: dishesId,
      kidId: ava.id,
      day: today,
      seq: 2,
      tierLabel: 'Medium',
    });
    const afterMedium = (await (await call('GET', '/api/me/achievements', { as: ava })).json()) as {
      badges: { id: number; progress: number; status: string }[];
    };
    expect(afterMedium.badges.find((b) => b.id === badge.id)).toMatchObject({
      progress: 1,
      status: 'claimable',
    });
    const benView = (await (await call('GET', '/api/me/achievements', { as: ben })).json()) as {
      badges: { id: number; progress: number; status: string }[];
    };
    expect(benView.badges.find((b) => b.id === badge.id)).toMatchObject({
      progress: 0,
      status: 'in_progress',
    });

    // Editing qualifyingTiers to reject invalid labels returns 400; selecting all 3 normalizes to null.
    expect(
      (
        await call('PUT', `/api/admin/chore-badges/${badge.id}`, {
          as: parent,
          body: { qualifyingTiers: ['Extra Large'] },
        })
      ).status,
    ).toBe(400);

    const clearFilterRes = await call('PUT', `/api/admin/chore-badges/${badge.id}`, {
      as: parent,
      body: { qualifyingTiers: ['Small', 'Medium', 'Large'] },
    });
    expect(clearFilterRes.status).toBe(200);
    const updated = (await clearFilterRes.json()) as {
      badge: { qualifyingTiers: string[] | null };
    };
    expect(updated.badge.qualifyingTiers).toBeNull();
  });

  it('handles countdown challenge update, archive, and view-as-kid twin routes with full validation', async () => {
    const createChore = await call('POST', '/api/admin/chores', {
      as: parent,
      body: {
        title: 'Math Homework',
        valueCents: 50,
        maxPerPeriod: 1,
        kind: 'recurring',
        cadence: { type: 'daily' },
        kidIds: [ava.id],
      },
    });
    const { id: mathId } = (await createChore.json()) as { id: number };

    const today = localDate(new Date());
    const yesterday = shiftYmd(today, -1);
    const endDay = shiftYmd(today, 10);

    // Create challenge
    const chRes = await call('POST', '/api/admin/challenges', {
      as: parent,
      body: {
        title: 'Math Sprint',
        description: 'Finish math every day',
        startsOn: yesterday,
        endsOn: endDay,
        targetCount: 2,
        bonusCents: 150,
        choreIds: [mathId],
      },
    });
    expect(chRes.status).toBe(201);
    const { challenge } = (await chRes.json()) as { challenge: { id: number } };

    // Update challenge properties
    const updateRes = await call('PUT', `/api/admin/challenges/${challenge.id}`, {
      as: parent,
      body: {
        title: 'Math Marathon',
        description: 'Updated math description',
        startsOn: yesterday,
        endsOn: endDay,
        targetCount: 3,
        bonusCents: 200,
        choreIds: [mathId],
      },
    });
    expect(updateRes.status).toBe(200);
    const updatedCh = (await updateRes.json()) as {
      challenge: { title: string; targetCount: number; bonusCents: number };
    };
    expect(updatedCh.challenge.title).toBe('Math Marathon');
    expect(updatedCh.challenge.targetCount).toBe(3);
    expect(updatedCh.challenge.bonusCents).toBe(200);

    // Update validation errors
    expect(
      (await call('PUT', `/api/admin/challenges/999999`, { as: parent, body: { title: 'X' } }))
        .status,
    ).toBe(404);
    expect(
      (await call('PUT', `/api/admin/challenges/invalid`, { as: parent, body: { title: 'X' } }))
        .status,
    ).toBe(400);
    expect(
      (
        await call('PUT', `/api/admin/challenges/${challenge.id}`, {
          as: parent,
          body: { title: '' },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await call('PUT', `/api/admin/challenges/${challenge.id}`, {
          as: parent,
          body: { choreIds: [999999] },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await call('POST', '/api/admin/challenges', {
          as: parent,
          body: {
            title: 'Bad',
            choreIds: [999999],
            startsOn: today,
            endsOn: endDay,
            targetCount: 1,
          },
        })
      ).status,
    ).toBe(400);

    // List challenges with includeArchived query parameter
    const listBefore = (await (
      await call('GET', '/api/admin/challenges?includeArchived=1', { as: parent })
    ).json()) as {
      challenges: { id: number; archived: boolean }[];
    };
    expect(listBefore.challenges.some((c) => c.id === challenge.id && !c.archived)).toBe(true);

    // Parent View-as-kid GET summary
    const kidSumm = await call('GET', `/api/admin/kids/${ava.id}/achievements`, { as: parent });
    expect(kidSumm.status).toBe(200);

    // Parent View-as-kid 404 for unknown kid
    expect((await call('GET', `/api/admin/kids/999999/achievements`, { as: parent })).status).toBe(
      404,
    );
    expect(
      (
        await call('POST', `/api/admin/kids/999999/achievements/claim-habit-week`, {
          as: parent,
          body: { templateId: mathId, weekStart: today },
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await call('POST', `/api/admin/kids/999999/achievements/claim-habit-month`, {
          as: parent,
          body: { templateId: mathId, monthKey: '2026-12' },
        })
      ).status,
    ).toBe(404);
    expect(
      (await call('POST', `/api/admin/kids/999999/achievements/claim-badge/1`, { as: parent }))
        .status,
    ).toBe(404);
    expect(
      (
        await call('POST', `/api/admin/kids/999999/achievements/claim-challenge/${challenge.id}`, {
          as: parent,
        })
      ).status,
    ).toBe(404);

    // Seed submissions and claim challenge via parent View-as-kid twin route
    await seedApprovedChoreDay({ templateId: mathId, kidId: ava.id, day: yesterday });
    await seedApprovedChoreDay({ templateId: mathId, kidId: ava.id, day: today });
    await seedApprovedChoreDay({ templateId: mathId, kidId: ava.id, day: shiftYmd(today, 1) });

    const parentClaim = await call(
      'POST',
      `/api/admin/kids/${ava.id}/achievements/claim-challenge/${challenge.id}`,
      { as: parent },
    );
    expect(parentClaim.status).toBe(200);
    expect(await parentClaim.json()).toMatchObject({ ok: true, bonusCents: 200 });

    // Archive challenge
    const archRes = await call('POST', `/api/admin/challenges/${challenge.id}/archive`, {
      as: parent,
    });
    expect(archRes.status).toBe(200);
    expect(
      (await call('POST', `/api/admin/challenges/999999/archive`, { as: parent })).status,
    ).toBe(404);
    expect(
      (await call('POST', `/api/admin/chore-badges/999999/archive`, { as: parent })).status,
    ).toBe(404);
    expect(
      (await call('PUT', `/api/admin/chore-badges/999999`, { as: parent, body: { title: 'X' } }))
        .status,
    ).toBe(404);
  });

  it('counts approved completions from a backdated startsOn when creating a mid-season badge ladder', async () => {
    const today = localDate(new Date());
    const startDate = shiftYmd(today, -3);

    const createChore = await call('POST', '/api/admin/chores', {
      as: parent,
      body: {
        title: 'Typing',
        valueCents: 100,
        maxPerPeriod: 1,
        kind: 'recurring',
        cadence: { type: 'daily' },
        kidIds: [ava.id],
      },
    });
    expect(createChore.status).toBe(201);
    const { id: typingId } = (await createChore.json()) as { id: number };

    // Two completions before startDate should NOT count; two on/after startDate SHOULD count.
    await seedApprovedChoreDay({ templateId: typingId, kidId: ava.id, day: shiftYmd(today, -5) });
    await seedApprovedChoreDay({ templateId: typingId, kidId: ava.id, day: shiftYmd(today, -4) });
    await seedApprovedChoreDay({ templateId: typingId, kidId: ava.id, day: startDate });
    await seedApprovedChoreDay({ templateId: typingId, kidId: ava.id, day: shiftYmd(today, -1) });

    const createRes = await call('POST', '/api/admin/chore-badges', {
      as: parent,
      body: {
        templateId: typingId,
        seasonLabel: '2027 Winter',
        startsOn: startDate,
        endsOn: shiftYmd(today, 60),
        metric: 'total_completions',
        tiers: [
          {
            title: 'Frosty Key Rookie',
            threshold: 2,
            bonusCents: 100,
            icon: 'badge-2027-winter-typing-1',
          },
          {
            title: 'Blizzard Typist',
            threshold: 5,
            bonusCents: 200,
            icon: 'badge-2027-winter-typing-2',
          },
        ],
      },
    });
    expect(createRes.status).toBe(201);

    const summary = (await (await call('GET', '/api/me/achievements', { as: ava })).json()) as {
      badges: { title: string; progress: number; status: string }[];
    };
    expect(summary.badges).toMatchObject([
      { title: 'Frosty Key Rookie', progress: 2, status: 'claimable' },
      { title: 'Blizzard Typist', progress: 2, status: 'in_progress' },
    ]);
  });
});
