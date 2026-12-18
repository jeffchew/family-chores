// Parent-only Insights routes: /api/admin/insights/* and View-as-kid twin
// /api/admin/kids/:kidId/insights (ADR 0022, ADR 0031). Permanent.
//
// Why under /api/admin: automatically protected by requireSameOrigin, setApiSecurityHeaders,
// requireSession, and requireRole('parent') (ADR 0003), and verified by
// tests/authorization-matrix.test.ts.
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
import { parseId } from './adminChores';

const PARENT_RANGES: readonly ParentInsightsRange[] = ['1', 'yesterday', '7', '30', '90', 'all'];
const KID_RANGES: readonly KidInsightsRange[] = ['7', '30', '90'];

function parseParentRange(raw: string | undefined): ParentInsightsRange | null {
  if (raw === undefined || raw === '') return '30';
  return (PARENT_RANGES as readonly string[]).includes(raw) ? (raw as ParentInsightsRange) : null;
}

export function parseKidInsightsRange(raw: string | undefined): KidInsightsRange | null {
  if (raw === undefined || raw === '') return '30';
  return (KID_RANGES as readonly string[]).includes(raw) ? (raw as KidInsightsRange) : null;
}

export function createAdminInsightsRoutes(): Hono<AppContext> {
  const routes = new Hono<AppContext>();

  // Parent Chores & money insights overview (all active kids or filtered to one kid).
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

  // Parent Investments insights tab (ADR 0034): active vaults, pending bonus liability,
  // follow-through rate, duration breakdown, and spendable vs. investing split.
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

  // View-as-kid preview twin for GET /api/me/insights (ADR 0022).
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

  // View-as-kid preview twin for GET /api/me/insights/investments (ADR 0022, ADR 0034).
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
