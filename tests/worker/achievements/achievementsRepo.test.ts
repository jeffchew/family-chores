// Display-state and claim tests for src/worker/repositories/achievements.ts (ADR 0036). Permanent.
// Run by `npm test`.
//
// Why: this module decides which badges and challenges a kid sees and how much bonus money a claim
// pays. tests/achievements.test.ts covers the happy path through the API with the real clock; this
// file pins the clock and drives the repository directly, so it can reach the states that are hard
// to arrange through the API: a trophy that outlives its archived badge, a season that has ended,
// a queued season that has not started, a kid who opted out of a habit, and every replay and
// refusal on the four claim functions. Money is asserted against the ledger (invariant I1) so a
// replayed claim can never pay twice.
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { monthWeeks } from '../../../src/worker/domain/achievements';
import {
  archiveChoreBadge,
  archiveCountdownChallenge,
  claimChoreBadge,
  claimCountdownChallenge,
  claimHabitMonthBonus,
  claimHabitWeekBonus,
  createChoreBadges,
  createCountdownChallenge,
  getKidAchievementsSummary,
  type CreateChoreBadgeInput,
  type CountdownChallengeInput,
} from '../../../src/worker/repositories/achievements';
import { nyDayStartEpoch } from '../../../src/worker/repositories/chatQueries';
import { call, resetAuthTables, signedIn, type Caller } from '../../helpers';

let parent: Caller;
let ava: Caller;
let ben: Caller;
let dishesId: number;
let pianoId: number;
let readingId: number;

// Wednesday 18 March 2026, local noon. The week of 9 March is the last complete one.
const NOW = nyDayStartEpoch('2026-03-18')! + 12 * 3600;

async function createChore(body: Record<string, unknown>): Promise<number> {
  const res = await call('POST', '/api/admin/chores', {
    as: parent,
    body: {
      valueCents: 50,
      maxPerPeriod: 1,
      kind: 'recurring',
      cadence: { type: 'daily' },
      ...body,
    },
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: number }).id;
}

/** Records one approved completion of a chore by a kid on a calendar day. */
async function seedDay(templateId: number, kidId: number, day: string): Promise<void> {
  const assign = await env.DB.prepare(
    'SELECT id FROM chore_assignments WHERE template_id = ? AND kid_id = ? AND archived = 0',
  )
    .bind(templateId, kidId)
    .first<{ id: number }>();
  const at = nyDayStartEpoch(day)! + 12 * 3600;
  await env.DB.prepare(
    `INSERT OR IGNORE INTO chore_occurrences (assignment_id, kid_id, period_key, due_on, status, created_at)
     VALUES (?, ?, ?, ?, 'done', ?)`,
  )
    .bind(assign!.id, kidId, day, day, at)
    .run();
  const occ = await env.DB.prepare(
    'SELECT id FROM chore_occurrences WHERE assignment_id = ? AND period_key = ?',
  )
    .bind(assign!.id, day)
    .first<{ id: number }>();
  await env.DB.prepare(
    `INSERT INTO chore_submissions
       (occurrence_id, kid_id, seq, client_id, submitted_at, status, reviewed_by, reviewed_at, cents_awarded)
     VALUES (?, ?, 1, ?, ?, 'approved', ?, ?, 0)`,
  )
    .bind(occ!.id, kidId, `seed-${templateId}-${kidId}-${day}`, at, parent.id, at)
    .run();
}

async function badge(p: Partial<CreateChoreBadgeInput> & { title: string }): Promise<number> {
  const [id] = await createChoreBadges(env.DB, [
    {
      templateId: dishesId,
      description: '',
      seasonLabel: '',
      metric: 'total_completions',
      threshold: 1,
      bonusCents: 100,
      icon: null,
      startsOn: '2026-03-01',
      endsOn: null,
      now: NOW,
      ...p,
    },
  ]);
  return id!;
}

function challenge(p: Partial<CountdownChallengeInput> & { title: string }): Promise<number> {
  return createCountdownChallenge(env.DB, {
    description: '',
    startsOn: '2026-03-01',
    endsOn: '2026-03-31',
    targetCount: 2,
    bonusCents: 200,
    icon: null,
    choreIds: [],
    now: NOW,
    ...p,
  });
}

/** Checks Invariant I1 (balance equals ledger sum) and returns the balance. */
async function balanceOf(kidId: number): Promise<number> {
  const user = await env.DB.prepare('SELECT balance_cents FROM users WHERE id = ?')
    .bind(kidId)
    .first<{ balance_cents: number }>();
  const sum = await env.DB.prepare(
    'SELECT COALESCE(SUM(delta_cents), 0) AS total FROM point_ledger WHERE kid_id = ?',
  )
    .bind(kidId)
    .first<{ total: number }>();
  expect(user!.balance_cents).toBe(sum!.total);
  return user!.balance_cents;
}

async function ledgerRows(kidId: number): Promise<number> {
  const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM point_ledger WHERE kid_id = ?')
    .bind(kidId)
    .first<{ n: number }>();
  return row!.n;
}

const summaryOf = (kid: Caller) => getKidAchievementsSummary(env.DB, kid.id, NOW);
const claimArgs = (kid: Caller) => ({ kidId: kid.id, actorId: parent.id, now: NOW });

beforeEach(async () => {
  await resetAuthTables();
  parent = await signedIn('parent', 'Pat');
  ava = await signedIn('kid', 'Ava');
  ben = await signedIn('kid', 'Ben');
  dishesId = await createChore({ title: 'Wash Dishes', kidIds: [ava.id, ben.id] });
  pianoId = await createChore({ title: 'Piano', kidIds: [ben.id] });
  readingId = await createChore({
    title: 'Reading',
    kidIds: [ava.id, ben.id],
    weeklyTargetDays: 3,
    weeklyBonusCents: 100,
  });
  // Pretend the weekly habit started two weeks ago so last week can be complete.
  await env.DB.prepare('UPDATE chore_templates SET habit_started_on = ? WHERE id = ?')
    .bind('2026-03-02', readingId)
    .run();
  await env.DB.prepare('UPDATE chore_assignments SET habit_started_on = ? WHERE template_id = ?')
    .bind('2026-03-02', readingId)
    .run();
});

describe('kid badge display states', () => {
  it('keeps a claimed trophy after its badge is archived, but hides an archived badge nobody claimed', async () => {
    await seedDay(dishesId, ava.id, '2026-03-10');
    const first = await badge({ title: 'First Wash', threshold: 1, bonusCents: 100 });
    const master = await badge({ title: 'Dish Master', threshold: 20, bonusCents: 500 });
    const unclaimed = await badge({ title: 'Never Claimed', threshold: 1, bonusCents: 10 });

    expect(await claimChoreBadge(env.DB, { ...claimArgs(ava), badgeId: first })).toMatchObject({
      ok: true,
      alreadyClaimed: false,
      bonusCents: 100,
      balanceCents: 100,
    });
    await archiveChoreBadge(env.DB, first);
    await archiveChoreBadge(env.DB, unclaimed);

    const forAva = await summaryOf(ava);
    expect(forAva.badges.map((b) => [b.title, b.status]).sort()).toEqual([
      ['Dish Master', 'in_progress'],
      ['First Wash', 'claimed'],
    ]);
    const trophy = forAva.badges.find((b) => b.id === first)!;
    // A claimed trophy always shows as complete, and remembers what it paid.
    expect(trophy).toMatchObject({ claimedBonusCents: 100, progress: 1, threshold: 1 });
    expect(trophy.claimedAt).toBe(NOW);
    expect(forAva).toMatchObject({
      totalEarnedCount: 1,
      totalEarnedBonusCents: 100,
      readyToClaimCount: 0,
      readyToClaimCents: 0,
    });
    expect(forAva.badges.find((b) => b.id === master)).toMatchObject({ progress: 1 });

    // A sibling who never claimed it does not see the archived badge at all.
    expect((await summaryOf(ben)).badges.map((b) => b.title)).toEqual(['Dish Master']);
  });

  it('hides a queued season until it starts, and counts claimable badges as ready money', async () => {
    await seedDay(dishesId, ava.id, '2026-03-10');
    await badge({ title: 'Spring Season', startsOn: '2026-04-01', endsOn: '2026-04-30' });
    const ready = await badge({ title: 'Ready', threshold: 1, bonusCents: 75 });

    const res = await summaryOf(ava);
    expect(res.badges.map((b) => b.title)).toEqual(['Ready']);
    expect(res.badges[0]).toMatchObject({ id: ready, status: 'claimable' });
    expect(res).toMatchObject({ readyToClaimCount: 1, readyToClaimCents: 75 });
  });

  it('hides a badge for a chore the kid is not assigned and has no progress on', async () => {
    await badge({ title: 'Piano Pro', templateId: pianoId });
    expect((await summaryOf(ava)).badges).toEqual([]);
    expect((await summaryOf(ben)).badges.map((b) => b.title)).toEqual(['Piano Pro']);
  });

  it('hides a weekly-streak badge from a kid who opted out of that weekly habit, unless already claimed', async () => {
    const streak = await badge({
      title: 'Reading Streak',
      templateId: readingId,
      metric: 'weekly_streak',
      threshold: 1,
    });
    await env.DB.prepare(
      'UPDATE chore_assignments SET habit_enabled = 0 WHERE template_id = ? AND kid_id = ?',
    )
      .bind(readingId, ava.id)
      .run();

    expect((await summaryOf(ava)).badges).toEqual([]);
    expect((await summaryOf(ben)).badges.map((b) => b.title)).toEqual(['Reading Streak']);

    // A trophy she already earned stays on her shelf.
    await env.DB.prepare(
      'INSERT INTO chore_badge_claims (kid_id, badge_id, bonus_cents, actor_id, claimed_at) VALUES (?, ?, 100, ?, ?)',
    )
      .bind(ava.id, streak, parent.id, NOW)
      .run();
    expect((await summaryOf(ava)).badges.map((b) => [b.title, b.status])).toEqual([
      ['Reading Streak', 'claimed'],
    ]);
  });

  it('hides an ended season the kid missed, but keeps one she reached in time claimable', async () => {
    await seedDay(dishesId, ava.id, '2026-03-10');
    await badge({ title: 'Reached', threshold: 1, endsOn: '2026-03-12' });
    await badge({ title: 'Missed', threshold: 5, endsOn: '2026-03-12' });

    const res = await summaryOf(ava);
    expect(res.badges.map((b) => [b.title, b.status])).toEqual([['Reached', 'claimable']]);
    expect(res.badges[0]!.endsOn).toBe('2026-03-12');
  });
});

describe('claimChoreBadge', () => {
  it('refuses an unknown badge and one the kid has not yet earned, and pays nothing', async () => {
    const hard = await badge({ title: 'Hard', threshold: 10 });
    expect(await claimChoreBadge(env.DB, { ...claimArgs(ava), badgeId: 987_654 })).toEqual({
      ok: false,
      error: 'not_found',
    });
    expect(await claimChoreBadge(env.DB, { ...claimArgs(ava), badgeId: hard })).toEqual({
      ok: false,
      error: 'not_eligible',
    });
    expect(await ledgerRows(ava.id)).toBe(0);
    expect(await balanceOf(ava.id)).toBe(0);
  });

  it('pays once, and a replay reports the original amount without paying again', async () => {
    await seedDay(dishesId, ava.id, '2026-03-10');
    const id = await badge({ title: 'Once', bonusCents: 120 });

    const first = await claimChoreBadge(env.DB, { ...claimArgs(ava), badgeId: id });
    expect(first).toEqual({ ok: true, alreadyClaimed: false, bonusCents: 120, balanceCents: 120 });
    const replay = await claimChoreBadge(env.DB, { ...claimArgs(ava), badgeId: id });
    expect(replay).toEqual({ ok: true, alreadyClaimed: true, bonusCents: 120, balanceCents: 120 });
    expect(await ledgerRows(ava.id)).toBe(1);
    expect(await balanceOf(ava.id)).toBe(120);

    // The ledger says who and why.
    const row = await env.DB.prepare(
      'SELECT reason, note, actor_id, type FROM point_ledger WHERE kid_id = ?',
    )
      .bind(ava.id)
      .first<{ reason: string; note: string; actor_id: number; type: string }>();
    expect(row).toMatchObject({
      reason: 'Achievement: Once',
      note: 'Wash Dishes (1 completions)',
      actor_id: parent.id,
      type: 'adjustment',
    });
  });

  it('records a zero-dollar trophy without touching the ledger', async () => {
    await seedDay(dishesId, ava.id, '2026-03-10');
    const id = await badge({ title: 'Just Glory', bonusCents: 0 });
    expect(await claimChoreBadge(env.DB, { ...claimArgs(ava), badgeId: id })).toEqual({
      ok: true,
      alreadyClaimed: false,
      bonusCents: 0,
      balanceCents: 0,
    });
    expect(await ledgerRows(ava.id)).toBe(0);
    const res = await summaryOf(ava);
    expect(res.badges[0]).toMatchObject({ status: 'claimed', claimedBonusCents: 0 });
    // A replay of a zero-dollar claim reports $0 (the recorded amount), not the badge's price.
    await env.DB.prepare('UPDATE chore_badges SET bonus_cents = 500 WHERE id = ?').bind(id).run();
    expect(await claimChoreBadge(env.DB, { ...claimArgs(ava), badgeId: id })).toMatchObject({
      alreadyClaimed: true,
      bonusCents: 0,
    });
  });

  it('words the ledger note for each metric', async () => {
    for (const day of ['2026-03-09', '2026-03-10', '2026-03-11']) {
      await seedDay(readingId, ava.id, day);
    }
    const dayStreak = await badge({
      title: 'Three Days',
      templateId: readingId,
      metric: 'day_streak',
      threshold: 3,
    });
    const weekStreak = await badge({
      title: 'One Week',
      templateId: readingId,
      metric: 'weekly_streak',
      threshold: 1,
    });
    await claimChoreBadge(env.DB, { ...claimArgs(ava), badgeId: dayStreak });
    await claimChoreBadge(env.DB, { ...claimArgs(ava), badgeId: weekStreak });
    const notes = await env.DB.prepare('SELECT note FROM point_ledger WHERE kid_id = ? ORDER BY id')
      .bind(ava.id)
      .all<{ note: string }>();
    expect(notes.results.map((r) => r.note)).toEqual([
      'Reading (3-day streak)',
      'Reading (1-week streak)',
    ]);
  });
});

describe('kid challenge display states', () => {
  beforeEach(async () => {
    await seedDay(dishesId, ava.id, '2026-03-10');
    await seedDay(dishesId, ava.id, '2026-03-11');
  });

  it('shows each kid only the challenges that are theirs, in the right state', async () => {
    await challenge({
      title: 'Dish Sprint',
      choreIds: [dishesId],
      targetCount: 2,
      bonusCents: 200,
    });
    await challenge({ title: 'Piano Month', choreIds: [pianoId], targetCount: 5 });
    await challenge({ title: 'Old Race', endsOn: '2026-03-10', targetCount: 9 });
    await challenge({
      title: 'Old Done',
      choreIds: [dishesId],
      endsOn: '2026-03-12',
      targetCount: 1,
      bonusCents: 150,
    });
    await challenge({
      title: 'Next Season',
      startsOn: '2026-04-01',
      endsOn: '2026-04-30',
      targetCount: 3,
    });

    const forAva = await summaryOf(ava);
    const status = (title: string) => forAva.challenges.find((c) => c.title === title)?.status;
    expect(status('Dish Sprint')).toBe('claimable');
    // Reaching the target before the end keeps it claimable after the end date.
    expect(status('Old Done')).toBe('claimable');
    expect(status('Next Season')).toBe('upcoming');
    // Not hers (piano is Ben's) and over without success: both hidden.
    expect(status('Piano Month')).toBeUndefined();
    expect(status('Old Race')).toBeUndefined();
    expect(forAva).toMatchObject({ readyToClaimCount: 2, readyToClaimCents: 350 });

    const forBen = await summaryOf(ben);
    const benStatus = (title: string) => forBen.challenges.find((c) => c.title === title)?.status;
    expect(benStatus('Piano Month')).toBe('active');
    expect(benStatus('Dish Sprint')).toBe('active');
    // Ended without reaching the goal, so it is not shown.
    expect(benStatus('Old Done')).toBeUndefined();
    expect(benStatus('Old Race')).toBeUndefined();
  });

  it('counts a chore once per day, and reports days left and progress', async () => {
    await seedDay(pianoId, ben.id, '2026-03-17');
    await challenge({ title: 'Anything', targetCount: 10, endsOn: '2026-03-20' });
    const res = await summaryOf(ava);
    expect(res.challenges[0]).toMatchObject({
      title: 'Anything',
      completedCount: 2,
      targetCount: 10,
      daysLeft: 2,
      status: 'active',
    });
  });

  it('keeps a claimed challenge visible after it is archived or ends, and never shows an archived unclaimed one', async () => {
    const sprint = await challenge({
      title: 'Dish Sprint',
      choreIds: [dishesId],
      endsOn: '2026-03-12',
    });
    const hidden = await challenge({ title: 'Hidden', choreIds: [dishesId], targetCount: 1 });
    await claimCountdownChallenge(env.DB, { ...claimArgs(ava), challengeId: sprint });
    await archiveCountdownChallenge(env.DB, sprint);
    await archiveCountdownChallenge(env.DB, hidden);

    const res = await summaryOf(ava);
    expect(res.challenges.map((c) => [c.title, c.status])).toEqual([['Dish Sprint', 'claimed']]);
    expect(res.challenges[0]).toMatchObject({ claimedBonusCents: 200, daysLeft: 0 });
    expect(res).toMatchObject({ totalEarnedCount: 1, totalEarnedBonusCents: 200 });
  });

  it('shows a claimed count at least as high as the day it was claimed, even if history later shrinks', async () => {
    const id = await challenge({ title: 'Dish Sprint', choreIds: [dishesId], targetCount: 2 });
    await claimCountdownChallenge(env.DB, { ...claimArgs(ava), challengeId: id });
    await env.DB.prepare('DELETE FROM chore_submissions WHERE kid_id = ?').bind(ava.id).run();
    const res = await summaryOf(ava);
    expect(res.challenges[0]).toMatchObject({ status: 'claimed', completedCount: 2 });
  });
});

describe('claimCountdownChallenge', () => {
  beforeEach(async () => {
    await seedDay(dishesId, ava.id, '2026-03-10');
    await seedDay(dishesId, ava.id, '2026-03-11');
  });

  it('refuses a challenge that is unknown, hidden from the kid, or not yet complete', async () => {
    const hidden = await challenge({ title: 'Piano Month', choreIds: [pianoId], targetCount: 1 });
    const open = await challenge({ title: 'Long Way', choreIds: [dishesId], targetCount: 9 });
    expect(
      await claimCountdownChallenge(env.DB, { ...claimArgs(ava), challengeId: 987_654 }),
    ).toEqual({
      ok: false,
      error: 'not_found',
    });
    expect(
      await claimCountdownChallenge(env.DB, { ...claimArgs(ava), challengeId: hidden }),
    ).toEqual({
      ok: false,
      error: 'not_found',
    });
    expect(await claimCountdownChallenge(env.DB, { ...claimArgs(ava), challengeId: open })).toEqual(
      {
        ok: false,
        error: 'not_eligible',
      },
    );
    expect(await ledgerRows(ava.id)).toBe(0);
  });

  it('pays once and replays without paying again, reporting the amount that was paid', async () => {
    const id = await challenge({ title: 'Dish Sprint', choreIds: [dishesId], bonusCents: 200 });
    expect(await claimCountdownChallenge(env.DB, { ...claimArgs(ava), challengeId: id })).toEqual({
      ok: true,
      alreadyClaimed: false,
      bonusCents: 200,
      balanceCents: 200,
    });
    // A later price change must not change what the replay reports.
    await env.DB.prepare('UPDATE countdown_challenges SET bonus_cents = 999 WHERE id = ?')
      .bind(id)
      .run();
    expect(await claimCountdownChallenge(env.DB, { ...claimArgs(ava), challengeId: id })).toEqual({
      ok: true,
      alreadyClaimed: true,
      bonusCents: 200,
      balanceCents: 200,
    });
    expect(await ledgerRows(ava.id)).toBe(1);
    expect(await balanceOf(ava.id)).toBe(200);
    const row = await env.DB.prepare('SELECT reason, note FROM point_ledger WHERE kid_id = ?')
      .bind(ava.id)
      .first<{ reason: string; note: string }>();
    expect(row).toEqual({
      reason: 'Challenge: Dish Sprint',
      note: '2/2 completed (2026-03-01 to 2026-03-31)',
    });
  });

  it('caps the count in the ledger note at the target and records a zero-dollar win without a ledger row', async () => {
    const over = await challenge({
      title: 'Capped',
      choreIds: [dishesId],
      targetCount: 1,
      bonusCents: 50,
    });
    await claimCountdownChallenge(env.DB, { ...claimArgs(ava), challengeId: over });
    const note = await env.DB.prepare('SELECT note FROM point_ledger WHERE kid_id = ?')
      .bind(ava.id)
      .first<{ note: string }>();
    expect(note!.note).toBe('1/1 completed (2026-03-01 to 2026-03-31)');

    const free = await challenge({
      title: 'Free',
      choreIds: [dishesId],
      targetCount: 1,
      bonusCents: 0,
    });
    expect(await claimCountdownChallenge(env.DB, { ...claimArgs(ava), challengeId: free })).toEqual(
      {
        ok: true,
        alreadyClaimed: false,
        bonusCents: 0,
        balanceCents: 50,
      },
    );
    expect(await ledgerRows(ava.id)).toBe(1);
    expect(await balanceOf(ava.id)).toBe(50);
  });
});

describe('claimHabitWeekBonus', () => {
  beforeEach(async () => {
    for (const day of ['2026-03-09', '2026-03-10', '2026-03-11']) {
      await seedDay(readingId, ava.id, day);
    }
  });

  it('lists last week as claimable money, then pays it once', async () => {
    const before = await summaryOf(ava);
    expect(before.habits[0]!.claimableWeeks).toMatchObject([
      { weekStart: '2026-03-09', completedDays: 3, targetDays: 3, bonusCents: 100 },
    ]);
    expect(before).toMatchObject({ readyToClaimCount: 1, readyToClaimCents: 100 });

    const args = { ...claimArgs(ava), templateId: readingId, weekStart: '2026-03-09' };
    expect(await claimHabitWeekBonus(env.DB, args)).toEqual({
      ok: true,
      alreadyClaimed: false,
      bonusCents: 100,
      balanceCents: 100,
    });
    expect(await claimHabitWeekBonus(env.DB, args)).toEqual({
      ok: true,
      alreadyClaimed: true,
      bonusCents: 100,
      balanceCents: 100,
    });
    expect(await ledgerRows(ava.id)).toBe(1);
    expect(await balanceOf(ava.id)).toBe(100);
    const after = await summaryOf(ava);
    expect(after).toMatchObject({ readyToClaimCount: 0, totalEarnedBonusCents: 100 });
  });

  it('refuses a week that is not complete, and a chore with no weekly habit', async () => {
    expect(
      await claimHabitWeekBonus(env.DB, {
        ...claimArgs(ava),
        templateId: readingId,
        weekStart: '2026-03-02',
      }),
    ).toEqual({ ok: false, error: 'not_eligible' });
    // The current, unfinished week cannot be claimed early either.
    expect(
      await claimHabitWeekBonus(env.DB, {
        ...claimArgs(ava),
        templateId: readingId,
        weekStart: '2026-03-16',
      }),
    ).toEqual({ ok: false, error: 'not_eligible' });
    expect(
      await claimHabitWeekBonus(env.DB, {
        ...claimArgs(ava),
        templateId: dishesId,
        weekStart: '2026-03-09',
      }),
    ).toEqual({ ok: false, error: 'not_found' });
    expect(await ledgerRows(ava.id)).toBe(0);
  });

  it('still answers a replay for a week already paid after the kid opts out of the habit', async () => {
    const args = { ...claimArgs(ava), templateId: readingId, weekStart: '2026-03-09' };
    await claimHabitWeekBonus(env.DB, args);
    await env.DB.prepare(
      'UPDATE chore_assignments SET habit_enabled = 0 WHERE template_id = ? AND kid_id = ?',
    )
      .bind(readingId, ava.id)
      .run();

    expect(await claimHabitWeekBonus(env.DB, args)).toEqual({
      ok: true,
      alreadyClaimed: true,
      bonusCents: 100,
      balanceCents: 100,
    });
    // A week that was never paid is simply not found once the habit is off.
    expect(await claimHabitWeekBonus(env.DB, { ...args, weekStart: '2026-03-02' })).toEqual({
      ok: false,
      error: 'not_found',
    });
    expect(await ledgerRows(ava.id)).toBe(1);
  });
});

describe('claimHabitMonthBonus', () => {
  let toiletId: number;
  const FEB = '2026-02';

  beforeEach(async () => {
    toiletId = await createChore({
      title: 'Clean toilet',
      cadence: { type: 'weekly' },
      kidIds: [ava.id],
      weeklyTargetDays: null,
      monthlyTargetWeeks: 0,
      weeklyBonusCents: 500,
      streakTheme: 'toilet',
    });
    const mondays = monthWeeks(FEB);
    await env.DB.prepare('UPDATE chore_templates SET habit_started_on = ? WHERE id = ?')
      .bind(mondays[0]!, toiletId)
      .run();
    await env.DB.prepare('UPDATE chore_assignments SET habit_started_on = ? WHERE template_id = ?')
      .bind(mondays[0]!, toiletId)
      .run();
    for (const monday of mondays) await seedDay(toiletId, ava.id, monday);
  });

  it('pays a finished month once, and a replay reports the same amount', async () => {
    const args = { ...claimArgs(ava), templateId: toiletId, monthKey: FEB };
    expect(await claimHabitMonthBonus(env.DB, args)).toEqual({
      ok: true,
      alreadyClaimed: false,
      bonusCents: 500,
      balanceCents: 500,
    });
    expect(await claimHabitMonthBonus(env.DB, args)).toEqual({
      ok: true,
      alreadyClaimed: true,
      bonusCents: 500,
      balanceCents: 500,
    });
    expect(await ledgerRows(ava.id)).toBe(1);
    expect(await balanceOf(ava.id)).toBe(500);
  });

  it('refuses a month that was not completed and a chore with no monthly habit', async () => {
    expect(
      await claimHabitMonthBonus(env.DB, {
        ...claimArgs(ava),
        templateId: toiletId,
        monthKey: '2026-01',
      }),
    ).toEqual({ ok: false, error: 'not_eligible' });
    expect(
      await claimHabitMonthBonus(env.DB, {
        ...claimArgs(ava),
        templateId: dishesId,
        monthKey: FEB,
      }),
    ).toEqual({ ok: false, error: 'not_found' });
    expect(await ledgerRows(ava.id)).toBe(0);
  });

  it('still answers a replay for a month already paid after the kid opts out of the habit', async () => {
    const args = { ...claimArgs(ava), templateId: toiletId, monthKey: FEB };
    await claimHabitMonthBonus(env.DB, args);
    await env.DB.prepare(
      'UPDATE chore_assignments SET habit_enabled = 0 WHERE template_id = ? AND kid_id = ?',
    )
      .bind(toiletId, ava.id)
      .run();
    expect(await claimHabitMonthBonus(env.DB, args)).toMatchObject({
      ok: true,
      alreadyClaimed: true,
      bonusCents: 500,
    });
    expect(await claimHabitMonthBonus(env.DB, { ...args, monthKey: '2026-01' })).toEqual({
      ok: false,
      error: 'not_found',
    });
    expect(await ledgerRows(ava.id)).toBe(1);
  });
});
