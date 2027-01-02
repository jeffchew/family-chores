// Parent-only History & Ledger routes: /api/admin/activity and /api/admin/ledger (spec 5.8,
// ADR 0005). Permanent.
//
// Why under /api/admin: automatically protected by setApiSecurityHeaders, requireSameOrigin,
// requireSession, and requireRole('parent') (ADR 0003), and verified by
// tests/worker/auth/authorization-matrix.test.ts.
import { Hono } from 'hono';
import type { AppContext } from '../bindings';
import {
  getParentActivity,
  getParentLedger,
  type ActivityStatus,
  type HistoryKind,
  type HistoryRange,
} from '../repositories/history';
import { parseId } from './helpers';

const RANGES: readonly HistoryRange[] = ['1', 'yesterday', '7', '30', '90', 'all'];
const KINDS: readonly HistoryKind[] = [
  'all',
  'chore',
  'reward',
  'adjustment',
  'transfer',
  'bonus',
  'investment',
];
const STATUSES: readonly ActivityStatus[] = ['all', 'pending', 'approved', 'rejected'];
const MAX_QUERY_LEN = 100;
const DEFAULT_LIMIT = 20;
const MAX_LIMIT = 100;
const MAX_OFFSET = 100_000;

function parseRange(raw: string | undefined): HistoryRange | null {
  if (raw === undefined || raw === '') return '30';
  return (RANGES as readonly string[]).includes(raw) ? (raw as HistoryRange) : null;
}

function parseKind(raw: string | undefined): HistoryKind | null {
  if (raw === undefined || raw === '') return 'all';
  return (KINDS as readonly string[]).includes(raw) ? (raw as HistoryKind) : null;
}

function parseStatus(raw: string | undefined): ActivityStatus | null {
  if (raw === undefined || raw === '') return 'all';
  return (STATUSES as readonly string[]).includes(raw) ? (raw as ActivityStatus) : null;
}

function parseIntParam(
  raw: string | undefined,
  fallback: number,
  min: number,
  max: number,
): number | null {
  if (raw === undefined || raw === '') return fallback;
  if (!/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n >= min && n <= max ? n : null;
}

function parseCommonQuery(query: (key: string) => string | undefined): {
  range: HistoryRange;
  kidId?: number;
  kind: HistoryKind;
  q: string;
  limit: number;
  offset: number;
} | null {
  const range = parseRange(query('days'));
  const kind = parseKind(query('kind'));
  const limit = parseIntParam(query('limit'), DEFAULT_LIMIT, 1, MAX_LIMIT);
  const offset = parseIntParam(query('offset'), 0, 0, MAX_OFFSET);
  if (!range || !kind || limit === null || offset === null) return null;

  let kidId: number | undefined;
  const rawKid = query('kidId');
  if (rawKid !== undefined && rawKid !== '') {
    const parsed = parseId(rawKid);
    if (parsed === null) return null;
    kidId = parsed;
  }

  const rawQ = query('q') ?? '';
  if (rawQ.length > MAX_QUERY_LEN) return null;

  return { range, kidId, kind, q: rawQ.trim(), limit, offset };
}

/** Builds parent History & Ledger routes. Mounted at /api/admin. */
export function createAdminHistoryRoutes(): Hono<AppContext> {
  const routes = new Hono<AppContext>();

  // Unified household activity feed (chores, rewards, adjustments, transfers, bonus requests),
  // including pending and rejected items, filterable by kid, timeframe, kind, status, and search.
  routes.get('/activity', async (c) => {
    const common = parseCommonQuery((k) => c.req.query(k));
    const status = parseStatus(c.req.query('status'));
    // `basis=chore_day` matches chores by the day they are for, not when they were sent.
    const basis = c.req.query('basis');
    if (!common || !status || (basis !== undefined && basis !== '' && basis !== 'chore_day')) {
      return c.json({ error: 'invalid_input' }, 400);
    }

    const result = await getParentActivity(c.env.DB, {
      ...common,
      status,
      choreDay: basis === 'chore_day',
    });
    return c.json(result);
  });

  // Settled money audit log backed directly by `point_ledger`, with exact running balance when
  // filtered to a single kid.
  routes.get('/ledger', async (c) => {
    const common = parseCommonQuery((k) => c.req.query(k));
    if (!common) return c.json({ error: 'invalid_input' }, 400);

    const result = await getParentLedger(c.env.DB, common);
    return c.json(result);
  });

  return routes;
}
