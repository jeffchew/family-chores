// Insights routes (ADR 0022, ADR 0031, ADR 0034): the kid's own `/api/me/insights*` and the
// parent's `/api/admin/insights/*` plus View-as-kid twins `/api/admin/kids/:id/insights*`.
// Permanent.
import { Hono } from 'hono';
import type { AppContext } from '../bindings';
import {
  getKidInsights,
  getKidInvestmentInsights,
  getParentInsightsOverview,
  getParentInvestmentInsights,
  type KidInsightsRange,
  type ParentInsightsRange,
} from '../repositories/insights';
import { findActiveKidIds } from '../repositories/users';
import { parseId } from './helpers';

const PARENT_RANGES: readonly ParentInsightsRange[] = ['1', 'yesterday', '7', '30', '90', 'all'];
const KID_RANGES: readonly KidInsightsRange[] = ['7', '30', '90'];

function parseParentRange(raw: string | undefined): ParentInsightsRange | null {
  if (raw === undefined || raw === '') return '30';
  return (PARENT_RANGES as readonly string[]).includes(raw) ? (raw as ParentInsightsRange) : null;
}

function parseKidInsightsRange(raw: string | undefined): KidInsightsRange | null {
  if (raw === undefined || raw === '') return '30';
  return (KID_RANGES as readonly string[]).includes(raw) ? (raw as KidInsightsRange) : null;
}

/** Signed-in kid's own personal Insights routes mounted at `/api/me`. */
export function createMeInsightsRoutes(): Hono<AppContext> {
  const me = new Hono<AppContext>();

  // My personal progress insights (ADR 0031). Scoped strictly to the signed-in session (ADR 0003).
  me.get('/insights', async (c) => {
    const range = parseKidInsightsRange(c.req.query('days'));
    if (!range) return c.json({ error: 'invalid_input' }, 400);
    return c.json(await getKidInsights(c.env.DB, c.get('actor').id, { range }));
  });

  // My personal Investments insights tab (ADR 0034): active vaults, duration breakdown, past vaults.
  me.get('/insights/investments', async (c) => {
    return c.json(await getKidInvestmentInsights(c.env.DB, c.get('actor').id));
  });

  return me;
}

/** Parent Insights and View-as-kid Insights routes mounted at `/api/admin`. */
export function createAdminInsightsRoutes(): Hono<AppContext> {
  const routes = new Hono<AppContext>();

  routes.get('/insights/overview', async (c) => {
    const range = parseParentRange(c.req.query('days'));
    const rawKid = c.req.query('kidId');
    let kidId: number | undefined;
    if (rawKid !== undefined && rawKid !== '') {
      const parsed = parseId(rawKid);
      if (parsed === null) return c.json({ error: 'invalid_input' }, 400);
      kidId = parsed;
    }
    if (!range) return c.json({ error: 'invalid_input' }, 400);

    const overview = await getParentInsightsOverview(c.env.DB, { range, kidId });
    return c.json(overview);
  });

  routes.get('/insights/investments', async (c) => {
    const rawKid = c.req.query('kidId');
    let kidId: number | undefined;
    if (rawKid !== undefined && rawKid !== '') {
      const parsed = parseId(rawKid);
      if (parsed === null) return c.json({ error: 'invalid_input' }, 400);
      kidId = parsed;
    }
    return c.json(await getParentInvestmentInsights(c.env.DB, { kidId }));
  });

  routes.get('/kids/:id/insights', async (c) => {
    const kidId = parseId(c.req.param('id'));
    const range = parseKidInsightsRange(c.req.query('days'));
    if (kidId === null || !range) return c.json({ error: 'invalid_input' }, 400);
    if (!(await findActiveKidIds(c.env.DB, [kidId])).has(kidId)) {
      return c.json({ error: 'not_found' }, 404);
    }
    const insights = await getKidInsights(c.env.DB, kidId, { range });
    return c.json(insights);
  });

  routes.get('/kids/:id/insights/investments', async (c) => {
    const kidId = parseId(c.req.param('id'));
    if (kidId === null) return c.json({ error: 'invalid_input' }, 400);
    if (!(await findActiveKidIds(c.env.DB, [kidId])).has(kidId)) {
      return c.json({ error: 'not_found' }, 404);
    }
    return c.json(await getKidInvestmentInsights(c.env.DB, kidId));
  });

  return routes;
}
