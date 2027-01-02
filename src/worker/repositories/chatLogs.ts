// Repository for kid chat activity logs and parent Chat insights (ADR 0030). Permanent.
//
// Why this exists: ADR 0003 keeps all SQL inside src/worker/repositories, and ADR 0002 requires
// every query on growing tables to be index-driven and row-capped. Every function here reads or
// writes `kid_chat_logs` through `kid_chat_logs_created` or `kid_chat_logs_kid_created`.
//
// Privacy boundary (ADR 0030): only kid sessions (`actor.role === 'kid'`) are ever logged here.
// Parent chats and parent "View as kid" preview chats (whose server actor is still 'parent')
// are never recorded.
import { getTimeZone, localDate } from '../domain/recurrence';
import { nyDayStartEpoch } from './chatQueries';

export const CHAT_TOPICS = [
  'chores',
  'balance',
  'rewards',
  'transfers',
  'bonuses',
  'general',
] as const;

export type ChatTopic = (typeof CHAT_TOPICS)[number];

export type ChatLogStatus = 'ok' | 'rate_limited' | 'error';

export type ChatInsightsRange = '7' | '30' | '90' | 'all';

// Hard ceilings so an open-ended range never blows the D1 free-tier read budget (ADR 0002).
const MAX_SUMMARY_ROWS = 2000;
const MAX_LOG_LIMIT = 50;
const DEFAULT_LOG_LIMIT = 25;
const MAX_DIGEST_PROMPTS = 100;

const hourFormatters = new Map<string, Intl.DateTimeFormat>();

function hourFormatterFor(tz: string): Intl.DateTimeFormat {
  let fmt = hourFormatters.get(tz);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hour: '2-digit',
      hourCycle: 'h23',
    });
    hourFormatters.set(tz, fmt);
  }
  return fmt;
}

/**
 * Extracts local household calendar date (`YYYY-MM-DD`) and 0..23 hour from a UTC Date.
 */
export function localDayAndHour(
  now: Date,
  tz: string = getTimeZone(),
): { localDay: string; localHour: number } {
  const localDay = localDate(now, tz);
  const parts = hourFormatterFor(tz).formatToParts(now);
  const rawHour = Number(parts.find((p) => p.type === 'hour')?.value ?? 0);
  const localHour = rawHour === 24 ? 0 : Math.max(0, Math.min(23, rawHour));
  return { localDay, localHour };
}

/**
 * Classifies a kid's question into one primary topic with zero extra LLM calls.
 *
 * Uses the read-only tools Gemini actually invoked as the primary signal, falling back to
 * lightweight keywords when no tool ran (for example balance questions answered straight from
 * the system prompt, or turns that hit an upstream error).
 */
export function classifyChatTopic(promptText: string, toolsUsed: readonly string[]): ChatTopic {
  const text = promptText.toLowerCase();
  const hasTool = (name: string) => toolsUsed.includes(name);

  if (hasTool('reject_off_topic')) return 'general';
  if (hasTool('query_transfers')) return 'transfers';
  if (hasTool('query_redemptions')) return 'rewards';
  if (hasTool('query_adjustments_and_bonuses')) return 'bonuses';
  if (hasTool('query_chore_completions')) return 'chores';
  if (hasTool('list_chores_and_rewards')) {
    if (
      /\b(chore|chores|task|tasks|due|assigned)\b/.test(text) &&
      !/\b(reward|shop|buy|afford)\b/.test(text)
    ) {
      return 'chores';
    }
    return 'rewards';
  }
  if (hasTool('query_ledger') || hasTool('query_investments')) return 'balance';

  if (/\b(transfer|transfers|send\s+money|sent\s+to|sibling)\b/.test(text)) return 'transfers';
  if (/\b(reward|rewards|shop|store|buy|afford|redeem|redemption|prize)\b/.test(text)) {
    return 'rewards';
  }
  if (/\b(bonus|bonuses|adjustment|adjustments|deduct|deducted)\b/.test(text)) return 'bonuses';
  if (/\b(chore|chores|task|tasks|due|completed|finish|finished|done|overdue)\b/.test(text)) {
    return 'chores';
  }
  if (
    /\b(balance|point|points|pts|money|dollar|dollars|cents|earn|earned|spend|spent|how\s+much\s+do\s+i\s+have|invest|investing|investment|investments|time\s+vault|time\s+vaults|cd|cds|mature|maturity)\b/.test(
      text,
    )
  ) {
    return 'balance';
  }

  return 'general';
}

/**
 * Counts a kid's recent chat turns across both a short burst window and a 24-hour window in one
 * indexed query on `kid_chat_logs_kid_created`, used to throttle `POST /api/me/chat`.
 */
export async function countRecentKidChatTurns(
  db: D1Database,
  kidId: number,
  sinceBurstSec: number,
  sinceDaySec: number,
): Promise<{ burstCount: number; dailyCount: number }> {
  const row = await db
    .prepare(
      `SELECT
         COALESCE(SUM(CASE WHEN created_at >= ? THEN 1 ELSE 0 END), 0) AS burst_count,
         COUNT(*) AS daily_count
       FROM kid_chat_logs
       WHERE kid_id = ? AND created_at >= ?`,
    )
    .bind(sinceBurstSec, kidId, sinceDaySec)
    .first<{ burst_count: number; daily_count: number }>();
  return {
    burstCount: row?.burst_count ?? 0,
    dailyCount: row?.daily_count ?? 0,
  };
}

export interface RecordKidChatLogInput {
  kidId: number;
  conversationId: string;
  turnIndex: number;
  promptText: string;
  replyText: string | null;
  usedStarter: boolean;
  toolsUsed: readonly string[];
  topic: ChatTopic;
  status: ChatLogStatus;
  toolRounds: number;
  latencyMs: number | null;
  now?: Date;
}

/** Inserts one kid chat turn into `kid_chat_logs`. */
export async function recordKidChatLog(
  db: D1Database,
  input: RecordKidChatLogInput,
): Promise<number> {
  const now = input.now ?? new Date();
  const createdAt = Math.floor(now.getTime() / 1000);
  const { localDay, localHour } = localDayAndHour(now);
  const uniqueTools = [...new Set(input.toolsUsed)];

  const res = await db
    .prepare(
      `INSERT INTO kid_chat_logs (
         kid_id, conversation_id, turn_index, prompt_text, reply_text,
         used_starter, tools_used, topic, status, tool_rounds,
         latency_ms, local_day, local_hour, created_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      input.kidId,
      input.conversationId,
      Math.max(1, Math.trunc(input.turnIndex)),
      input.promptText,
      input.replyText,
      input.usedStarter ? 1 : 0,
      JSON.stringify(uniqueTools),
      input.topic,
      input.status,
      Math.max(0, Math.trunc(input.toolRounds)),
      input.latencyMs === null ? null : Math.max(0, Math.trunc(input.latencyMs)),
      localDay,
      localHour,
      createdAt,
    )
    .run();

  return Number(res.meta.last_row_id ?? 0);
}

/** Shifts a YYYY-MM-DD local date by `deltaDays` whole calendar days. */
function shiftLocalDay(day: string, deltaDays: number): string {
  const [y = 1970, m = 1, d = 1] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + deltaDays)).toISOString().slice(0, 10);
}

/** Returns 0 = Monday .. 6 = Sunday for a YYYY-MM-DD local calendar day. */
function mondayIndex(day: string): number {
  const [y = 1970, m = 1, d = 1] = day.split('-').map(Number);
  const sun0 = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return (sun0 + 6) % 7;
}

/** Returns the Monday YYYY-MM-DD starting the ISO week that contains `day`. */
function weekStartMonday(day: string): string {
  return shiftLocalDay(day, -mondayIndex(day));
}

/** Maps a 0..23 local hour to one of four parent-readable time-of-day rows. */
function timeOfDaySlot(hour: number): 0 | 1 | 2 | 3 {
  if (hour >= 5 && hour < 12) return 0; // Morning (5a-12p)
  if (hour >= 12 && hour < 17) return 1; // Afternoon (12p-5p)
  if (hour >= 17 && hour < 21) return 2; // Evening (5p-9p)
  return 3; // Late night (9p-5a)
}

/** Computes the inclusive UTC epoch cutoff for a summary/log window (`0` for `'all'`). */
function cutoffEpochForRange(
  range: ChatInsightsRange,
  now: Date,
): {
  cutoffEpoch: number;
  startDay: string | null;
  today: string;
} {
  const today = localDate(now);
  if (range === 'all') {
    return { cutoffEpoch: 0, startDay: null, today };
  }
  const days = Number(range);
  const startDay = shiftLocalDay(today, -(days - 1));
  const cutoffEpoch = nyDayStartEpoch(startDay) ?? 0;
  return { cutoffEpoch, startDay, today };
}

export interface ChatInsightsKidStat {
  kidId: number;
  displayName: string;
  avatarVersion: number | null;
  messages: number;
  conversations: number;
  lastActiveAt: number | null;
}

export interface ChatInsightsPeriodBucket {
  /** YYYY-MM-DD (local day for 7d/30d, or Monday week-start for 90d/all). */
  period: string;
  total: number;
  byKid: Record<string, number>;
}

export interface ChatInsightsSummary {
  range: ChatInsightsRange;
  granularity: 'day' | 'week';
  truncated: boolean;
  totals: {
    messages: number;
    conversations: number;
    activeDays: number;
    starterCount: number;
    customCount: number;
    errorCount: number;
    rateLimitedCount: number;
    avgTurnsPerConversation: number;
  };
  byKid: ChatInsightsKidStat[];
  byPeriod: ChatInsightsPeriodBucket[];
  byTopic: { topic: ChatTopic; count: number }[];
  /** 7 columns (0=Mon..6=Sun) x 4 rows (0=Morning..3=Late night) counts. */
  heatmap: { weekday: number; slot: number; count: number }[];
  conversationDepth: {
    singleTurn: number;
    short: number;
    deep: number;
  };
}

/**
 * Computes parent dashboard metrics and visualization datasets from `kid_chat_logs`.
 *
 * Uses `kid_chat_logs_kid_created` when a specific kid is selected and `kid_chat_logs_created`
 * for household-wide views, bounded to `MAX_SUMMARY_ROWS` so reads stay well inside ADR 0002.
 */
export async function getChatInsightsSummary(
  db: D1Database,
  opts: { range: ChatInsightsRange; kidId?: number; now?: Date },
): Promise<ChatInsightsSummary> {
  const now = opts.now ?? new Date();
  const { cutoffEpoch, startDay, today } = cutoffEpochForRange(opts.range, now);
  const granularity: 'day' | 'week' = opts.range === '7' || opts.range === '30' ? 'day' : 'week';

  interface KidUserRow {
    id: number;
    display_name: string;
    active: number;
    avatar_version: number | null;
  }
  interface LogSummaryRow {
    kid_id: number;
    conversation_id: string;
    used_starter: number;
    topic: ChatTopic;
    status: ChatLogStatus;
    local_day: string;
    local_hour: number;
    created_at: number;
  }

  const logStmt =
    opts.kidId !== undefined
      ? db
          .prepare(
            `SELECT kid_id, conversation_id, used_starter, topic, status,
                    local_day, local_hour, created_at
             FROM kid_chat_logs
             WHERE kid_id = ? AND created_at >= ?
             ORDER BY created_at DESC
             LIMIT ?`,
          )
          .bind(opts.kidId, cutoffEpoch, MAX_SUMMARY_ROWS + 1)
      : db
          .prepare(
            `SELECT kid_id, conversation_id, used_starter, topic, status,
                    local_day, local_hour, created_at
             FROM kid_chat_logs
             WHERE created_at >= ?
             ORDER BY created_at DESC
             LIMIT ?`,
          )
          .bind(cutoffEpoch, MAX_SUMMARY_ROWS + 1);

  const [kidsResult, logsResult] = await db.batch([
    db.prepare(
      `SELECT u.id, u.display_name, u.active, a.updated_at AS avatar_version
       FROM users u
       LEFT JOIN user_avatars a ON a.user_id = u.id
       WHERE u.role = 'kid'
       ORDER BY u.display_name COLLATE NOCASE`,
    ),
    logStmt,
  ]);

  const kidUsers = (kidsResult?.results ?? []) as KidUserRow[];
  const rawLogs = (logsResult?.results ?? []) as LogSummaryRow[];
  const truncated = rawLogs.length > MAX_SUMMARY_ROWS;
  const rows = truncated ? rawLogs.slice(0, MAX_SUMMARY_ROWS) : rawLogs;

  const conversationsAll = new Map<string, number>();
  const activeDaySet = new Set<string>();
  const topicCounts = new Map<ChatTopic, number>(CHAT_TOPICS.map((t) => [t, 0]));
  const heatmapGrid = new Map<string, number>();

  // Per-kid accumulators. Always include active kids so the parent sees zero-usage kids too.
  const kidStatsMap = new Map<
    number,
    {
      kidId: number;
      displayName: string;
      avatarVersion: number | null;
      messages: number;
      conversations: Set<string>;
      lastActiveAt: number | null;
    }
  >();

  for (const k of kidUsers) {
    if (k.active === 1 || opts.kidId === k.id) {
      kidStatsMap.set(k.id, {
        kidId: k.id,
        displayName: k.display_name,
        avatarVersion: k.avatar_version,
        messages: 0,
        conversations: new Set<string>(),
        lastActiveAt: null,
      });
    }
  }

  const kidById = new Map(kidUsers.map((k) => [k.id, k]));

  // Period buckets: pre-seed continuous days (7d/30d) or weeks (90d) so charts show zero-activity gaps.
  const periodMap = new Map<string, ChatInsightsPeriodBucket>();
  if (granularity === 'day' && startDay) {
    const daysCount = Number(opts.range);
    for (let i = 0; i < daysCount; i += 1) {
      const day = shiftLocalDay(startDay, i);
      periodMap.set(day, { period: day, total: 0, byKid: {} });
    }
  } else if (granularity === 'week' && startDay) {
    let cursor = weekStartMonday(startDay);
    const endWeek = weekStartMonday(today);
    while (cursor <= endWeek) {
      periodMap.set(cursor, { period: cursor, total: 0, byKid: {} });
      cursor = shiftLocalDay(cursor, 7);
    }
  }

  let starterCount = 0;
  let customCount = 0;
  let errorCount = 0;
  let rateLimitedCount = 0;

  for (const row of rows) {
    conversationsAll.set(row.conversation_id, (conversationsAll.get(row.conversation_id) ?? 0) + 1);
    activeDaySet.add(row.local_day);
    if (row.used_starter === 1) starterCount += 1;
    else customCount += 1;
    if (row.status === 'rate_limited') rateLimitedCount += 1;
    else if (row.status === 'error') errorCount += 1;

    topicCounts.set(row.topic, (topicCounts.get(row.topic) ?? 0) + 1);

    const wd = mondayIndex(row.local_day);
    const slot = timeOfDaySlot(row.local_hour);
    const heatKey = `${wd}:${slot}`;
    heatmapGrid.set(heatKey, (heatmapGrid.get(heatKey) ?? 0) + 1);

    let kidEntry = kidStatsMap.get(row.kid_id);
    if (!kidEntry) {
      const info = kidById.get(row.kid_id);
      kidEntry = {
        kidId: row.kid_id,
        displayName: info?.display_name ?? `Kid #${row.kid_id}`,
        avatarVersion: info?.avatar_version ?? null,
        messages: 0,
        conversations: new Set<string>(),
        lastActiveAt: null,
      };
      kidStatsMap.set(row.kid_id, kidEntry);
    }
    kidEntry.messages += 1;
    kidEntry.conversations.add(row.conversation_id);
    if (kidEntry.lastActiveAt === null || row.created_at > kidEntry.lastActiveAt) {
      kidEntry.lastActiveAt = row.created_at;
    }

    const periodKey = granularity === 'day' ? row.local_day : weekStartMonday(row.local_day);
    let bucket = periodMap.get(periodKey);
    if (!bucket) {
      bucket = { period: periodKey, total: 0, byKid: {} };
      periodMap.set(periodKey, bucket);
    }
    bucket.total += 1;
    const kidKey = String(row.kid_id);
    bucket.byKid[kidKey] = (bucket.byKid[kidKey] ?? 0) + 1;
  }

  let singleTurn = 0;
  let short = 0;
  let deep = 0;
  for (const turns of conversationsAll.values()) {
    if (turns <= 1) singleTurn += 1;
    else if (turns <= 3) short += 1;
    else deep += 1;
  }

  const totalConversations = conversationsAll.size;
  const avgTurnsPerConversation =
    totalConversations === 0 ? 0 : Math.round((rows.length / totalConversations) * 10) / 10;

  const byKid: ChatInsightsKidStat[] = [...kidStatsMap.values()]
    .map((k) => ({
      kidId: k.kidId,
      displayName: k.displayName,
      avatarVersion: k.avatarVersion,
      messages: k.messages,
      conversations: k.conversations.size,
      lastActiveAt: k.lastActiveAt,
    }))
    .sort((a, b) => b.messages - a.messages || a.displayName.localeCompare(b.displayName));

  const byPeriod = [...periodMap.values()].sort((a, b) => a.period.localeCompare(b.period));

  const byTopic = CHAT_TOPICS.map((topic) => ({
    topic,
    count: topicCounts.get(topic) ?? 0,
  })).sort((a, b) => b.count - a.count || a.topic.localeCompare(b.topic));

  const heatmap: { weekday: number; slot: number; count: number }[] = [];
  for (let weekday = 0; weekday < 7; weekday += 1) {
    for (let slot = 0; slot < 4; slot += 1) {
      heatmap.push({ weekday, slot, count: heatmapGrid.get(`${weekday}:${slot}`) ?? 0 });
    }
  }

  return {
    range: opts.range,
    granularity,
    truncated,
    totals: {
      messages: rows.length,
      conversations: totalConversations,
      activeDays: activeDaySet.size,
      starterCount,
      customCount,
      errorCount,
      rateLimitedCount,
      avgTurnsPerConversation,
    },
    byKid,
    byPeriod,
    byTopic,
    heatmap,
    conversationDepth: { singleTurn, short, deep },
  };
}

export interface ChatLogItem {
  id: number;
  kidId: number;
  kidName: string;
  conversationId: string;
  turnIndex: number;
  promptText: string;
  replyText: string | null;
  usedStarter: boolean;
  toolsUsed: string[];
  topic: ChatTopic;
  status: ChatLogStatus;
  toolRounds: number;
  latencyMs: number | null;
  localDay: string;
  createdAt: number;
}

/**
 * Lists paginated kid chat logs with optional kid and topic filters.
 * Both the count and page query are index-driven on `(created_at DESC)` or `(kid_id, created_at DESC)`.
 */
export async function listKidChatLogs(
  db: D1Database,
  opts: {
    range: ChatInsightsRange;
    kidId?: number;
    topic?: ChatTopic;
    limit?: number;
    offset?: number;
    now?: Date;
  },
): Promise<{ total: number; items: ChatLogItem[] }> {
  const now = opts.now ?? new Date();
  const { cutoffEpoch } = cutoffEpochForRange(opts.range, now);
  const limit = Math.max(1, Math.min(MAX_LOG_LIMIT, Math.trunc(opts.limit ?? DEFAULT_LOG_LIMIT)));
  const offset = Math.max(0, Math.trunc(opts.offset ?? 0));

  const clauses: string[] = [];
  const params: (string | number)[] = [];

  if (opts.kidId !== undefined) {
    clauses.push('l.kid_id = ?');
    params.push(opts.kidId);
  }
  clauses.push('l.created_at >= ?');
  params.push(cutoffEpoch);
  if (opts.topic !== undefined) {
    clauses.push('l.topic = ?');
    params.push(opts.topic);
  }
  const whereSql = clauses.join(' AND ');

  interface RawLogRow {
    id: number;
    kid_id: number;
    kid_name: string;
    conversation_id: string;
    turn_index: number;
    prompt_text: string;
    reply_text: string | null;
    used_starter: number;
    tools_used: string;
    topic: ChatTopic;
    status: ChatLogStatus;
    tool_rounds: number;
    latency_ms: number | null;
    local_day: string;
    created_at: number;
  }

  const [countResult, itemsResult] = await db.batch([
    db.prepare(`SELECT COUNT(*) AS total FROM kid_chat_logs l WHERE ${whereSql}`).bind(...params),
    db
      .prepare(
        `SELECT l.id, l.kid_id, u.display_name AS kid_name, l.conversation_id, l.turn_index,
                l.prompt_text, l.reply_text, l.used_starter, l.tools_used, l.topic,
                l.status, l.tool_rounds, l.latency_ms, l.local_day, l.created_at
         FROM kid_chat_logs l
         JOIN users u ON u.id = l.kid_id
         WHERE ${whereSql}
         ORDER BY l.created_at DESC, l.id DESC
         LIMIT ? OFFSET ?`,
      )
      .bind(...params, limit, offset),
  ]);

  const total = Number((countResult?.results?.[0] as { total?: number } | undefined)?.total ?? 0);
  const rawItems = (itemsResult?.results ?? []) as RawLogRow[];

  return {
    total,
    items: rawItems.map((r) => {
      let toolsUsed: string[] = [];
      try {
        const parsed: unknown = JSON.parse(r.tools_used);
        if (Array.isArray(parsed)) {
          toolsUsed = parsed.filter((x): x is string => typeof x === 'string');
        }
      } catch {
        toolsUsed = [];
      }
      return {
        id: r.id,
        kidId: r.kid_id,
        kidName: r.kid_name,
        conversationId: r.conversation_id,
        turnIndex: r.turn_index,
        promptText: r.prompt_text,
        replyText: r.reply_text,
        usedStarter: r.used_starter === 1,
        toolsUsed,
        topic: r.topic,
        status: r.status,
        toolRounds: r.tool_rounds,
        latencyMs: r.latency_ms,
        localDay: r.local_day,
        createdAt: r.created_at,
      };
    }),
  };
}

export interface DigestPromptSample {
  kidName: string;
  localDay: string;
  topic: ChatTopic;
  usedStarter: boolean;
  promptText: string;
}

/** Fetches the latest kid prompts (capped at 100) for the on-demand parent theme digest. */
export async function listPromptsForDigest(
  db: D1Database,
  opts: { range: ChatInsightsRange; kidId?: number; now?: Date },
): Promise<{ prompts: DigestPromptSample[]; truncated: boolean }> {
  const now = opts.now ?? new Date();
  const { cutoffEpoch } = cutoffEpochForRange(opts.range, now);

  const clauses: string[] = [];
  const params: (string | number)[] = [];
  if (opts.kidId !== undefined) {
    clauses.push('l.kid_id = ?');
    params.push(opts.kidId);
  }
  clauses.push('l.created_at >= ?');
  params.push(cutoffEpoch);
  params.push(MAX_DIGEST_PROMPTS + 1);

  interface RawSample {
    kid_name: string;
    local_day: string;
    topic: ChatTopic;
    used_starter: number;
    prompt_text: string;
  }

  const { results } = await db
    .prepare(
      `SELECT u.display_name AS kid_name, l.local_day, l.topic, l.used_starter, l.prompt_text
       FROM kid_chat_logs l
       JOIN users u ON u.id = l.kid_id
       WHERE ${clauses.join(' AND ')}
       ORDER BY l.created_at DESC
       LIMIT ?`,
    )
    .bind(...params)
    .all<RawSample>();

  const truncated = results.length > MAX_DIGEST_PROMPTS;
  const trimmed = truncated ? results.slice(0, MAX_DIGEST_PROMPTS) : results;

  return {
    truncated,
    prompts: trimmed.map((r) => ({
      kidName: r.kid_name,
      localDay: r.local_day,
      topic: r.topic,
      usedStarter: r.used_starter === 1,
      promptText: r.prompt_text,
    })),
  };
}

/** Deletes kid chat logs older than `olderThanDays` (0 deletes all logs). */
export async function pruneKidChatLogs(
  db: D1Database,
  opts: { olderThanDays: number; now?: Date },
): Promise<number> {
  const now = opts.now ?? new Date();
  const days = Math.max(0, Math.trunc(opts.olderThanDays));
  const cutoffEpoch =
    days === 0
      ? Math.floor(now.getTime() / 1000) + 1
      : Math.floor(now.getTime() / 1000) - days * 86_400;

  const res = await db
    .prepare('DELETE FROM kid_chat_logs WHERE created_at < ?')
    .bind(cutoffEpoch)
    .run();

  return Number(res.meta.changes ?? 0);
}
