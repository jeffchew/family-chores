// Read-only Gemini chat route: POST /api/me/chat. Permanent.
//
// Why under /api/me: both parents and kids may ask questions, and mounting under /api/me puts the
// route behind `requireSameOrigin` and `requireSession` automatically (ADR 0003). The actor comes
// solely from the session cookie; kids are strictly scoped to their own data in the repository.
// Kid chat turns are logged to `kid_chat_logs` for parent Chat insights (ADR 0030); parent turns
// (including "View as kid" preview sessions) are never logged.
import { Hono } from 'hono';
import type { AppContext } from '../bindings';
import { runHouseholdChat, type ChatTurn } from '../services/gemini';
import {
  classifyChatTopic,
  countRecentKidChatTurns,
  recordKidChatLog,
} from '../repositories/chatLogs';
import type { Fetcher } from './androidRelease';

// Keep prompts and token usage comfortably inside the Gemini free tier.
// Model turns need a higher ceiling than user turns because Gemini's maxOutputTokens (1024)
// routinely produces 1,200–4,000+ character explanations (for example Savings + Time Vault rules),
// which are echoed back as prior conversation context on follow-up questions.
const MAX_TURNS = 12;
const MAX_USER_MESSAGE_CHARS = 1000;
const MAX_MODEL_MESSAGE_CHARS = 8000;
const MAX_TOTAL_MESSAGE_CHARS = 24_000;
const CONVERSATION_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
// Per-kid rate limits so one kid cannot exhaust the household's Gemini free-tier quota or flood
// kid_chat_logs in D1.
const KID_CHAT_BURST_WINDOW_SECONDS = 15 * 60;
const KID_CHAT_BURST_LIMIT = 15;
const KID_CHAT_DAILY_WINDOW_SECONDS = 24 * 60 * 60;
const KID_CHAT_DAILY_LIMIT = 60;

interface ParsedChatPayload {
  messages: ChatTurn[];
  conversationId: string;
  usedStarter: boolean;
}

/** Validates and normalizes the incoming `{ messages, conversationId?, usedStarter? }` payload. */
function parseChatPayload(raw: unknown): ParsedChatPayload | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return null;
  const body = raw as Record<string, unknown>;
  const list = body.messages;
  if (!Array.isArray(list) || list.length === 0 || list.length > MAX_TURNS) return null;

  let conversationId: string;
  if (body.conversationId === undefined) {
    conversationId = crypto.randomUUID();
  } else if (
    typeof body.conversationId === 'string' &&
    CONVERSATION_ID_RE.test(body.conversationId)
  ) {
    conversationId = body.conversationId;
  } else {
    return null;
  }

  let usedStarter = false;
  if (body.usedStarter !== undefined) {
    if (typeof body.usedStarter !== 'boolean') return null;
    usedStarter = body.usedStarter;
  }

  const turns: ChatTurn[] = [];
  let totalChars = 0;
  for (const item of list) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) return null;
    const obj = item as Record<string, unknown>;
    const role = obj.role;
    const text = obj.text;
    if (role !== 'user' && role !== 'model') return null;
    if (typeof text !== 'string') return null;
    const trimmed = text.trim();
    const maxChars = role === 'model' ? MAX_MODEL_MESSAGE_CHARS : MAX_USER_MESSAGE_CHARS;
    if (trimmed.length === 0 || trimmed.length > maxChars) return null;
    totalChars += trimmed.length;
    if (totalChars > MAX_TOTAL_MESSAGE_CHARS) return null;
    // Enforce strict user/model alternation starting with a user question so callers cannot stack
    // consecutive forged model turns.
    const expectedRole = turns.length % 2 === 0 ? 'user' : 'model';
    if (role !== expectedRole) return null;
    turns.push({ role, text: trimmed });
  }

  // The latest turn must be a user question.
  if (turns[turns.length - 1]?.role !== 'user') return null;
  return { messages: turns, conversationId, usedStarter };
}

export function createChatRoutes(fetcher?: Fetcher): Hono<AppContext> {
  const chat = new Hono<AppContext>();

  chat.post('/chat', async (c) => {
    const body: unknown = await c.req.json().catch(() => null);
    const parsed = parseChatPayload(body);
    if (!parsed) return c.json({ error: 'invalid_input' }, 400);

    const apiKey = c.env.GEMINI_API_KEY?.trim();
    if (!apiKey) return c.json({ error: 'chat_unavailable' }, 503);

    const actor = c.get('actor');
    if (actor.role === 'kid') {
      const nowSec = Math.floor(Date.now() / 1000);
      const { burstCount, dailyCount } = await countRecentKidChatTurns(
        c.env.DB,
        actor.id,
        nowSec - KID_CHAT_BURST_WINDOW_SECONDS,
        nowSec - KID_CHAT_DAILY_WINDOW_SECONDS,
      );
      if (burstCount >= KID_CHAT_BURST_LIMIT || dailyCount >= KID_CHAT_DAILY_LIMIT) {
        return c.json({ error: 'chat_rate_limited' }, 429);
      }
    }

    const startedAt = Date.now();
    const result = await runHouseholdChat({
      db: c.env.DB,
      actor,
      apiKey,
      messages: parsed.messages,
      fetcher,
    });
    const latencyMs = Date.now() - startedAt;

    // ADR 0030: record kid chat turns only. Logging is best-effort so a D1 hiccup never blocks
    // the assistant's reply.
    if (actor.role === 'kid') {
      const promptText = parsed.messages[parsed.messages.length - 1]?.text ?? '';
      const turnIndex = parsed.messages.filter((m) => m.role === 'user').length;
      const status = result.ok ? 'ok' : result.reason === 'rate_limited' ? 'rate_limited' : 'error';
      try {
        await recordKidChatLog(c.env.DB, {
          kidId: actor.id,
          conversationId: parsed.conversationId,
          turnIndex,
          promptText,
          replyText: result.ok ? result.reply : null,
          usedStarter: parsed.usedStarter,
          toolsUsed: result.toolsUsed,
          topic: classifyChatTopic(promptText, result.toolsUsed),
          status,
          toolRounds: result.toolRounds,
          latencyMs,
        });
      } catch (err) {
        console.error(
          JSON.stringify({
            event: 'chat_log_write_failed',
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      }
    }

    if (!result.ok) {
      if (result.reason === 'rate_limited') {
        return c.json({ error: 'chat_rate_limited' }, 429);
      }
      return c.json({ error: 'chat_failed' }, 502);
    }

    return c.json({ reply: result.reply });
  });

  return chat;
}
