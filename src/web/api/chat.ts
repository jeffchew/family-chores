// Read-only Gemini assistant and parent Chat Insights API types and helpers (ADR 0030). Permanent.
// Why it exists: isolates the online-only chat assistant and chat analytics endpoints from the
// core household fetch plumbing.
// Run by: AssistantModal.tsx, ChatInsights.tsx, and re-exported through src/web/api.ts.

import { ApiError, send } from './client';

// One turn of conversation sent to POST /api/me/chat (read-only Gemini assistant).
export interface ChatTurn {
  role: 'user' | 'model';
  text: string;
}

export interface SendChatOptions {
  signal?: AbortSignal;
  conversationId?: string;
  usedStarter?: boolean;
}

/**
 * Sends a read-only conversation turn to the Worker's Gemini assistant endpoint. Supports an
 * optional AbortSignal so Carbon AI Chat can cancel a timed-out request cleanly, plus optional
 * conversation metadata used for kid Chat insights (ADR 0030).
 */
export async function sendChatMessage(
  messages: ChatTurn[],
  options?: AbortSignal | SendChatOptions,
): Promise<{ reply: string }> {
  const opts: SendChatOptions =
    options instanceof AbortSignal ? { signal: options } : (options ?? {});
  const payload: Record<string, unknown> = { messages };
  if (opts.conversationId) payload.conversationId = opts.conversationId;
  if (opts.usedStarter !== undefined) payload.usedStarter = opts.usedStarter;

  const res = await fetch('/api/me/chat', {
    method: 'POST',
    signal: opts.signal,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const data: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const code =
      typeof data === 'object' && data !== null && 'error' in data ? String(data.error) : 'unknown';
    throw new ApiError(res.status, code);
  }
  return data as { reply: string };
}

export type ChatTopic = 'chores' | 'balance' | 'rewards' | 'transfers' | 'bonuses' | 'general';
export type ChatInsightsRange = '7' | '30' | '90' | 'all';

export interface ChatInsightsKidStat {
  kidId: number;
  displayName: string;
  avatarVersion: number | null;
  messages: number;
  conversations: number;
  lastActiveAt: number | null;
}

export interface ChatInsightsPeriodBucket {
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
  heatmap: { weekday: number; slot: number; count: number }[];
  conversationDepth: {
    singleTurn: number;
    short: number;
    deep: number;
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
  status: 'ok' | 'rate_limited' | 'error';
  toolRounds: number;
  latencyMs: number | null;
  localDay: string;
  createdAt: number;
}

export interface ChatLogsResponse {
  total: number;
  items: ChatLogItem[];
}

export interface ChatDigestResponse {
  summary: string;
  promptCount: number;
  truncated: boolean;
}

/** Loads parent-only kid chat summary metrics and chart datasets (online-only). */
export function getChatInsightsSummary(params: {
  days: ChatInsightsRange;
  kidId?: number;
}): Promise<ChatInsightsSummary> {
  const qs = new URLSearchParams({ days: params.days });
  if (params.kidId !== undefined) qs.set('kidId', String(params.kidId));
  return send<ChatInsightsSummary>('GET', `/api/admin/chat-insights/summary?${qs.toString()}`);
}

/** Loads paginated kid chat questions and replies for parents (online-only). */
export function getChatInsightsLogs(params: {
  days: ChatInsightsRange;
  kidId?: number;
  topic?: ChatTopic;
  limit: number;
  offset: number;
}): Promise<ChatLogsResponse> {
  const qs = new URLSearchParams({
    days: params.days,
    limit: String(params.limit),
    offset: String(params.offset),
  });
  if (params.kidId !== undefined) qs.set('kidId', String(params.kidId));
  if (params.topic !== undefined) qs.set('topic', params.topic);
  return send<ChatLogsResponse>('GET', `/api/admin/chat-insights/logs?${qs.toString()}`);
}

/** Requests an on-demand Gemini theme summary for the selected window (parent-only). */
export function generateChatDigest(body: {
  days: ChatInsightsRange;
  kidId?: number;
}): Promise<ChatDigestResponse> {
  return send<ChatDigestResponse>('POST', '/api/admin/chat-insights/digest', body);
}

/** Prunes kid chat logs older than `olderThanDays` days (parent-only). */
export function pruneChatLogs(olderThanDays: number): Promise<{ deleted: number }> {
  return send<{ deleted: number }>(
    'DELETE',
    `/api/admin/chat-insights/logs?olderThanDays=${encodeURIComponent(String(olderThanDays))}`,
  );
}
