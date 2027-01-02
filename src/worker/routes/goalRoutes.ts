// Routes for kid savings goals (ADR 0041): the kid's own /api/me/goal* and the parent's View-as-kid
// twins /api/admin/kids/:id/goal*. Permanent.
//
// Why one file: the two sets of routes follow identical rules (ADR 0022) and share every handler
// in goalInput.ts. They differ only in where the kid id comes from (the session, or the URL) and
// who is recorded as the actor. The routes are mounted in src/worker/index.ts behind the same
// guards as the rest of /api/me and /api/admin, so the authorization matrix test covers them.
import { Hono } from 'hono';
import type { AppContext } from '../bindings';
import { nowSeconds } from '../middleware';
import { localDate } from '../domain/recurrence';
import { getKidGoalPayload, type KidGoalPayload } from '../repositories/goals';
import { getGoalNudge } from '../repositories/goalNudge';
import { findActiveKidIds } from '../repositories/users';
import { parseId } from './adminChores';
import {
  goalToday,
  handleCancelGoal,
  handleCompleteGoal,
  handleCreateGoal,
  handleUpdateGoal,
  parseCreateGoalBody,
  parsePatchGoalBody,
} from './validation/goalInput';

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

/** The signed-in kid's own goal: /api/me/goal*. Always scoped to the session (ADR 0003). */
export function createMeGoalRoutes(): Hono<AppContext> {
  const me = new Hono<AppContext>();

  // My active goal, what counts toward it, and my last few finished goals.
  me.get('/goal', async (c) => {
    const actor = c.get('actor');
    if (actor.role !== 'kid') return c.json(emptyGoalPayload());
    return c.json(
      await getKidGoalPayload(c.env.DB, actor.id, new Date(), { suggestForNewGoal: true }),
    );
  });

  // The weekly card on my Home (ADR 0041 section 5a). Read-only. A parent has no goal, so gets none.
  me.get('/goal/nudge', async (c) => {
    const actor = c.get('actor');
    if (actor.role !== 'kid') return c.json({ state: 'none' });
    return c.json(await getGoalNudge(c.env.DB, actor.id));
  });

  // Set my goal. Online only (spec section 6).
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
