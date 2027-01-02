// Input-validation tests for the parent badge and challenge routes in
// src/worker/routes/adminAchievements.ts (ADR 0036). Permanent. Run by `npm test`.
//
// Why: these routes decide how much money a badge or challenge pays out and for which chores.
// tests/achievements.test.ts covers the happy flows; this file pins down every refusal, so a
// loosened rule cannot let a $100,000 bonus, an inverted date range or a malformed ladder through
// unnoticed. Rejected requests must also leave nothing behind in the database.
import { env } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import { shiftYmd } from '../../../src/worker/domain/achievements';
import { localDate } from '../../../src/worker/domain/recurrence';
import { call, resetAuthTables, signedIn, type Caller } from '../../helpers';

let parent: Caller;
let kidId: number;
let flatId: number;
let habitId: number;

const today = localDate(new Date());
const yesterday = shiftYmd(today, -1);
const tomorrow = shiftYmd(today, 1);

async function createChore(body: Record<string, unknown>): Promise<number> {
  const res = await call('POST', '/api/admin/chores', {
    as: parent,
    body: {
      valueCents: 50,
      maxPerPeriod: 1,
      kind: 'recurring',
      cadence: { type: 'daily' },
      kidIds: [kidId],
      ...body,
    },
  });
  expect(res.status).toBe(201);
  return ((await res.json()) as { id: number }).id;
}

async function countRows(table: 'chore_badges' | 'countdown_challenges'): Promise<number> {
  const row = await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>();
  return row!.n;
}

beforeEach(async () => {
  await resetAuthTables();
  parent = await signedIn('parent', 'Pat');
  kidId = (await signedIn('kid', 'Ava')).id;
  flatId = await createChore({ title: 'Make bed' });
  habitId = await createChore({ title: 'Reading', weeklyTargetDays: 4, weeklyBonusCents: 100 });
});

const badgeBody = (extra: Record<string, unknown> = {}) => ({
  templateId: flatId,
  metric: 'total_completions',
  title: 'Bed Boss',
  threshold: 5,
  bonusCents: 100,
  ...extra,
});

describe('POST /api/admin/chore-badges validation', () => {
  const rejected: [string, () => Record<string, unknown>][] = [
    ['an unknown metric', () => badgeBody({ metric: 'bogus' })],
    ['a missing metric', () => badgeBody({ metric: undefined })],
    ['a missing templateId', () => badgeBody({ templateId: undefined })],
    ['a zero templateId', () => badgeBody({ templateId: 0 })],
    ['a fractional templateId', () => badgeBody({ templateId: 1.5 })],
    ['a string templateId', () => badgeBody({ templateId: String(flatId) })],
    ['an icon with spaces and capitals', () => badgeBody({ icon: 'Bad Icon' })],
    ['a non-string icon', () => badgeBody({ icon: 7 })],
    ['a season label that is not text', () => badgeBody({ seasonLabel: 5 })],
    ['a season label over 40 characters', () => badgeBody({ seasonLabel: 'x'.repeat(41) })],
    ['a start date that is not a date', () => badgeBody({ startsOn: 'tomorrow' })],
    ['an end date that is not a date', () => badgeBody({ endsOn: 'soon' })],
    ['an end date before the start date', () => badgeBody({ startsOn: tomorrow, endsOn: today })],
    [
      'an end date before a backdated start date',
      () => badgeBody({ startsOn: yesterday, endsOn: shiftYmd(today, -2) }),
    ],
    ['a missing title', () => badgeBody({ title: undefined })],
    ['a blank title', () => badgeBody({ title: '   ' })],
    ['a title over 80 characters', () => badgeBody({ title: 'x'.repeat(81) })],
    ['a description that is not text', () => badgeBody({ description: 12 })],
    ['a description over 500 characters', () => badgeBody({ description: 'x'.repeat(501) })],
    ['a zero threshold', () => badgeBody({ threshold: 0 })],
    ['a threshold above 3650', () => badgeBody({ threshold: 3651 })],
    ['a fractional threshold', () => badgeBody({ threshold: 1.5 })],
    ['a negative bonus', () => badgeBody({ bonusCents: -1 })],
    ['a bonus over $1,000', () => badgeBody({ bonusCents: 100_001 })],
    ['a fractional bonus', () => badgeBody({ bonusCents: 10.5 })],
    ['an empty tiers list', () => badgeBody({ tiers: [] })],
    ['tiers that are not a list', () => badgeBody({ tiers: 'one' })],
    [
      'more than 10 tiers',
      () =>
        badgeBody({
          tiers: Array.from({ length: 11 }, (_, i) => ({ title: `T${i}`, threshold: i + 1 })),
        }),
    ],
    ['a tier that is not an object', () => badgeBody({ tiers: ['gold'] })],
    ['a tier with no title', () => badgeBody({ tiers: [{ threshold: 3 }] })],
    ['a tier with a bad threshold', () => badgeBody({ tiers: [{ title: 'A', threshold: 0 }] })],
    [
      'a tier with a bonus over the cap',
      () => badgeBody({ tiers: [{ title: 'A', threshold: 3, bonusCents: 100_001 }] }),
    ],
    [
      'a tier with a bad icon',
      () => badgeBody({ tiers: [{ title: 'A', threshold: 3, icon: 'NOT OK' }] }),
    ],
    [
      'a second tier that is invalid after a valid first tier',
      () =>
        badgeBody({
          tiers: [
            { title: 'A', threshold: 3 },
            { title: '', threshold: 5 },
          ],
        }),
    ],
  ];

  it.each(rejected)(
    'rejects %s with 400 invalid_input and creates nothing',
    async (_name, make) => {
      const res = await call('POST', '/api/admin/chore-badges', { as: parent, body: make() });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'invalid_input' });
      expect(await countRows('chore_badges')).toBe(0);
    },
  );

  it('rejects a body that is not a JSON object, or is not JSON at all', async () => {
    for (const body of [[1, 2], 'text', null]) {
      const res = await call('POST', '/api/admin/chore-badges', { as: parent, body });
      expect(res.status).toBe(400);
    }
    const noBody = await call('POST', '/api/admin/chore-badges', { as: parent });
    expect(noBody.status).toBe(400);
    expect(await countRows('chore_badges')).toBe(0);
  });

  it('rejects unknown and archived chores with invalid_chore', async () => {
    const unknown = await call('POST', '/api/admin/chore-badges', {
      as: parent,
      body: badgeBody({ templateId: 999_999 }),
    });
    expect(unknown.status).toBe(400);
    expect(await unknown.json()).toEqual({ error: 'invalid_chore' });

    await env.DB.prepare('UPDATE chore_templates SET archived = 1 WHERE id = ?').bind(flatId).run();
    const archived = await call('POST', '/api/admin/chore-badges', {
      as: parent,
      body: badgeBody(),
    });
    expect(archived.status).toBe(400);
    expect(await archived.json()).toEqual({ error: 'invalid_chore' });
    expect(await countRows('chore_badges')).toBe(0);
  });

  it('requires a weekly goal on the chore for a weekly_streak badge', async () => {
    const res = await call('POST', '/api/admin/chore-badges', {
      as: parent,
      body: badgeBody({ metric: 'weekly_streak' }),
    });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'weekly_goal_required' });

    const ok = await call('POST', '/api/admin/chore-badges', {
      as: parent,
      body: badgeBody({ templateId: habitId, metric: 'weekly_streak', threshold: 2 }),
    });
    expect(ok.status).toBe(201);
  });

  it('accepts the boundary values and stores them exactly', async () => {
    const res = await call('POST', '/api/admin/chore-badges', {
      as: parent,
      body: badgeBody({
        title: ' ' + 'x'.repeat(80) + ' ',
        description: null,
        threshold: 3650,
        bonusCents: 100_000,
        icon: 'star-fill',
        seasonLabel: ' Summer ',
        startsOn: tomorrow,
        endsOn: tomorrow,
      }),
    });
    expect(res.status).toBe(201);
    const { badge } = (await res.json()) as {
      badge: {
        title: string;
        description: string;
        threshold: number;
        bonusCents: number;
        icon: string | null;
        seasonLabel: string;
        startsOn: string;
        endsOn: string | null;
      };
    };
    expect(badge).toMatchObject({
      title: 'x'.repeat(80),
      description: '',
      threshold: 3650,
      bonusCents: 100_000,
      icon: 'star-fill',
      seasonLabel: 'Summer',
      startsOn: tomorrow,
      endsOn: tomorrow,
    });
  });

  it('allows a past start date so parents can align mid-season badge ladders', async () => {
    const res = await call('POST', '/api/admin/chore-badges', {
      as: parent,
      body: badgeBody({
        seasonLabel: '2027 Winter',
        startsOn: yesterday,
        endsOn: shiftYmd(today, 30),
      }),
    });
    expect(res.status).toBe(201);
    const { badge } = (await res.json()) as {
      badge: { startsOn: string; endsOn: string | null; seasonLabel: string };
    };
    expect(badge).toMatchObject({
      seasonLabel: '2027 Winter',
      startsOn: yesterday,
      endsOn: shiftYmd(today, 30),
    });
  });

  it('defaults the start to today, the end to open, and tier icons to the badge icon', async () => {
    const res = await call('POST', '/api/admin/chore-badges', {
      as: parent,
      body: {
        templateId: flatId,
        metric: 'day_streak',
        icon: 'flame',
        endsOn: '',
        tiers: [
          { title: 'Spark', threshold: 3 },
          { title: 'Blaze', threshold: 7, icon: 'sun' },
          { title: 'Plain', threshold: 14, icon: null },
        ],
      },
    });
    expect(res.status).toBe(201);
    const { badges } = (await res.json()) as {
      badges: { title: string; icon: string | null; startsOn: string; endsOn: string | null }[];
    };
    expect(badges.map((b) => [b.title, b.icon, b.startsOn, b.endsOn])).toEqual([
      ['Spark', 'flame', today, null],
      ['Blaze', 'sun', today, null],
      ['Plain', null, today, null],
    ]);
  });
});

describe('PUT /api/admin/chore-badges/:id validation', () => {
  let badgeId: number;

  beforeEach(async () => {
    const res = await call('POST', '/api/admin/chore-badges', {
      as: parent,
      body: badgeBody({ startsOn: tomorrow, endsOn: shiftYmd(today, 30) }),
    });
    badgeId = ((await res.json()) as { badge: { id: number } }).badge.id;
  });

  const put = (body: unknown, id: number | string = badgeId) =>
    call('PUT', `/api/admin/chore-badges/${id}`, { as: parent, body });

  it('rejects a bad id with 400 and an unknown id with 404', async () => {
    expect((await put({ title: 'X' }, 'abc')).status).toBe(400);
    expect((await put({ title: 'X' }, 0)).status).toBe(400);
    expect((await put({ title: 'X' }, 999_999)).status).toBe(404);
  });

  const rejected: [string, Record<string, unknown>][] = [
    ['a body that is an array', [] as unknown as Record<string, unknown>],
    ['an unknown metric', { metric: 'bogus' }],
    ['a season label over 40 characters', { seasonLabel: 'x'.repeat(41) }],
    ['a season label that is not text', { seasonLabel: 9 }],
    ['a blank start date (a badge always has one)', { startsOn: '' }],
    ['a start date that is not a date', { startsOn: 'someday' }],
    ['an end date that is not a date', { endsOn: 'someday' }],
    ['an end date before the start date', { endsOn: today }],
    ['a start date moved after the end date', { startsOn: shiftYmd(today, 31) }],
    ['a blank title', { title: '' }],
    ['a title over 80 characters', { title: 'x'.repeat(81) }],
    ['a description over 500 characters', { description: 'x'.repeat(501) }],
    ['a zero threshold', { threshold: 0 }],
    ['a threshold above 3650', { threshold: 3651 }],
    ['a negative bonus', { bonusCents: -5 }],
    ['a bonus over $1,000', { bonusCents: 100_001 }],
    ['a bad icon', { icon: 'Bad Icon' }],
    ['archived that is not a boolean', { archived: 'yes' }],
    ['tier names that are not a list', { qualifyingTiers: 'Large' }],
  ];

  it.each(rejected)('rejects %s with 400 invalid_input', async (_name, body) => {
    const res = await put(body);
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'invalid_input' });
  });

  it('refuses weekly_streak when the chore has no weekly goal, and leaves the badge unchanged', async () => {
    const res = await put({ metric: 'weekly_streak' });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'weekly_goal_required' });
    const row = await env.DB.prepare('SELECT metric FROM chore_badges WHERE id = ?')
      .bind(badgeId)
      .first<{ metric: string }>();
    expect(row?.metric).toBe('total_completions');
  });

  it('applies only the fields sent, and can clear the end date, icon and season label', async () => {
    const res = await put({
      title: 'Bed Legend',
      bonusCents: 250,
      endsOn: null,
      icon: '',
      seasonLabel: null,
    });
    expect(res.status).toBe(200);
    const { badge } = (await res.json()) as { badge: Record<string, unknown> };
    expect(badge).toMatchObject({
      title: 'Bed Legend',
      bonusCents: 250,
      threshold: 5,
      metric: 'total_completions',
      endsOn: null,
      icon: null,
      seasonLabel: '',
      startsOn: tomorrow,
      archived: false,
    });
  });

  it('can archive and restore a badge through the archived flag', async () => {
    const archived = await put({ archived: true });
    expect(archived.status).toBe(200);
    expect(((await archived.json()) as { badge: { archived: boolean } }).badge.archived).toBe(true);
    const restored = await put({ archived: false });
    expect(((await restored.json()) as { badge: { archived: boolean } }).badge.archived).toBe(
      false,
    );
  });

  it('rejects an invalid archive id', async () => {
    const res = await call('POST', '/api/admin/chore-badges/abc/archive', { as: parent });
    expect(res.status).toBe(400);
  });

  it('lists archived badges only when asked', async () => {
    await call('POST', `/api/admin/chore-badges/${badgeId}/archive`, { as: parent });
    const hidden = (await (
      await call('GET', '/api/admin/chore-badges', { as: parent })
    ).json()) as {
      badges: unknown[];
    };
    expect(hidden.badges).toHaveLength(0);
    const shown = (await (
      await call('GET', '/api/admin/chore-badges?includeArchived=1', { as: parent })
    ).json()) as { badges: unknown[] };
    expect(shown.badges).toHaveLength(1);
  });
});

describe('POST/PUT /api/admin/challenges validation', () => {
  const challengeBody = (extra: Record<string, unknown> = {}) => ({
    title: 'Summer Sprint',
    startsOn: today,
    endsOn: shiftYmd(today, 14),
    targetCount: 5,
    bonusCents: 300,
    choreIds: [flatId],
    ...extra,
  });

  const rejected: [string, () => Record<string, unknown>][] = [
    ['a missing title', () => challengeBody({ title: undefined })],
    ['a blank title', () => challengeBody({ title: ' ' })],
    ['a title over 80 characters', () => challengeBody({ title: 'x'.repeat(81) })],
    ['a description that is not text', () => challengeBody({ description: false })],
    ['a description over 500 characters', () => challengeBody({ description: 'x'.repeat(501) })],
    ['a start date that is not a date', () => challengeBody({ startsOn: 'soon' })],
    ['an end date that is not a date', () => challengeBody({ endsOn: 20260101 })],
    ['an end date before the start date', () => challengeBody({ endsOn: yesterday })],
    ['a zero target', () => challengeBody({ targetCount: 0 })],
    ['a target above 500', () => challengeBody({ targetCount: 501 })],
    ['a fractional target', () => challengeBody({ targetCount: 2.5 })],
    ['a negative bonus', () => challengeBody({ bonusCents: -1 })],
    ['a bonus over $1,000', () => challengeBody({ bonusCents: 100_001 })],
    ['a bad icon', () => challengeBody({ icon: 'Bad Icon' })],
    ['chores that are not a list', () => challengeBody({ choreIds: '1' })],
    [
      'more than 50 chores',
      () => challengeBody({ choreIds: Array.from({ length: 51 }, (_, i) => i + 1) }),
    ],
    ['a chore id that is not a number', () => challengeBody({ choreIds: ['1'] })],
    ['a chore id below 1', () => challengeBody({ choreIds: [0] })],
    ['a fractional chore id', () => challengeBody({ choreIds: [1.5] })],
  ];

  it.each(rejected)(
    'rejects %s with 400 invalid_input and creates nothing',
    async (_name, make) => {
      const res = await call('POST', '/api/admin/challenges', { as: parent, body: make() });
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: 'invalid_input' });
      expect(await countRows('countdown_challenges')).toBe(0);
    },
  );

  it('rejects a body that is not a JSON object', async () => {
    expect((await call('POST', '/api/admin/challenges', { as: parent, body: [] })).status).toBe(
      400,
    );
    expect((await call('POST', '/api/admin/challenges', { as: parent })).status).toBe(400);
  });

  it('rejects archived chores on create (invalid_chore) but allows them on edit', async () => {
    await env.DB.prepare('UPDATE chore_templates SET archived = 1 WHERE id = ?')
      .bind(habitId)
      .run();
    const create = await call('POST', '/api/admin/challenges', {
      as: parent,
      body: challengeBody({ choreIds: [habitId] }),
    });
    expect(create.status).toBe(400);
    expect(await create.json()).toEqual({ error: 'invalid_chore' });

    const made = await call('POST', '/api/admin/challenges', { as: parent, body: challengeBody() });
    const { challenge } = (await made.json()) as { challenge: { id: number } };
    const edit = await call('PUT', `/api/admin/challenges/${challenge.id}`, {
      as: parent,
      body: { choreIds: [habitId] },
    });
    expect(edit.status).toBe(200);
    expect(
      ((await edit.json()) as { challenge: { choreIds: number[] } }).challenge.choreIds,
    ).toEqual([habitId]);
  });

  it('accepts a challenge on every chore (no chore list), de-duplicates ids, and stores boundaries', async () => {
    const all = await call('POST', '/api/admin/challenges', {
      as: parent,
      body: challengeBody({ choreIds: undefined, targetCount: 500, bonusCents: 100_000 }),
    });
    expect(all.status).toBe(201);
    expect(((await all.json()) as { challenge: Record<string, unknown> }).challenge).toMatchObject({
      targetCount: 500,
      bonusCents: 100_000,
      choreIds: [],
    });

    const dup = await call('POST', '/api/admin/challenges', {
      as: parent,
      body: challengeBody({ choreIds: [flatId, flatId, habitId], endsOn: today }),
    });
    expect(dup.status).toBe(201);
    expect(
      ((await dup.json()) as { challenge: { choreIds: number[] } }).challenge.choreIds.sort(),
    ).toEqual([flatId, habitId].sort());
  });

  describe('editing', () => {
    let challengeId: number;

    beforeEach(async () => {
      const res = await call('POST', '/api/admin/challenges', {
        as: parent,
        body: challengeBody(),
      });
      challengeId = ((await res.json()) as { challenge: { id: number } }).challenge.id;
    });

    const put = (body: unknown) =>
      call('PUT', `/api/admin/challenges/${challengeId}`, { as: parent, body });

    it('rejects a body that is not an object and a non-boolean archived flag', async () => {
      expect((await put([])).status).toBe(400);
      expect((await put({ archived: 1 })).status).toBe(400);
    });

    it('rejects an end date moved before the kept start date', async () => {
      expect((await put({ endsOn: yesterday })).status).toBe(400);
    });

    it('keeps unsent fields and toggles archived', async () => {
      const res = await put({ archived: true, bonusCents: 0 });
      expect(res.status).toBe(200);
      expect(
        ((await res.json()) as { challenge: Record<string, unknown> }).challenge,
      ).toMatchObject({
        title: 'Summer Sprint',
        targetCount: 5,
        bonusCents: 0,
        archived: true,
        choreIds: [flatId],
      });
    });

    it('rejects a bad archive id and lists archived challenges only when asked', async () => {
      expect((await call('POST', '/api/admin/challenges/abc/archive', { as: parent })).status).toBe(
        400,
      );
      await call('POST', `/api/admin/challenges/${challengeId}/archive`, { as: parent });
      const hidden = (await (
        await call('GET', '/api/admin/challenges', { as: parent })
      ).json()) as {
        challenges: unknown[];
      };
      expect(hidden.challenges).toHaveLength(0);
      const shown = (await (
        await call('GET', '/api/admin/challenges?includeArchived=1', { as: parent })
      ).json()) as { challenges: unknown[] };
      expect(shown.challenges).toHaveLength(1);
    });
  });
});

describe('parent view-as-kid achievement routes: bad input', () => {
  it('rejects non-numeric kid and badge ids and malformed claim bodies with 400', async () => {
    const kid = { id: kidId };
    expect((await call('GET', '/api/admin/kids/abc/achievements', { as: parent })).status).toBe(
      400,
    );
    expect(
      (await call('POST', `/api/admin/kids/abc/achievements/claim-badge/1`, { as: parent })).status,
    ).toBe(400);
    expect(
      (await call('POST', `/api/admin/kids/${kid.id}/achievements/claim-badge/abc`, { as: parent }))
        .status,
    ).toBe(400);
    expect(
      (
        await call('POST', `/api/admin/kids/${kid.id}/achievements/claim-challenge/abc`, {
          as: parent,
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await call('POST', `/api/admin/kids/${kid.id}/achievements/claim-habit-week`, {
          as: parent,
          body: { templateId: 'x' },
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await call('POST', `/api/admin/kids/${kid.id}/achievements/claim-habit-month`, {
          as: parent,
          body: { templateId: habitId, monthKey: 'not-a-month' },
        })
      ).status,
    ).toBe(400);
  });

  it('treats a parent id as not a kid (404), so a parent cannot be paid a kid bonus', async () => {
    expect(
      (await call('GET', `/api/admin/kids/${parent.id}/achievements`, { as: parent })).status,
    ).toBe(404);
  });
});
