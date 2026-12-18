# ADR 0029: Read-only Gemini assistant via Carbon AI Chat

Status: **Accepted.**

## Context

Parents and kids want to ask natural-language questions about household history—for example, how many times a kid completed a specific chore, or every transfer between two kids—without adding custom report screens or paying for hosted analytics.

The feature must obey three existing constraints:

1. **$0/month budget ([ADR 0002](0002-hosting-and-budget.md)):** stay within Cloudflare Workers Free (10 ms CPU/request, 50 subrequests/request, 100k requests/day) and D1 Free (5M rows read/day, 100k writes/day, 0 extra writes).
2. **Server-enforced sibling isolation ([ADR 0003](0003-auth-and-authorization.md)):** kids may use the assistant too, and must only ever be able to search their own data (never another kid's balance, chores, or private history).
3. **Read-only safety:** the assistant must never mutate chores, approvals, balances, or settings.

## Decision

### 1. Backend: curated read-only tools over Gemini REST (`POST /api/me/chat`)

- Mount `POST /api/me/chat` behind `requireSameOrigin` and `requireSession` so both parents and kids can call it and the actor always comes from the session cookie.
- Call the Google AI Studio Gemini REST API directly (`gemini-3.5-flash-lite`) via `fetch()` with a Worker secret (`GEMINI_API_KEY`). No heavyweight SDK is bundled into the Worker, keeping active CPU well under 10 ms (network I/O wait does not count toward Workers CPU time).
- Pre-load a small, non-sensitive summary (display names and current balances—never emails, sessions, or avatars) into the system instruction so simple balance questions take one turn and name-to-ID resolution never wastes a tool round trip.
- Expose six read-only function-calling tools backed by `src/worker/repositories/chatQueries.ts`:
  - `query_chore_completions` (excludes withdrawn attempts, returns exact counts and per-chore breakdown)
  - `query_transfers` (supports pairwise `betweenKidIds` for parents; kid-scoped for kids)
  - `query_ledger`
  - `query_redemptions`
  - `query_adjustments_and_bonuses`
  - `list_chores_and_rewards`
- Expose an off-topic guardrail tool (`reject_off_topic`) alongside strict system-prompt scope rules: when a prompt is unrelated to Family Chores, the model invokes `reject_off_topic` and the Worker immediately short-circuits with a server-owned canned refusal without running database queries or a second Gemini round-trip.
- Cap the tool loop at 5 rounds, bound history to 12 turns in browser memory (0 D1 writes), and drive every query through existing kid-scoped indexes with explicit row caps.
- **Sibling isolation:** kids do not see cross-kid filter parameters in their tool schemas, their system prompt contains only their own account summary, and every repository function ignores caller-supplied kid IDs when `actor.role === 'kid'`, unconditionally scoping to `actor.id` (and showing received transfers only when `approved` and without the sender's private `review_comment`, matching [ADR 0021](0021-kid-to-kid-transfers.md)).

### 2. Frontend: Carbon AI Chat full-screen overlay from the header

- Add a Chat icon button (`HeaderGlobalAction` with Carbon's `Chat` icon) in the app header next to the profile menu for all signed-in users.
- Clicking it opens a lazy-loaded full-screen `@carbon/ai-chat` overlay (`ChatCustomElement`, `@carbon/ai-chat` + `@carbon/web-components`) so the chat bundle is only downloaded when opened.
- Carbon AI Chat inherits `--cds-*` theme tokens from `<Theme className="app-root">` (`g10`/`g100`), provides a Close (`X`) button in its header (plus `Escape` to close), and overrides `persistedState` to a no-op so shared devices never retain a conversation in `sessionStorage`.

### 3. Free-tier privacy trade-off

- Use Google AI Studio's free tier (`GEMINI_API_KEY` without a linked billing account) so total cost stays $0/month. The owner explicitly accepts Google's free-tier data terms for display names, chore titles, dates, and point amounts. Sensitive auth data (emails, session tokens, IP hashes, avatars) is never sent to Gemini.

## Consequences

- Zero new D1 tables, migrations, or writes; existing indexes serve every chat query without table scans.
- Text-to-SQL is avoided completely, eliminating SQL injection, accidental table scans, and accidental writes.
- Chat is online-only; when offline, the overlay stays usable to read existing messages and tells the user to reconnect before sending.
- Deploying to production requires setting `GEMINI_API_KEY` with `wrangler secret put`. Without it, the route returns `503 chat_unavailable` and the chat explains that setup is needed.
