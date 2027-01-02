// Routes for kid savings goals (ADR 0041): the kid's own `/api/me/goal*` and the parent's
// View-as-kid twins `/api/admin/kids/:id/goal*`. Permanent.
//
// Why one file: both route groups follow identical rules (ADR 0022), differing only in where
// `kidId` comes from (session vs. URL parameter) while `actorId` is always the signed-in person so
// `created_by` and `resolved_by` record whether the kid or a parent acted.
import { Hono, type Context } from 'hono';
import type { AppContext } from '../bindings';
import { nowSeconds } from '../domain/clock';
import {
  MAX_GOAL_CENTS,
  MAX_GOAL_DAYS,
  MAX_GOAL_TITLE,
  MIN_AMOUNT_GOAL_CENTS,
} from '../domain/goals';
import { addDays, isLocalDate, localDate } from '../domain/recurrence';
import { getGoalNudge } from '../repositories/goalNudge';
import {
  cancelGoal,
  completeGoal,
  createGoal,
  getKidGoalPayload,
  updateGoal,
  type KidGoalPayload,
  type ResolveGoalResult,
} from '../repositories/goals';
import { findActiveKidIds } from '../repositories/users';
import { parseId } from './helpers';

type ParsedCreateGoalBody =
  | {
      kind: 'amount';
      title: string | null;
      targetCents: number;
      targetDate: string;
      clientId: string;
    }
  | { kind: 'reward'; rewardId: number; targetDate: string; clientId: string };

interface ParsedPatchGoalBody {
  title?: string;
  targetCents?: number;
  targetDate?: string;
}

// Titles are short plain text. Control characters (tabs, newlines, escapes) are refused.
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

function parseTitle(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const title = value.trim();
  if (title.length < 1 || title.length > MAX_GOAL_TITLE || CONTROL_CHARS.test(title)) return null;
  return title;
}

// A target date is a real calendar date from tomorrow to MAX_GOAL_DAYS days out.
function parseTargetDate(value: unknown, today: string): string | null {
  if (!isLocalDate(value)) return null;
  if (value < addDays(today, 1) || value > addDays(today, MAX_GOAL_DAYS)) return null;
  return value;
}

function parseTargetCents(value: unknown): number | null {
  return typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= MIN_AMOUNT_GOAL_CENTS &&
    value <= MAX_GOAL_CENTS
    ? value
    : null;
}

function parseCreateGoalBody(raw: unknown, today: string): ParsedCreateGoalBody | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const input = raw as Record<string, unknown>;
  const clientId = typeof input.clientId === 'string' ? input.clientId.trim() : '';
  if (clientId.length < 8 || clientId.length > 64) return null;
  const targetDate = parseTargetDate(input.targetDate, today);
  if (!targetDate) return null;

  if (input.kind === 'reward') {
    const rewardId = input.rewardId;
    if (typeof rewardId !== 'number' || !Number.isInteger(rewardId) || rewardId <= 0) return null;
    return { kind: 'reward', rewardId, targetDate, clientId };
  }
  if (input.kind === 'amount') {
    const targetCents = parseTargetCents(input.targetCents);
    if (targetCents === null) return null;
    // No name, or only spaces, means the default name ("Savings goal").
    let title: string | null = null;
    if (input.title !== undefined && input.title !== null) {
      if (typeof input.title !== 'string') return null;
      if (input.title.trim() !== '') {
        title = parseTitle(input.title);
        if (title === null) return null;
      }
    }
    return { kind: 'amount', title, targetCents, targetDate, clientId };
  }
  return null;
}

function parsePatchGoalBody(raw: unknown, today: string): ParsedPatchGoalBody | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const input = raw as Record<string, unknown>;
  const body: ParsedPatchGoalBody = {};
  if ('title' in input) {
    const title = parseTitle(input.title);
    if (title === null) return null;
    body.title = title;
  }
  if ('targetCents' in input) {
    const targetCents = parseTargetCents(input.targetCents);
    if (targetCents === null) return null;
    body.targetCents = targetCents;
  }
  if ('targetDate' in input) {
    const targetDate = parseTargetDate(input.targetDate, today);
    if (targetDate === null) return null;
    body.targetDate = targetDate;
  }
  return Object.keys(body).length > 0 ? body : null;
}

async function handleCreateGoal(
  c: Context<AppContext>,
  params: { kidId: number; actorId: number; body: ParsedCreateGoalBody },
): Promise<Response> {
  const now = new Date();
  const result = await createGoal(c.env.DB, {
    ...params.body,
    kidId: params.kidId,
    actorId: params.actorId,
    now,
  });
  if (result.ok) {
    return c.json({ id: result.goalId, replay: result.replay }, result.replay ? 200 : 201);
  }
  if (result.reason === 'not_found') return c.json({ error: 'not_found' }, 404);
  return c.json({ error: result.reason }, 409);
}

async function handleUpdateGoal(
  c: Context<AppContext>,
  params: { goalId: number; kidId: number; body: ParsedPatchGoalBody },
): Promise<Response> {
  const result = await updateGoal(c.env.DB, {
    goalId: params.goalId,
    kidId: params.kidId,
    ...params.body,
  });
  if (result.ok) return c.json({ ok: true });
  if (result.reason === 'not_found') return c.json({ error: 'not_found' }, 404);
  if (result.reason === 'invalid_input') return c.json({ error: 'invalid_input' }, 400);
  return c.json({ error: result.reason }, 409);
}

function resolveResponse(c: Context<AppContext>, result: ResolveGoalResult): Response {
  if (result.ok) return c.json({ ok: true });
  if (result.reason === 'not_found') return c.json({ error: 'not_found' }, 404);
  return c.json({ error: result.reason }, 409);
}

async function handleCompleteGoal(
  c: Context<AppContext>,
  params: { goalId: number; kidId: number; actorId: number },
): Promise<Response> {
  return resolveResponse(c, await completeGoal(c.env.DB, { ...params, now: new Date() }));
}

async function handleCancelGoal(
  c: Context<AppContext>,
  params: { goalId: number; kidId: number; actorId: number },
): Promise<Response> {
  return resolveResponse(c, await cancelGoal(c.env.DB, { ...params, now: new Date() }));
}

function goalToday(): string {
  return localDate(new Date());
}

// A parent has no goal of their own, so /api/me/goal answers with an empty payload (the same
// pattern as /api/me/investments).
function emptyGoalPayload(): KidGoalPayload {
  return {
    goal: null,
    savingsCents: 0,
    vaultsCents: 0,
    countedCents: 0,
    availableCents: 0,
    recent: [],
    plannerInputs: null,
    forecast: null,
    serverNow: nowSeconds(),
    today: localDate(new Date()),
  };
}

/** The signed-in kid's own goal: `/api/me/goal*`. Always scoped to the session (ADR 0003). */
export function createMeGoalRoutes(): Hono<AppContext> {
  const me = new Hono<AppContext>();

  me.get('/goal', async (c) => {
    const actor = c.get('actor');
    if (actor.role !== 'kid') return c.json(emptyGoalPayload());
    return c.json(
      await getKidGoalPayload(c.env.DB, actor.id, new Date(), { suggestForNewGoal: true }),
    );
  });

  me.get('/goal/nudge', async (c) => {
    const actor = c.get('actor');
    if (actor.role !== 'kid') return c.json({ state: 'none' });
    return c.json(await getGoalNudge(c.env.DB, actor.id));
  });

  me.post('/goal', async (c) => {
    const actor = c.get('actor');
    const body = parseCreateGoalBody(await c.req.json().catch(() => null), goalToday());
    if (!body) return c.json({ error: 'invalid_input' }, 400);
    if (actor.role !== 'kid') return c.json({ error: 'not_found' }, 404);
    return handleCreateGoal(c, { kidId: actor.id, actorId: actor.id, body });
  });

  me.patch('/goal/:id', async (c) => {
    const actor = c.get('actor');
    const id = parseId(c.req.param('id'));
    const body = parsePatchGoalBody(await c.req.json().catch(() => null), goalToday());
    if (id === null || !body) return c.json({ error: 'invalid_input' }, 400);
    if (actor.role !== 'kid') return c.json({ error: 'not_found' }, 404);
    return handleUpdateGoal(c, { goalId: id, kidId: actor.id, body });
  });

  me.post('/goal/:id/complete', async (c) => {
    const actor = c.get('actor');
    const id = parseId(c.req.param('id'));
    if (actor.role !== 'kid' || id === null) return c.json({ error: 'not_found' }, 404);
    return handleCompleteGoal(c, { goalId: id, kidId: actor.id, actorId: actor.id });
  });

  me.post('/goal/:id/cancel', async (c) => {
    const actor = c.get('actor');
    const id = parseId(c.req.param('id'));
    if (actor.role !== 'kid' || id === null) return c.json({ error: 'not_found' }, 404);
    return handleCancelGoal(c, { goalId: id, kidId: actor.id, actorId: actor.id });
  });

  return me;
}

/**
 * "View as kid" twins (ADR 0022): a parent reads and manages a kid's goal. The kid id is in the
 * URL because the caller is a parent, and the signed-in parent is recorded as the actor.
 */
export function createAdminGoalRoutes(): Hono<AppContext> {
  const admin = new Hono<AppContext>();

  admin.get('/kids/:id/goal', async (c) => {
    const id = parseId(c.req.param('id'));
    if (id === null) return c.json({ error: 'invalid_input' }, 400);
    if (!(await findActiveKidIds(c.env.DB, [id])).has(id)) {
      return c.json({ error: 'not_found' }, 404);
    }
    return c.json(await getKidGoalPayload(c.env.DB, id, new Date(), { suggestForNewGoal: true }));
  });

  admin.get('/kids/:id/goal/nudge', async (c) => {
    const id = parseId(c.req.param('id'));
    if (id === null) return c.json({ error: 'invalid_input' }, 400);
    if (!(await findActiveKidIds(c.env.DB, [id])).has(id)) {
      return c.json({ error: 'not_found' }, 404);
    }
    return c.json(await getGoalNudge(c.env.DB, id));
  });

  admin.post('/kids/:id/goal', async (c) => {
    const id = parseId(c.req.param('id'));
    const body = parseCreateGoalBody(await c.req.json().catch(() => null), goalToday());
    if (id === null || !body) return c.json({ error: 'invalid_input' }, 400);
    if (!(await findActiveKidIds(c.env.DB, [id])).has(id)) {
      return c.json({ error: 'not_found' }, 404);
    }
    return handleCreateGoal(c, { kidId: id, actorId: c.get('actor').id, body });
  });

  admin.patch('/kids/:id/goal/:goalId', async (c) => {
    const id = parseId(c.req.param('id'));
    const goalId = parseId(c.req.param('goalId'));
    const body = parsePatchGoalBody(await c.req.json().catch(() => null), goalToday());
    if (id === null || goalId === null || !body) return c.json({ error: 'invalid_input' }, 400);
    if (!(await findActiveKidIds(c.env.DB, [id])).has(id)) {
      return c.json({ error: 'not_found' }, 404);
    }
    return handleUpdateGoal(c, { goalId, kidId: id, body });
  });

  admin.post('/kids/:id/goal/:goalId/complete', async (c) => {
    const id = parseId(c.req.param('id'));
    const goalId = parseId(c.req.param('goalId'));
    if (id === null || goalId === null) return c.json({ error: 'invalid_input' }, 400);
    if (!(await findActiveKidIds(c.env.DB, [id])).has(id)) {
      return c.json({ error: 'not_found' }, 404);
    }
    return handleCompleteGoal(c, { goalId, kidId: id, actorId: c.get('actor').id });
  });

  admin.post('/kids/:id/goal/:goalId/cancel', async (c) => {
    const id = parseId(c.req.param('id'));
    const goalId = parseId(c.req.param('goalId'));
    if (id === null || goalId === null) return c.json({ error: 'invalid_input' }, 400);
    if (!(await findActiveKidIds(c.env.DB, [id])).has(id)) {
      return c.json({ error: 'not_found' }, 404);
    }
    return handleCancelGoal(c, { goalId, kidId: id, actorId: c.get('actor').id });
  });

  return admin;
}
