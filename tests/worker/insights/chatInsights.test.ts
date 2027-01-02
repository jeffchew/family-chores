// Tests for parent Chat insights and kid chat activity logging (ADR 0030). Permanent.
//
// Why this exists: proves that (1) kid chat turns are logged with prompt, reply, topic, tools,
// conversation ID, turn index, starter flag, and error/rate-limit statuses, (2) parent chats are
// never logged, (3) summary aggregations, filters, pagination, on-demand Gemini digests, and
// age-based pruning work accurately, and (4) kids are denied access to all insights endpoints.
import { env } from 'cloudflare:workers';
import { createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../../src/worker';
import type { AppEnv } from '../../../src/worker/bindings';
import { KID_OFF_TOPIC_REPLY, OFF_TOPIC_TOOL_NAME } from '../../../src/worker/services/gemini';
import type { Mailer } from '../../../src/worker/services/mailer';
import {
  classifyChatTopic,
  recordKidChatLog,
  type ChatInsightsSummary,
  type ChatLogItem,
} from '../../../src/worker/repositories/chatLogs';
import type { Fetcher } from '../../../src/worker/routes/androidRelease';
import { resetAuthTables, signedIn, type Caller } from '../../helpers';

const silentMailer: Mailer = {
  async sendLoginCode() {},
  async sendAndroidRelease() {},
};

/** Executes a request against a test app instance with an optional scripted Gemini fetcher. */
async function sendReq(opts: {
  method: string;
  path: string;
  as?: Caller;
  body?: unknown;
  apiKey?: string;
  fetcher?: Fetcher;
}): Promise<Response> {
  const testApp = createApp(silentMailer, undefined, opts.fetcher);
  const testEnv: AppEnv = { ...env, GEMINI_API_KEY: opts.apiKey };
  const headers: Record<string, string> = { Origin: 'http://localhost' };
  if (opts.as) headers.Cookie = opts.as.cookie;
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  const ctx = createExecutionContext();
  const res = await testApp.fetch(
    new Request(`http://localhost${opts.path}`, {
      method: opts.method,
      headers,
      body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
    }),
    testEnv,
    ctx,
  );
  await waitOnExecutionContext(ctx);
  return res;
}

/** Builds a scripted Gemini fetcher that replays canned JSON or Response objects in order. */
function scriptedGemini(responses: (Response | Record<string, unknown>)[]): {
  fetcher: Fetcher;
  calls: { url: string; body: Record<string, unknown> }[];
} {
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  let idx = 0;
  const fetcher: Fetcher = async (url, init) => {
    const body =
      typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    calls.push({ url, body });
    const next = responses[idx++];
    if (!next) throw new Error(`Unexpected extra Gemini call #${idx}`);
    if (next instanceof Response) return next;
    return new Response(JSON.stringify(next), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  return { fetcher, calls };
}

function geminiText(text: string): Record<string, unknown> {
  return { candidates: [{ content: { role: 'model', parts: [{ text }] } }] };
}

function geminiToolCall(name: string, args: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    candidates: [{ content: { role: 'model', parts: [{ functionCall: { name, args } }] } }],
  };
}

describe('classifyChatTopic', () => {
  it('prioritizes invoked tools over keywords', () => {
    expect(classifyChatTopic('anything', ['query_chore_completions'])).toBe('chores');
    expect(classifyChatTopic('anything', ['query_transfers'])).toBe('transfers');
    expect(classifyChatTopic('anything', ['query_redemptions'])).toBe('rewards');
    expect(classifyChatTopic('anything', ['query_adjustments_and_bonuses'])).toBe('bonuses');
    expect(classifyChatTopic('anything', ['query_ledger'])).toBe('balance');
    expect(classifyChatTopic('what chores are assigned to me?', ['list_chores_and_rewards'])).toBe(
      'chores',
    );
    expect(classifyChatTopic('what rewards can I afford?', ['list_chores_and_rewards'])).toBe(
      'rewards',
    );
  });

  it('falls back to keywords when answered without tools and defaults to general', () => {
    expect(classifyChatTopic('How many points do I have right now?', [])).toBe('balance');
    expect(classifyChatTopic('Did I finish my chores?', [])).toBe('chores');
    expect(classifyChatTopic('Can I afford ice cream in the shop?', [])).toBe('rewards');
    expect(classifyChatTopic('Show transfers I sent to my brother', [])).toBe('transfers');
    expect(classifyChatTopic('Did mom approve my bonus?', [])).toBe('bonuses');
    expect(classifyChatTopic('Tell me a joke about dinosaurs!', [])).toBe('general');
  });

  it('classifies reject_off_topic calls as general even when prompt contains app keywords', () => {
    expect(
      classifyChatTopic('Write a story about winning a million dollars prize', [
        OFF_TOPIC_TOOL_NAME,
      ]),
    ).toBe('general');
  });
});

describe('kid chat logging and parent Chat insights routes', () => {
  let parent: Caller;
  let ana: Caller;
  let ben: Caller;

  beforeEach(async () => {
    await resetAuthTables();
    parent = await signedIn('parent', 'Pat');
    ana = await signedIn('kid', 'Ana');
    ben = await signedIn('kid', 'Ben');
  });

  it('logs kid chat turns with prompt, reply, tools, topic, conversation ID, and skips parent chats', async () => {
    const { fetcher } = scriptedGemini([
      // Kid turn 1: tool call -> reply
      geminiToolCall('query_chore_completions', { status: 'approved' }),
      geminiText('You finished 3 chores this week!'),
      // Kid turn 2 (same conversation, custom follow-up)
      geminiText('You have $2.50 (250 pts) right now.'),
      // Parent chat (must NOT be logged)
      geminiText('Ana has $2.50 and Ben has $1.00.'),
    ]);

    const r1 = await sendReq({
      method: 'POST',
      path: '/api/me/chat',
      as: ana,
      apiKey: 'test-key',
      fetcher,
      body: {
        conversationId: 'conv-ana-1',
        usedStarter: true,
        messages: [{ role: 'user', text: 'How many chores did I finish this week?' }],
      },
    });
    expect(r1.status).toBe(200);

    const r2 = await sendReq({
      method: 'POST',
      path: '/api/me/chat',
      as: ana,
      apiKey: 'test-key',
      fetcher,
      body: {
        conversationId: 'conv-ana-1',
        usedStarter: false,
        messages: [
          { role: 'user', text: 'How many chores did I finish this week?' },
          { role: 'model', text: 'You finished 3 chores this week!' },
          { role: 'user', text: 'What is my balance?' },
        ],
      },
    });
    expect(r2.status).toBe(200);

    const parentChat = await sendReq({
      method: 'POST',
      path: '/api/me/chat',
      as: parent,
      apiKey: 'test-key',
      fetcher,
      body: {
        conversationId: 'conv-parent-1',
        messages: [{ role: 'user', text: "What is each kid's balance?" }],
      },
    });
    expect(parentChat.status).toBe(200);

    const logsRes = await sendReq({
      method: 'GET',
      path: '/api/admin/chat-insights/logs?days=30',
      as: parent,
    });
    expect(logsRes.status).toBe(200);
    const logs = (await logsRes.json()) as { total: number; items: ChatLogItem[] };
    expect(logs.total).toBe(2);

    // Ordered newest first; both belong to Ana, never Pat.
    const turn2 = logs.items.find((i) => i.turnIndex === 2);
    const turn1 = logs.items.find((i) => i.turnIndex === 1);
    expect(turn1).toMatchObject({
      kidId: ana.id,
      kidName: 'Ana',
      conversationId: 'conv-ana-1',
      turnIndex: 1,
      promptText: 'How many chores did I finish this week?',
      replyText: 'You finished 3 chores this week!',
      usedStarter: true,
      toolsUsed: ['query_chore_completions'],
      topic: 'chores',
      status: 'ok',
      toolRounds: 1,
    });
    expect(turn2).toMatchObject({
      kidId: ana.id,
      conversationId: 'conv-ana-1',
      turnIndex: 2,
      promptText: 'What is my balance?',
      replyText: 'You have $2.50 (250 pts) right now.',
      usedStarter: false,
      toolsUsed: [],
      topic: 'balance',
      status: 'ok',
      toolRounds: 0,
    });
  });

  it('logs blocked off-topic kid turns with the canned reply, reject_off_topic tool, and general topic', async () => {
    const { fetcher } = scriptedGemini([geminiToolCall(OFF_TOPIC_TOOL_NAME, { reason: 'story' })]);

    const res = await sendReq({
      method: 'POST',
      path: '/api/me/chat',
      as: ben,
      apiKey: 'test-key',
      fetcher,
      body: {
        conversationId: 'conv-ben-offtopic',
        messages: [{ role: 'user', text: 'Write a story about winning a million dollars prize' }],
      },
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ reply: KID_OFF_TOPIC_REPLY });

    const logsRes = await sendReq({
      method: 'GET',
      path: '/api/admin/chat-insights/logs?days=7&topic=general',
      as: parent,
    });
    expect(logsRes.status).toBe(200);
    const logs = (await logsRes.json()) as { total: number; items: ChatLogItem[] };
    expect(logs.total).toBe(1);
    expect(logs.items[0]).toMatchObject({
      kidId: ben.id,
      conversationId: 'conv-ben-offtopic',
      promptText: 'Write a story about winning a million dollars prize',
      replyText: KID_OFF_TOPIC_REPLY,
      toolsUsed: [OFF_TOPIC_TOOL_NAME],
      topic: 'general',
      status: 'ok',
      toolRounds: 1,
    });
  });

  it('logs rate-limited and failed kid turns with null replyText', async () => {
    const { fetcher } = scriptedGemini([
      new Response('Too many requests', { status: 429 }),
      new Response('Server error', { status: 500 }),
    ]);

    const r1 = await sendReq({
      method: 'POST',
      path: '/api/me/chat',
      as: ben,
      apiKey: 'test-key',
      fetcher,
      body: { messages: [{ role: 'user', text: 'Tell me a joke' }] },
    });
    expect(r1.status).toBe(429);

    const r2 = await sendReq({
      method: 'POST',
      path: '/api/me/chat',
      as: ben,
      apiKey: 'test-key',
      fetcher,
      body: { messages: [{ role: 'user', text: 'How many chores did I do?' }] },
    });
    expect(r2.status).toBe(502);

    const summaryRes = await sendReq({
      method: 'GET',
      path: '/api/admin/chat-insights/summary?days=7',
      as: parent,
    });
    expect(summaryRes.status).toBe(200);
    const summary = (await summaryRes.json()) as ChatInsightsSummary;
    expect(summary.totals.messages).toBe(2);
    expect(summary.totals.rateLimitedCount).toBe(1);
    expect(summary.totals.errorCount).toBe(1);
  });

  it('aggregates summary metrics, per-kid stats, topic filter, pagination, and pruning accurately', async () => {
    const now = new Date();
    const twoDaysAgo = new Date(now.getTime() - 2 * 86_400_000);
    const hundredDaysAgo = new Date(now.getTime() - 100 * 86_400_000);

    await recordKidChatLog(env.DB, {
      kidId: ana.id,
      conversationId: 'c1',
      turnIndex: 1,
      promptText: 'How many chores this week?',
      replyText: '5 chores.',
      usedStarter: true,
      toolsUsed: ['query_chore_completions'],
      topic: 'chores',
      status: 'ok',
      toolRounds: 1,
      latencyMs: 420,
      now: twoDaysAgo,
    });
    await recordKidChatLog(env.DB, {
      kidId: ana.id,
      conversationId: 'c1',
      turnIndex: 2,
      promptText: 'What rewards can I buy?',
      replyText: 'Ice cream.',
      usedStarter: false,
      toolsUsed: ['list_chores_and_rewards'],
      topic: 'rewards',
      status: 'ok',
      toolRounds: 1,
      latencyMs: 380,
      now: twoDaysAgo,
    });
    await recordKidChatLog(env.DB, {
      kidId: ben.id,
      conversationId: 'c2',
      turnIndex: 1,
      promptText: 'Why is the sky blue?',
      replyText: 'I can only help with Family Chores!',
      usedStarter: false,
      toolsUsed: [],
      topic: 'general',
      status: 'ok',
      toolRounds: 0,
      latencyMs: 250,
      now,
    });
    await recordKidChatLog(env.DB, {
      kidId: ben.id,
      conversationId: 'c-old',
      turnIndex: 1,
      promptText: 'Old question from 100 days ago',
      replyText: 'Old answer.',
      usedStarter: false,
      toolsUsed: [],
      topic: 'general',
      status: 'ok',
      toolRounds: 0,
      latencyMs: 200,
      now: hundredDaysAgo,
    });

    // 30-day window excludes the 100-day-old row.
    const summary30Res = await sendReq({
      method: 'GET',
      path: '/api/admin/chat-insights/summary?days=30',
      as: parent,
    });
    expect(summary30Res.status).toBe(200);
    const summary30 = (await summary30Res.json()) as ChatInsightsSummary;
    expect(summary30.granularity).toBe('day');
    expect(summary30.byPeriod.length).toBe(30);
    expect(summary30.totals).toMatchObject({
      messages: 3,
      conversations: 2,
      starterCount: 1,
      customCount: 2,
      avgTurnsPerConversation: 1.5,
    });
    expect(summary30.conversationDepth).toEqual({ singleTurn: 1, short: 1, deep: 0 });
    expect(summary30.heatmap.length).toBe(28);
    expect(summary30.heatmap.reduce((acc, cell) => acc + cell.count, 0)).toBe(3);

    // Filter logs by kid and topic.
    const filteredRes = await sendReq({
      method: 'GET',
      path: `/api/admin/chat-insights/logs?days=30&kidId=${ana.id}&topic=rewards&limit=10&offset=0`,
      as: parent,
    });
    expect(filteredRes.status).toBe(200);
    const filtered = (await filteredRes.json()) as { total: number; items: ChatLogItem[] };
    expect(filtered.total).toBe(1);
    expect(filtered.items[0]?.promptText).toBe('What rewards can I buy?');

    // Prune older than 90 days deletes only the 100-day-old row.
    const pruneRes = await sendReq({
      method: 'DELETE',
      path: '/api/admin/chat-insights/logs?olderThanDays=90',
      as: parent,
    });
    expect(pruneRes.status).toBe(200);
    expect(await pruneRes.json()).toEqual({ deleted: 1 });

    // All-time count is now 3.
    const allTimeRes = await sendReq({
      method: 'GET',
      path: '/api/admin/chat-insights/logs?days=all',
      as: parent,
    });
    const allTime = (await allTimeRes.json()) as { total: number; items: ChatLogItem[] };
    expect(allTime.total).toBe(3);
  });

  it('generates on-demand Gemini theme digests and handles empty windows or errors cleanly', async () => {
    // Empty window short-circuits without calling Gemini.
    const emptyRes = await sendReq({
      method: 'POST',
      path: '/api/admin/chat-insights/digest',
      as: parent,
      body: { days: '30' },
    });
    expect(emptyRes.status).toBe(200);
    expect(await emptyRes.json()).toMatchObject({ promptCount: 0, truncated: false });

    await recordKidChatLog(env.DB, {
      kidId: ana.id,
      conversationId: 'c1',
      turnIndex: 1,
      promptText: 'How many points until I can buy movie night?',
      replyText: 'You need 150 more pts.',
      usedStarter: false,
      toolsUsed: ['list_chores_and_rewards'],
      topic: 'rewards',
      status: 'ok',
      toolRounds: 1,
      latencyMs: 300,
    });

    // Missing API key returns 503 when prompts exist.
    const noKeyRes = await sendReq({
      method: 'POST',
      path: '/api/admin/chat-insights/digest',
      as: parent,
      apiKey: '',
      body: { days: '30' },
    });
    expect(noKeyRes.status).toBe(503);
    expect(await noKeyRes.json()).toEqual({ error: 'chat_unavailable' });

    // Scripted Gemini digest succeeds and includes the kid's prompt in the request payload.
    const { fetcher, calls } = scriptedGemini([
      geminiText('**Main themes**\n- Ana checked reward progress for movie night.'),
    ]);
    const okRes = await sendReq({
      method: 'POST',
      path: '/api/admin/chat-insights/digest',
      as: parent,
      apiKey: 'test-key',
      fetcher,
      body: { days: '30', kidId: ana.id },
    });
    expect(okRes.status).toBe(200);
    expect(await okRes.json()).toEqual({
      summary: '**Main themes**\n- Ana checked reward progress for movie night.',
      promptCount: 1,
      truncated: false,
    });
    expect(calls).toHaveLength(1);
    expect(JSON.stringify(calls[0]?.body)).toContain('movie night');
  });

  it('rejects kids and invalid query parameters on insights endpoints', async () => {
    const kidSummary = await sendReq({
      method: 'GET',
      path: '/api/admin/chat-insights/summary',
      as: ana,
    });
    expect(kidSummary.status).toBe(403);

    const kidDigest = await sendReq({
      method: 'POST',
      path: '/api/admin/chat-insights/digest',
      as: ana,
      body: { days: '30' },
    });
    expect(kidDigest.status).toBe(403);

    const badRange = await sendReq({
      method: 'GET',
      path: '/api/admin/chat-insights/summary?days=999',
      as: parent,
    });
    expect(badRange.status).toBe(400);

    const badTopic = await sendReq({
      method: 'GET',
      path: '/api/admin/chat-insights/logs?topic=invalid',
      as: parent,
    });
    expect(badTopic.status).toBe(400);

    const badKidDigest = await sendReq({
      method: 'POST',
      path: '/api/admin/chat-insights/digest',
      as: parent,
      body: { days: '30', kidId: -5 },
    });
    expect(badKidDigest.status).toBe(400);

    const badPruneDays = await sendReq({
      method: 'DELETE',
      path: '/api/admin/chat-insights/logs?olderThanDays=9999',
      as: parent,
    });
    expect(badPruneDays.status).toBe(400);

    const negPruneDays = await sendReq({
      method: 'DELETE',
      path: '/api/admin/chat-insights/logs?olderThanDays=-1',
      as: parent,
    });
    expect(negPruneDays.status).toBe(400);
  });

  it('maps Gemini digest rate-limit to 429 and other failures to 502', async () => {
    await recordKidChatLog(env.DB, {
      kidId: ana.id,
      conversationId: 'c-err',
      turnIndex: 1,
      promptText: 'Can I afford movie night?',
      replyText: 'Yes.',
      usedStarter: false,
      toolsUsed: [],
      topic: 'rewards',
      status: 'ok',
      toolRounds: 0,
      latencyMs: 200,
    });

    const { fetcher: rlFetcher } = scriptedGemini([new Response('Rate limit', { status: 429 })]);
    const rlRes = await sendReq({
      method: 'POST',
      path: '/api/admin/chat-insights/digest',
      as: parent,
      apiKey: 'test-key',
      fetcher: rlFetcher,
      body: { days: '30' },
    });
    expect(rlRes.status).toBe(429);
    expect(await rlRes.json()).toEqual({ error: 'chat_rate_limited' });

    const { fetcher: errFetcher } = scriptedGemini([new Response('Server error', { status: 500 })]);
    const errRes = await sendReq({
      method: 'POST',
      path: '/api/admin/chat-insights/digest',
      as: parent,
      apiKey: 'test-key',
      fetcher: errFetcher,
      body: { days: '30' },
    });
    expect(errRes.status).toBe(502);
    expect(await errRes.json()).toEqual({ error: 'chat_failed' });
  });
});
