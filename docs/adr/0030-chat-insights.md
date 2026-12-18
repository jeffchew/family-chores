# ADR 0030: Parent Chat insights for kid assistant activity

Status: **Accepted.**

## Context

[ADR 0029](0029-read-only-gemini-assistant.md) introduced a read-only Gemini assistant for parents and kids with zero database persistence. Parents now want visibility into how often their kids use the assistant, when they ask questions, what kinds of questions they ask, and what the assistant answers—without breaking kid sibling isolation ([ADR 0003](0003-auth-and-authorization.md)) or leaving the $0/month free tier ([ADR 0002](0002-hosting-and-budget.md)).

## Decision

### 1. Kids-only activity logging (`kid_chat_logs`, migration 0021)

- Add an additive table `kid_chat_logs` (migration `0021_chat_insights.sql`) with indexes on `(created_at DESC)`, `(kid_id, created_at DESC)`, and `(conversation_id, turn_index)`.
- Log **only kid sessions** (`actor.role === 'kid'`) on `POST /api/me/chat`. Parent chats—including chats sent while using "View as kid" preview, whose server session remains `parent` ([ADR 0007](0007-parent-preview-of-kid-view.md))—are never logged.
- Store each turn's prompt, assistant reply (null on error/rate-limit), `conversation_id`, 1-based `turn_index`, `used_starter`, `tools_used`, derived `topic`, `status`, `tool_rounds`, `latency_ms`, and `America/New_York` `local_day` and `local_hour`.
- Logging runs inside `try/catch` so a database hiccup never prevents the kid from receiving a chat reply.
- Kid transparency: the kid chat welcome screen and AI info popover explicitly note that parents can review chat activity.

### 2. Zero-cost topic tagging + on-demand Gemini theme summary

- Classify every kid turn deterministically at write time into one of six topics (`chores`, `balance`, `rewards`, `transfers`, `bonuses`, `general`) using the actual read-only tools Gemini invoked, with lightweight keyword fallback when no tool ran (0 extra LLM calls).
- Provide an optional, strictly **on-demand** parent endpoint (`POST /api/admin/chat-insights/digest`) that sends at most the 100 most recent kid questions in the selected window (display names, dates, topics, and question text—no emails, IDs, or sessions) to `gemini-3.5-flash-lite` for a concise Markdown briefing.

### 3. Parent-only API and lazy-loaded Carbon ECharts view

- Mount all insights endpoints under `/api/admin/chat-insights/*` (`GET /summary`, `GET /logs`, `POST /digest`, `DELETE /logs`) so `requireSameOrigin`, `requireSession`, `requireRole('parent')`, and the automated authorization matrix protect them automatically.
- Add a **Chat insights** link to the parent side navigation (`App.tsx`), lazy-loading `src/web/views/ChatInsights.tsx` and a reusable tree-shaken `echarts/core` wrapper (`src/web/components/EChart.tsx`) styled with `@carbon/echarts-theme` (`carbon-g10` / `carbon-g100`). Kids and normal app loads pay 0 KB for charting code.
- Include four Carbon-themed visualizations tailored to small household volume: stacked per-kid activity bar chart (daily for 7d/30d, weekly for 90d/all), clickable horizontal topic breakdown, 7 × 4 day-of-week × time-of-day heatmap, and starter-vs-custom split + conversation depth.
- Provide a parent-triggered cleanup action (`DELETE /api/admin/chat-insights/logs?olderThanDays=90`) to keep history bounded.

## Consequences

- Modifies [ADR 0029](0029-read-only-gemini-assistant.md): kid chat turns now write 1 row (+ 3 index entries) per turn (~200 writes/day even at 50 messages/day, < 0.2% of D1's 100k/day write cap).
- Every insights query is index-driven and row-capped (`EXPLAIN QUERY PLAN` verified in `tests/budget.test.ts`).
- `echarts` and `@carbon/echarts-theme` are pinned to exact versions in `package.json` and establish a reusable charting foundation for future household stats views.
