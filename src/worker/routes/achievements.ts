// Routes for weekly/monthly habits, per-chore achievement badges, and reusable countdown
// challenges (ADR 0022, ADR 0036): `/api/me/achievements*` and `/api/admin/{chore-badges*,
// challenges*,insights/achievements,kids/:id/achievements*}`. Permanent.
import { Hono, type Context } from 'hono';
import {
  CHORE_BADGE_METRICS,
  isMonthKey,
  MAX_ACHIEVEMENT_BONUS_CENTS,
  MAX_BADGE_THRESHOLD,
  MAX_CHALLENGE_TARGET,
  type ChoreBadgeMetric,
} from '../domain/achievements';
import type { AppContext } from '../bindings';
import { parseBadgeQualifyingTiers } from '../domain/choreTiers';
import { nowSeconds } from '../domain/clock';
import { isLocalDate, localDate } from '../domain/recurrence';
import {
  archiveChoreBadge,
  archiveCountdownChallenge,
  claimChoreBadge,
  claimCountdownChallenge,
  claimHabitMonthBonus,
  claimHabitWeekBonus,
  createChoreBadges,
  createCountdownChallenge,
  getChoreBadge,
  getCountdownChallenge,
  getKidAchievementsSummary,
  getParentAchievementsInsights,
  listChoreBadges,
  listCountdownChallenges,
  updateChoreBadge,
  updateCountdownChallenge,
  type ClaimResult,
} from '../repositories/achievements';
import { getChoreTemplate, listChoreTemplates } from '../repositories/choreTemplates';
import { findActiveKidIds } from '../repositories/users';
import {
  asObject,
  ICON_KEY,
  isIntBetween,
  MAX_DESCRIPTION,
  MAX_ICON_LENGTH,
  MAX_TITLE,
  parseId,
} from './helpers';

/** Validates `{ templateId, weekStart }` for claiming a completed weekly habit bonus. */
export function parseClaimHabitWeekBody(
  raw: unknown,
): { templateId: number; weekStart: string } | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const body = raw as Record<string, unknown>;
  const { templateId, weekStart } = body;
  if (typeof templateId !== 'number' || !Number.isInteger(templateId) || templateId < 1) {
    return null;
  }
  if (!isLocalDate(weekStart)) return null;
  return { templateId, weekStart };
}

/** Validates `{ templateId, monthKey }` for claiming a completed monthly streak bonus. */
export function parseClaimHabitMonthBody(
  raw: unknown,
): { templateId: number; monthKey: string } | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const body = raw as Record<string, unknown>;
  const { templateId, monthKey } = body;
  if (typeof templateId !== 'number' || !Number.isInteger(templateId) || templateId < 1) {
    return null;
  }
  if (!isMonthKey(monthKey)) return null;
  return { templateId, monthKey };
}

function sendClaimResult(c: Context<AppContext>, result: ClaimResult): Response {
  if (result.ok) {
    return c.json({
      ok: true,
      alreadyClaimed: result.alreadyClaimed,
      bonusCents: result.bonusCents,
      balanceCents: result.balanceCents,
    });
  }
  if (result.error === 'not_found') return c.json({ error: 'not_found' }, 404);
  return c.json({ error: 'not_eligible' }, 409);
}

/** Shared handler for claiming a completed weekly habit bonus. */
export async function handleClaimHabitWeek(
  c: Context<AppContext>,
  params: { kidId: number; actorId: number; templateId: number; weekStart: string },
): Promise<Response> {
  const result = await claimHabitWeekBonus(c.env.DB, {
    ...params,
    now: nowSeconds(),
  });
  return sendClaimResult(c, result);
}

/** Shared handler for claiming a completed monthly streak bonus. */
export async function handleClaimHabitMonth(
  c: Context<AppContext>,
  params: { kidId: number; actorId: number; templateId: number; monthKey: string },
): Promise<Response> {
  const result = await claimHabitMonthBonus(c.env.DB, {
    ...params,
    now: nowSeconds(),
  });
  return sendClaimResult(c, result);
}

/** Shared handler for claiming an unlocked per-chore achievement badge. */
export async function handleClaimChoreBadge(
  c: Context<AppContext>,
  params: { kidId: number; actorId: number; badgeId: number },
): Promise<Response> {
  const result = await claimChoreBadge(c.env.DB, {
    ...params,
    now: nowSeconds(),
  });
  return sendClaimResult(c, result);
}

/** Shared handler for claiming a completed countdown challenge. */
export async function handleClaimCountdownChallenge(
  c: Context<AppContext>,
  params: { kidId: number; actorId: number; challengeId: number },
): Promise<Response> {
  const result = await claimCountdownChallenge(c.env.DB, {
    ...params,
    now: nowSeconds(),
  });
  return sendClaimResult(c, result);
}

const MAX_TIERS_PER_CREATE = 10;
const MAX_CHALLENGE_CHORES = 50;
const MAX_SEASON_LABEL = 40;
const MAX_PROFILE_TITLE = 60;

function parseSeasonLabel(value: unknown): string | null {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length <= MAX_SEASON_LABEL ? trimmed : null;
}

function parseProfileTitle(value: unknown): string | null {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length <= MAX_PROFILE_TITLE ? trimmed : null;
}

function parseOptionalDate(value: unknown): string | null | undefined {
  if (value === undefined || value === null || value === '') return null;
  return isLocalDate(value) ? value : undefined;
}

function parseMetric(value: unknown): ChoreBadgeMetric | null {
  return typeof value === 'string' && (CHORE_BADGE_METRICS as readonly string[]).includes(value)
    ? (value as ChoreBadgeMetric)
    : null;
}

function parseOptionalIcon(value: unknown): string | null | undefined {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value === 'string' && value.length <= MAX_ICON_LENGTH && ICON_KEY.test(value)) {
    return value;
  }
  return undefined;
}

interface ParsedTier {
  title: string;
  profileTitle: string;
  description: string;
  threshold: number;
  bonusCents: number;
  icon: string | null;
}

function parseTier(raw: unknown, fallbackIcon: string | null): ParsedTier | null {
  const obj = asObject(raw);
  if (!obj) return null;
  if (typeof obj.title !== 'string') return null;
  const title = obj.title.trim();
  if (title.length < 1 || title.length > MAX_TITLE) return null;
  const profileTitle = parseProfileTitle(obj.profileTitle);
  if (profileTitle === null) return null;
  const rawDesc = obj.description;
  if (rawDesc !== undefined && rawDesc !== null && typeof rawDesc !== 'string') return null;
  const description = typeof rawDesc === 'string' ? rawDesc.trim() : '';
  if (description.length > MAX_DESCRIPTION) return null;
  if (!isIntBetween(obj.threshold, 1, MAX_BADGE_THRESHOLD)) return null;
  const bonusCents = obj.bonusCents === undefined ? 0 : obj.bonusCents;
  if (!isIntBetween(bonusCents, 0, MAX_ACHIEVEMENT_BONUS_CENTS)) return null;
  const icon = 'icon' in obj ? parseOptionalIcon(obj.icon) : fallbackIcon;
  if (icon === undefined) return null;
  return { title, profileTitle, description, threshold: obj.threshold, bonusCents, icon };
}

interface ParsedChallengeInput {
  title: string;
  profileTitle: string;
  description: string;
  seasonLabel: string;
  startsOn: string;
  endsOn: string;
  targetCount: number;
  bonusCents: number;
  icon: string | null;
  choreIds: number[];
}

function parseChallengeBody(raw: unknown): ParsedChallengeInput | null {
  const obj = asObject(raw);
  if (!obj) return null;
  if (typeof obj.title !== 'string') return null;
  const title = obj.title.trim();
  if (title.length < 1 || title.length > MAX_TITLE) return null;
  const profileTitle = parseProfileTitle(obj.profileTitle);
  if (profileTitle === null) return null;
  const rawDesc = obj.description;
  if (rawDesc !== undefined && rawDesc !== null && typeof rawDesc !== 'string') return null;
  const description = typeof rawDesc === 'string' ? rawDesc.trim() : '';
  if (description.length > MAX_DESCRIPTION) return null;
  const seasonLabel = parseSeasonLabel(obj.seasonLabel);
  if (seasonLabel === null) return null;
  if (!isLocalDate(obj.startsOn) || !isLocalDate(obj.endsOn)) return null;
  if (obj.endsOn < obj.startsOn) return null;
  if (!isIntBetween(obj.targetCount, 1, MAX_CHALLENGE_TARGET)) return null;
  const bonusCents = obj.bonusCents === undefined ? 0 : obj.bonusCents;
  if (!isIntBetween(bonusCents, 0, MAX_ACHIEVEMENT_BONUS_CENTS)) return null;
  const icon = parseOptionalIcon(obj.icon);
  if (icon === undefined) return null;
  const rawChoreIds = obj.choreIds === undefined ? [] : obj.choreIds;
  if (!Array.isArray(rawChoreIds) || rawChoreIds.length > MAX_CHALLENGE_CHORES) return null;
  if (!rawChoreIds.every((id) => typeof id === 'number' && Number.isInteger(id) && id >= 1)) {
    return null;
  }
  return {
    title,
    profileTitle,
    description,
    seasonLabel,
    startsOn: obj.startsOn,
    endsOn: obj.endsOn,
    targetCount: obj.targetCount,
    bonusCents,
    icon,
    choreIds: [...new Set(rawChoreIds as number[])],
  };
}

/** Signed-in kid's own achievements & claim routes mounted at `/api/me`. */
export function createMeAchievementRoutes(): Hono<AppContext> {
  const me = new Hono<AppContext>();

  me.get('/achievements', async (c) => {
    const actor = c.get('actor');
    const now = nowSeconds();
    if (actor.role !== 'kid') {
      const today = localDate(new Date(now * 1000));
      return c.json({
        today,
        currentWeekStart: today,
        currentWeekEnd: today,
        habits: [],
        monthlyHabits: [],
        badges: [],
        challenges: [],
        readyToClaimCount: 0,
        readyToClaimCents: 0,
        totalEarnedCount: 0,
        totalEarnedBonusCents: 0,
      });
    }
    return c.json(await getKidAchievementsSummary(c.env.DB, actor.id, now));
  });

  me.post('/achievements/claim-habit-week', async (c) => {
    const actor = c.get('actor');
    const body = parseClaimHabitWeekBody(await c.req.json().catch(() => null));
    if (!body) return c.json({ error: 'invalid_input' }, 400);
    if (actor.role !== 'kid') return c.json({ error: 'not_found' }, 404);
    return handleClaimHabitWeek(c, {
      kidId: actor.id,
      actorId: actor.id,
      templateId: body.templateId,
      weekStart: body.weekStart,
    });
  });

  me.post('/achievements/claim-habit-month', async (c) => {
    const actor = c.get('actor');
    const body = parseClaimHabitMonthBody(await c.req.json().catch(() => null));
    if (!body) return c.json({ error: 'invalid_input' }, 400);
    if (actor.role !== 'kid') return c.json({ error: 'not_found' }, 404);
    return handleClaimHabitMonth(c, {
      kidId: actor.id,
      actorId: actor.id,
      templateId: body.templateId,
      monthKey: body.monthKey,
    });
  });

  me.post('/achievements/claim-badge/:badgeId', async (c) => {
    const actor = c.get('actor');
    const badgeId = Number(c.req.param('badgeId'));
    if (!Number.isInteger(badgeId) || badgeId <= 0) return c.json({ error: 'invalid_input' }, 400);
    if (actor.role !== 'kid') return c.json({ error: 'not_found' }, 404);
    return handleClaimChoreBadge(c, {
      kidId: actor.id,
      actorId: actor.id,
      badgeId,
    });
  });

  me.post('/achievements/claim-challenge/:challengeId', async (c) => {
    const actor = c.get('actor');
    const challengeId = Number(c.req.param('challengeId'));
    if (!Number.isInteger(challengeId) || challengeId <= 0) {
      return c.json({ error: 'invalid_input' }, 400);
    }
    if (actor.role !== 'kid') return c.json({ error: 'not_found' }, 404);
    return handleClaimCountdownChallenge(c, {
      kidId: actor.id,
      actorId: actor.id,
      challengeId,
    });
  });

  return me;
}

export function createAdminAchievementRoutes(): Hono<AppContext> {
  const routes = new Hono<AppContext>();

  // --- Per-chore achievement badges CRUD ---

  routes.get('/chore-badges', async (c) => {
    const includeArchived = c.req.query('includeArchived') === '1';
    const badges = await listChoreBadges(c.env.DB, includeArchived);
    return c.json({ badges });
  });

  // Creates either a single badge or a multi-tier ladder (`tiers: [...]`) for one chore template.
  // startsOn defaults to today, may be set to a future date to queue an upcoming season, or may be
  // backdated to align a mid-season badge ladder with the rest of the season. endsOn is optional.
  routes.post('/chore-badges', async (c) => {
    const body = asObject(await c.req.json().catch(() => null));
    if (!body) return c.json({ error: 'invalid_input' }, 400);
    const templateId = body.templateId;
    if (typeof templateId !== 'number' || !Number.isInteger(templateId) || templateId < 1) {
      return c.json({ error: 'invalid_input' }, 400);
    }
    const metric = parseMetric(body.metric);
    if (!metric) return c.json({ error: 'invalid_input' }, 400);
    const baseIcon = parseOptionalIcon(body.icon);
    if (baseIcon === undefined) return c.json({ error: 'invalid_input' }, 400);
    const seasonLabel = parseSeasonLabel(body.seasonLabel);
    if (seasonLabel === null) return c.json({ error: 'invalid_input' }, 400);

    const now = nowSeconds();
    const today = localDate(new Date(now * 1000));
    const rawStartsOn = parseOptionalDate(body.startsOn);
    if (rawStartsOn === undefined) return c.json({ error: 'invalid_input' }, 400);
    const startsOn = rawStartsOn ?? today;

    const endsOn = parseOptionalDate(body.endsOn);
    if (endsOn === undefined) return c.json({ error: 'invalid_input' }, 400);
    if (endsOn !== null && endsOn < startsOn) return c.json({ error: 'invalid_input' }, 400);

    const template = await getChoreTemplate(c.env.DB, templateId);
    if (!template || template.archived) return c.json({ error: 'invalid_chore' }, 400);
    if (metric === 'weekly_streak' && template.weeklyTargetDays === null) {
      return c.json({ error: 'weekly_goal_required' }, 400);
    }
    const qualifyingTiers = parseBadgeQualifyingTiers(body.qualifyingTiers, template.tiers);
    if (qualifyingTiers === undefined) return c.json({ error: 'invalid_input' }, 400);

    const tiers: ParsedTier[] = [];
    if ('tiers' in body) {
      if (
        !Array.isArray(body.tiers) ||
        body.tiers.length < 1 ||
        body.tiers.length > MAX_TIERS_PER_CREATE
      ) {
        return c.json({ error: 'invalid_input' }, 400);
      }
      for (const rawTier of body.tiers) {
        const parsed = parseTier(rawTier, baseIcon);
        if (!parsed) return c.json({ error: 'invalid_input' }, 400);
        tiers.push(parsed);
      }
    } else {
      const parsed = parseTier(body, baseIcon);
      if (!parsed) return c.json({ error: 'invalid_input' }, 400);
      tiers.push(parsed);
    }

    const ids = await createChoreBadges(
      c.env.DB,
      tiers.map((t) => ({
        templateId,
        title: t.title,
        profileTitle: t.profileTitle,
        description: t.description,
        seasonLabel,
        metric,
        threshold: t.threshold,
        bonusCents: t.bonusCents,
        icon: t.icon,
        qualifyingTiers,
        startsOn,
        endsOn,
        now,
      })),
    );
    const all = await listChoreBadges(c.env.DB, true);
    const created = all.filter((b) => ids.includes(b.id));
    return c.json({ badges: created, badge: created[0] ?? null }, 201);
  });

  routes.put('/chore-badges/:id', async (c) => {
    const id = parseId(c.req.param('id'));
    if (id === null) return c.json({ error: 'invalid_input' }, 400);
    const current = await getChoreBadge(c.env.DB, id);
    if (!current) return c.json({ error: 'not_found' }, 404);

    const body = asObject(await c.req.json().catch(() => null));
    if (!body) return c.json({ error: 'invalid_input' }, 400);
    const metric = 'metric' in body ? parseMetric(body.metric) : current.metric;
    if (!metric) return c.json({ error: 'invalid_input' }, 400);
    if (metric === 'weekly_streak' && current.choreWeeklyTargetDays === null) {
      return c.json({ error: 'weekly_goal_required' }, 400);
    }
    const seasonLabel =
      'seasonLabel' in body ? parseSeasonLabel(body.seasonLabel) : current.seasonLabel;
    if (seasonLabel === null) return c.json({ error: 'invalid_input' }, 400);
    const rawStartsOn = 'startsOn' in body ? parseOptionalDate(body.startsOn) : current.startsOn;
    if (!rawStartsOn) return c.json({ error: 'invalid_input' }, 400);
    const endsOn = 'endsOn' in body ? parseOptionalDate(body.endsOn) : current.endsOn;
    if (endsOn === undefined) return c.json({ error: 'invalid_input' }, 400);
    if (endsOn !== null && endsOn < rawStartsOn) return c.json({ error: 'invalid_input' }, 400);

    const parsed = parseTier(
      {
        title: 'title' in body ? body.title : current.title,
        profileTitle: 'profileTitle' in body ? body.profileTitle : current.profileTitle,
        description: 'description' in body ? body.description : current.description,
        threshold: 'threshold' in body ? body.threshold : current.threshold,
        bonusCents: 'bonusCents' in body ? body.bonusCents : current.bonusCents,
        icon: 'icon' in body ? body.icon : current.icon,
      },
      current.icon,
    );
    if (!parsed) return c.json({ error: 'invalid_input' }, 400);
    const archived = 'archived' in body ? body.archived : current.archived;
    if (typeof archived !== 'boolean') return c.json({ error: 'invalid_input' }, 400);
    const qualifyingTiers =
      'qualifyingTiers' in body
        ? parseBadgeQualifyingTiers(body.qualifyingTiers, current.choreTiers)
        : current.qualifyingTiers;
    if (qualifyingTiers === undefined) return c.json({ error: 'invalid_input' }, 400);

    await updateChoreBadge(c.env.DB, id, {
      title: parsed.title,
      profileTitle: parsed.profileTitle,
      description: parsed.description,
      seasonLabel,
      metric,
      threshold: parsed.threshold,
      bonusCents: parsed.bonusCents,
      icon: parsed.icon,
      qualifyingTiers,
      startsOn: rawStartsOn,
      endsOn,
      archived,
    });
    return c.json({ badge: await getChoreBadge(c.env.DB, id) });
  });

  routes.post('/chore-badges/:id/archive', async (c) => {
    const id = parseId(c.req.param('id'));
    if (id === null) return c.json({ error: 'invalid_input' }, 400);
    const ok = await archiveChoreBadge(c.env.DB, id);
    if (!ok) return c.json({ error: 'not_found' }, 404);
    return c.json({ ok: true });
  });

  // --- Reusable Countdown Challenges CRUD ---

  routes.get('/challenges', async (c) => {
    const includeArchived = c.req.query('includeArchived') === '1';
    const challenges = await listCountdownChallenges(c.env.DB, includeArchived);
    return c.json({ challenges });
  });

  routes.post('/challenges', async (c) => {
    const parsed = parseChallengeBody(await c.req.json().catch(() => null));
    if (!parsed) return c.json({ error: 'invalid_input' }, 400);
    if (parsed.choreIds.length > 0) {
      const activeIds = new Set((await listChoreTemplates(c.env.DB, false)).map((t) => t.id));
      if (!parsed.choreIds.every((id) => activeIds.has(id))) {
        return c.json({ error: 'invalid_chore' }, 400);
      }
    }
    const id = await createCountdownChallenge(c.env.DB, { ...parsed, now: nowSeconds() });
    return c.json({ challenge: await getCountdownChallenge(c.env.DB, id) }, 201);
  });

  routes.put('/challenges/:id', async (c) => {
    const id = parseId(c.req.param('id'));
    if (id === null) return c.json({ error: 'invalid_input' }, 400);
    const current = await getCountdownChallenge(c.env.DB, id);
    if (!current) return c.json({ error: 'not_found' }, 404);
    const raw = asObject(await c.req.json().catch(() => null));
    if (!raw) return c.json({ error: 'invalid_input' }, 400);
    const parsed = parseChallengeBody({
      title: 'title' in raw ? raw.title : current.title,
      profileTitle: 'profileTitle' in raw ? raw.profileTitle : current.profileTitle,
      description: 'description' in raw ? raw.description : current.description,
      seasonLabel: 'seasonLabel' in raw ? raw.seasonLabel : current.seasonLabel,
      startsOn: 'startsOn' in raw ? raw.startsOn : current.startsOn,
      endsOn: 'endsOn' in raw ? raw.endsOn : current.endsOn,
      targetCount: 'targetCount' in raw ? raw.targetCount : current.targetCount,
      bonusCents: 'bonusCents' in raw ? raw.bonusCents : current.bonusCents,
      icon: 'icon' in raw ? raw.icon : current.icon,
      choreIds: 'choreIds' in raw ? raw.choreIds : current.choreIds,
    });
    if (!parsed) return c.json({ error: 'invalid_input' }, 400);
    const archived = 'archived' in raw ? raw.archived : current.archived;
    if (typeof archived !== 'boolean') return c.json({ error: 'invalid_input' }, 400);
    if (parsed.choreIds.length > 0) {
      const validIds = new Set((await listChoreTemplates(c.env.DB, true)).map((t) => t.id));
      if (!parsed.choreIds.every((cid) => validIds.has(cid))) {
        return c.json({ error: 'invalid_chore' }, 400);
      }
    }
    await updateCountdownChallenge(c.env.DB, id, { ...parsed, archived });
    return c.json({ challenge: await getCountdownChallenge(c.env.DB, id) });
  });

  routes.post('/challenges/:id/archive', async (c) => {
    const id = parseId(c.req.param('id'));
    if (id === null) return c.json({ error: 'invalid_input' }, 400);
    const ok = await archiveCountdownChallenge(c.env.DB, id);
    if (!ok) return c.json({ error: 'not_found' }, 404);
    return c.json({ ok: true });
  });

  // --- Parent Insights: Habits & badges tab ---

  routes.get('/insights/achievements', async (c) => {
    return c.json(await getParentAchievementsInsights(c.env.DB, nowSeconds()));
  });

  // --- Parent View-as-kid twin routes (ADR 0022) ---

  routes.get('/kids/:id/achievements', async (c) => {
    const kidId = parseId(c.req.param('id'));
    if (kidId === null) return c.json({ error: 'invalid_input' }, 400);
    if (!(await findActiveKidIds(c.env.DB, [kidId])).has(kidId)) {
      return c.json({ error: 'not_found' }, 404);
    }
    return c.json(await getKidAchievementsSummary(c.env.DB, kidId, nowSeconds()));
  });

  routes.post('/kids/:id/achievements/claim-habit-week', async (c) => {
    const kidId = parseId(c.req.param('id'));
    const body = parseClaimHabitWeekBody(await c.req.json().catch(() => null));
    if (kidId === null || !body) return c.json({ error: 'invalid_input' }, 400);
    if (!(await findActiveKidIds(c.env.DB, [kidId])).has(kidId)) {
      return c.json({ error: 'not_found' }, 404);
    }
    return handleClaimHabitWeek(c, {
      kidId,
      actorId: c.get('actor').id,
      templateId: body.templateId,
      weekStart: body.weekStart,
    });
  });

  routes.post('/kids/:id/achievements/claim-habit-month', async (c) => {
    const kidId = parseId(c.req.param('id'));
    const body = parseClaimHabitMonthBody(await c.req.json().catch(() => null));
    if (kidId === null || !body) return c.json({ error: 'invalid_input' }, 400);
    if (!(await findActiveKidIds(c.env.DB, [kidId])).has(kidId)) {
      return c.json({ error: 'not_found' }, 404);
    }
    return handleClaimHabitMonth(c, {
      kidId,
      actorId: c.get('actor').id,
      templateId: body.templateId,
      monthKey: body.monthKey,
    });
  });

  routes.post('/kids/:id/achievements/claim-badge/:badgeId', async (c) => {
    const kidId = parseId(c.req.param('id'));
    const badgeId = parseId(c.req.param('badgeId'));
    if (kidId === null || badgeId === null) return c.json({ error: 'invalid_input' }, 400);
    if (!(await findActiveKidIds(c.env.DB, [kidId])).has(kidId)) {
      return c.json({ error: 'not_found' }, 404);
    }
    return handleClaimChoreBadge(c, {
      kidId,
      actorId: c.get('actor').id,
      badgeId,
    });
  });

  routes.post('/kids/:id/achievements/claim-challenge/:challengeId', async (c) => {
    const kidId = parseId(c.req.param('id'));
    const challengeId = parseId(c.req.param('challengeId'));
    if (kidId === null || challengeId === null) return c.json({ error: 'invalid_input' }, 400);
    if (!(await findActiveKidIds(c.env.DB, [kidId])).has(kidId)) {
      return c.json({ error: 'not_found' }, 404);
    }
    return handleClaimCountdownChallenge(c, {
      kidId,
      actorId: c.get('actor').id,
      challengeId,
    });
  });

  return routes;
}
