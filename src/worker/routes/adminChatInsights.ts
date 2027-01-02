// Parent-only Chat insights routes: /api/admin/chat-insights/* (ADR 0030). Permanent.
//
// Why under /api/admin: mounted behind `requireSameOrigin`, `setApiSecurityHeaders`,
// `requireSession`, and `requireRole('parent')` automatically (ADR 0003), and verified by
// `tests/authorization-matrix.test.ts` so kids can never read chat logs or summaries.
import { Hono } from 'hono';
import type { AppContext } from '../bindings';
import { summarizeKidChatThemes } from '../services/gemini';
import {
  CHAT_TOPICS,
  getChatInsightsSummary,
  listKidChatLogs,
  listPromptsForDigest,
  pruneKidChatLogs,
  type ChatInsightsRange,
  type ChatTopic,
} from '../repositories/chatLogs';
import type { Fetcher } from './androidRelease';

const VALID_RANGES: readonly ChatInsightsRange[] = ['7', '30', '90', 'all'];

function parseRange(raw: string | undefined): ChatInsightsRange | null {
  if (raw === undefined || raw === '') return '30';
  return (VALID_RANGES as readonly string[]).includes(raw) ? (raw as ChatInsightsRange) : null;
}

function parseOptionalPositiveInt(raw: string | undefined): number | null | undefined {
  if (raw === undefined || raw === '') return undefined;
  if (!/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n >= 1 ? n : null;
}

function parseOptionalNonNegInt(raw: string | undefined): number | null | undefined {
  if (raw === undefined || raw === '') return undefined;
  if (!/^\d+$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

function parseOptionalTopic(raw: string | undefined): ChatTopic | null | undefined {
  if (raw === undefined || raw === '') return undefined;
  return (CHAT_TOPICS as readonly string[]).includes(raw) ? (raw as ChatTopic) : null;
}

function describeRange(range: ChatInsightsRange): string {
  switch (range) {
    case '7':
      return 'Last 7 days';
    case '30':
      return 'Last 30 days';
    case '90':
      return 'Last 90 days';
    case 'all':
      return 'All time';
  }
}

export function createAdminChatInsightsRoutes(fetcher?: Fetcher): Hono<AppContext> {
  const routes = new Hono<AppContext>();

  // Dashboard metrics and visualization datasets (per kid, daily/weekly bars, topics, 7x4 heatmap).
  routes.get('/chat-insights/summary', async (c) => {
    const range = parseRange(c.req.query('days'));
    const kidId = parseOptionalPositiveInt(c.req.query('kidId'));
    if (!range || kidId === null) return c.json({ error: 'invalid_input' }, 400);

    const summary = await getChatInsightsSummary(c.env.DB, { range, kidId });
    return c.json(summary);
  });

  // Paginated kid question & reply log with optional kid and topic filters.
  routes.get('/chat-insights/logs', async (c) => {
    const range = parseRange(c.req.query('days'));
    const kidId = parseOptionalPositiveInt(c.req.query('kidId'));
    const topic = parseOptionalTopic(c.req.query('topic'));
    const limit = parseOptionalPositiveInt(c.req.query('limit'));
    const offset = parseOptionalNonNegInt(c.req.query('offset'));
    if (!range || kidId === null || topic === null || limit === null || offset === null) {
      return c.json({ error: 'invalid_input' }, 400);
    }

    const result = await listKidChatLogs(c.env.DB, { range, kidId, topic, limit, offset });
    return c.json(result);
  });

  // On-demand Gemini theme summary for the selected window (and optional kid).
  routes.post('/chat-insights/digest', async (c) => {
    const raw: unknown = await c.req.json().catch(() => null);
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
      return c.json({ error: 'invalid_input' }, 400);
    }
    const body = raw as Record<string, unknown>;
    const rawDays = body.days === undefined ? undefined : String(body.days);
    const range = parseRange(rawDays);
    if (!range) return c.json({ error: 'invalid_input' }, 400);

    let kidId: number | undefined;
    if (body.kidId !== undefined && body.kidId !== null) {
      if (typeof body.kidId !== 'number' || !Number.isInteger(body.kidId) || body.kidId < 1) {
        return c.json({ error: 'invalid_input' }, 400);
      }
      kidId = body.kidId;
    }

    const { prompts, truncated } = await listPromptsForDigest(c.env.DB, { range, kidId });
    if (prompts.length === 0) {
      return c.json({
        summary: 'No kid chat questions were recorded in this timeframe yet.',
        promptCount: 0,
        truncated: false,
      });
    }

    const apiKey = c.env.GEMINI_API_KEY?.trim();
    if (!apiKey) return c.json({ error: 'chat_unavailable' }, 503);

    const result = await summarizeKidChatThemes({
      apiKey,
      windowLabel: describeRange(range),
      prompts,
      fetcher,
    });
    if (!result.ok) {
      if (result.reason === 'rate_limited') {
        return c.json({ error: 'chat_rate_limited' }, 429);
      }
      return c.json({ error: 'chat_failed' }, 502);
    }

    return c.json({
      summary: result.summary,
      promptCount: prompts.length,
      truncated,
    });
  });

  // Parent cleanup: prune kid chat logs older than N days (0 deletes all logs).
  routes.delete('/chat-insights/logs', async (c) => {
    const rawDays = c.req.query('olderThanDays');
    const olderThanDays = parseOptionalNonNegInt(rawDays ?? '90');
    if (olderThanDays === null || olderThanDays === undefined || olderThanDays > 3650) {
      return c.json({ error: 'invalid_input' }, 400);
    }

    const deleted = await pruneKidChatLogs(c.env.DB, { olderThanDays });
    return c.json({ deleted });
  });

  return routes;
}
