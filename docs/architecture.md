# Architecture

Status: **v1, approved by owner 2026-11-23.** Describes how the product in [spec.md](spec.md) is built. Decisions and their reasoning are in [adr/](adr/). Delivery order is in [roadmap.md](roadmap.md).

## 1. Stack

| Layer | Choice |
|---|---|
| Language | TypeScript |
| Frontend | React + Vite, Carbon v12 alpha (`@carbon/react@2.0.0-alpha.13`, `@carbon/styles@2.0.0-alpha.12`, pinned exactly, plus `sass`, and `@carbon-labs/react-theme-settings@0.30.0` for the theme switcher, ADR 0015) |
| API | Hono on a Cloudflare Worker |
| Database | Cloudflare D1 (SQLite) |
| Hosting | One Worker with Static Assets, at `chores.example.com` |
| PWA | Service worker and manifest via `vite-plugin-pwa` (Workbox) |
| Email | Cloudflare Email Service `send_email` binding (see [ADR 0001](adr/0001-email-code-sign-in.md)) |
| Push | Firebase Cloud Messaging HTTP v1 to the Capacitor Android APK ([ADR 0028](adr/0028-push-notifications.md)) |
| Tests | Vitest, `@cloudflare/vitest-plugin`, Playwright, axe |
| Deploy | Cloudflare Workers Builds (see [ADR 0004](adr/0004-deploy-pipeline.md)) |

## 2. Topology

```mermaid
flowchart LR
  B[Browser PWA / Android APK<br/>Carbon UI + service worker] -->|same origin| W[Worker<br/>chores.example.com]
  W -->|static asset hits| A[(Static Assets)]
  W -->|/api/* via Hono| D[(D1 production)]
  W -->|send_email| E[Email Service]
  W -->|FCM HTTP v1| F[Firebase Cloud Messaging]
```

- One Worker serves the SPA and the API from one origin. No CORS. Cookies are `HttpOnly; Secure; SameSite=Strict`.
- Recurring occurrences are generated lazily when a kid's chores are read. There is no cron job, so nothing runs when nobody opens the app and there is nothing extra to deploy or pay for. Generation is idempotent (unique keys). `refreshKidOccurrences` (repositories/choreOccurrences.ts) does both steps for one kid in one batch: `INSERT OR IGNORE` of what `occurrencesFor` plans, then expiry of open recurring rows whose last day has passed, except rows with a pending submission, which stay reviewable.
- A staging D1 database serves previews and local development. Previews never bind production data (see ADR 0004).

## 3. Data model

All money is **integer cents**. All timestamps are UTC epoch seconds. Period keys and due dates use `America/New_York` local dates (`YYYY-MM-DD`).

```mermaid
erDiagram
  users ||--o{ sessions : has
  users ||--o{ push_tokens : registers
  users ||--o{ login_challenges : requests
  users ||--o{ chore_assignments : "assigned to"
  chore_templates ||--o{ chore_assignments : instantiated
  chore_assignments ||--o{ chore_occurrences : generates
  chore_occurrences ||--o{ chore_submissions : attempts
  users ||--o{ point_ledger : owns
  rewards ||--o{ reward_redemptions : requested
  users ||--o{ reward_redemptions : requests
```

| Table | Key columns | Notes |
|---|---|---|
| `users` | `id`, `role` (`parent`/`kid`), `display_name`, `email` (unique, not null), `active`, `shop_open` (default 1), `balance_cents`, `reserved_cents`, `savings_cents` | `balance_cents`, `reserved_cents`, and `savings_cents` are cached projections of `point_ledger`, pending reservations, and `savings_ledger`. `shop_open` is that kid's shop switch ([ADR 0011](adr/0011-per-kid-shop-switch.md)). |
| `sessions` | `id_hash`, `user_id`, `device_label`, `expires_at`, `revoked_at`, `last_seen_at` | Opaque random token, stored hashed. Revocable. |
| `push_tokens` | `token` (primary key), `user_id`, `session_hash`, `updated_at` | FCM device registration tokens ([ADR 0028](adr/0028-push-notifications.md), migration 0018). Tied to a session so sign-out or device revocation stops pushes immediately, and upserting on `token` reassigns a shared phone to whoever just signed in. |
| `login_challenges` | `id`, `email`, `code_hmac`, `expires_at`, `attempts`, `consumed_at`, `created_at`, `ip_hash` | Single use. Drives per-email and per-IP rate limits. |
| `chore_templates` | `id`, `title`, `description`, `value_cents`, `max_per_period` (default 1), `icon` (optional key, [ADR 0009](adr/0009-chore-icons.md)), `archived` | Reusable definition. |
| `chore_assignments` | `id`, `template_id`, `kid_id`, `kind` (`recurring`/`adhoc`), `cadence_json`, `due_on`, `starts_on`, `ends_on`, `value_cents` (nullable per-kid override), `archived` | One per kid. "Both kids" creates two rows. `value_cents` is `NULL` by default so kids earn `chore_templates.value_cents`; setting it overrides that kid's payout. |
| `chore_occurrences` | `id`, `assignment_id`, `kid_id`, `period_key`, `due_on`, `status` (`open`/`expired`/`done`) | Unique on `(assignment_id, period_key)`. |
| `chore_submissions` | `id`, `occurrence_id`, `kid_id`, `seq`, `client_id`, `submitted_at`, `device_submitted_at`, `kid_comment`, `status` (`pending`/`approved`/`rejected`), `reviewed_by`, `reviewed_at`, `review_comment`, `cents_awarded`, `withdrawn_at`, `dismissed_at` | Append-only history. `withdrawn_at` marks a kid's Undo (ADR 0014). `dismissed_at` was added by migration 0010 for a Dismiss button that ADR 0018 removed; nothing reads or writes it now. Unique on `(occurrence_id, seq)` and on `client_id` (idempotency). |
| `point_ledger` | `id`, `kid_id`, `delta_cents`, `type` (`chore`/`redemption`/`adjustment`/`refund`), `ref_type`, `ref_id`, `reason`, `note`, `actor_id`, `created_at` | **Append-only. No UPDATE or DELETE.** `reason` is required for `adjustment`. Unique on `(type, ref_type, ref_id)`. |
| `adjustments` | `id`, `kid_id`, `delta_cents` (never zero), `reason`, `note`, `client_id` (unique, idempotency), `actor_id`, `created_at` | One row per parent add or deduct ([ADR 0020](adr/0020-ad-hoc-adjustments.md), migration 0012). Never changed or deleted. Each row has one matching `point_ledger` row (`type = 'adjustment'`, `ref_type = 'adjustment'`, `ref_id` = its id). |
| `transfers` | `id`, `from_kid_id`, `to_kid_id`, `amount_cents` (at least 1), `status` (`pending`/`approved`/`rejected`/`cancelled`), `comment`, `review_comment`, `client_id` (unique, idempotency), `requested_at`, `reviewed_by`, `reviewed_at`, `cancelled_at` | One kid-to-kid request ([ADR 0021](adr/0021-kid-to-kid-transfers.md), migration 0014). Only `pending` rows count in the sender's `users.reserved_cents`. Each approved row has two `point_ledger` rows (`type = 'adjustment'`, `ref_type` `transfer_out` and `transfer_in`, `ref_id` = its id). Never deleted. |
| `rewards` | `id`, `title`, `description`, `price_cents`, `daily_limit` (default 1), `icon` (optional key), `archived` | [ADR 0010](adr/0010-rewards-shop.md). The daily limit is per kid per New York day and is enforced when a kid requests (ADR 0019). |
| `reward_kids` | `reward_id`, `kid_id` (primary key together) | Which kids can see a reward. Kid routes filter on it. |
| `reward_redemptions` | `id`, `reward_id`, `kid_id`, `cost_cents_snapshot`, `status` (`pending`/`approved`/`rejected`/`cancelled`), `requested_at`, `requested_on` (New York day, for the daily limit), `client_id` (unique, idempotency), `requested_by` (the parent when buying from View as kid), `kid_comment`, `reviewed_by`, `reviewed_at`, `review_comment`, `cancelled_at` | Price snapshotted at request time ([ADR 0019](adr/0019-buying-rewards.md), migration 0011). Only `pending` rows count in `users.reserved_cents`. |
| `user_avatars` | `user_id` (primary key), `content_type` (`image/webp`, `image/jpeg` or `image/png`), `bytes` (BLOB, at most 100 KB), `updated_at` | One profile picture per person ([ADR 0026](adr/0026-profile-images.md), migration 0016). `updated_at` is the picture's version, used as `?v=` in the image URL. Kept apart from `users` so the picture does not ride along on every request. |
| `kid_chat_logs` | `id`, `kid_id`, `conversation_id`, `turn_index`, `prompt_text`, `reply_text`, `used_starter`, `tools_used`, `topic`, `status`, `tool_rounds`, `latency_ms`, `local_day`, `local_hour`, `created_at` | Kids-only chat activity log for parent **Chat insights** ([ADR 0030](adr/0030-chat-insights.md), migration 0021). Parent chats are never recorded. `local_day` and `local_hour` use `America/New_York`. |
| `investments` | `id`, `kid_id`, `principal_cents`, `duration_days`, `bonus_bps`, `bonus_cents`, `maturity_cents`, `status` (`active`/`redeemed`/`cancelled`), `funding_source` (`spendable`/`savings`), `payout_destination` (`spendable`/`savings`/null), `is_gift` (0/1), `gift_note`, `gift_dismissed_at`, `created_at`, `matures_at`, `resolved_at`, `created_by`, `resolved_by`, `client_id` (unique) | Fixed-term Time Vault (CD) investments ([ADR 0034](adr/0034-kid-investments.md), [ADR 0035](adr/0035-kid-savings-account.md), migrations 0023, 0024, 0037 and 0038; parent-gifted vaults: [ADR 0045](adr/0045-parent-gifted-time-vaults.md)). Principal and bonus moves append to `point_ledger` or `savings_ledger` depending on `funding_source` / `payout_destination`. |
| `savings_ledger` | `id`, `kid_id`, `delta_cents`, `type` (`deposit`/`withdraw`/`interest`/`cd_buy`/`cd_redeem`), `ref_type`, `ref_id`, `client_id` (unique), `actor_id`, `created_at` | **Append-only. No UPDATE or DELETE.** Source of truth for `users.savings_cents` and lazy time-weighted weekly average interest calculations ([ADR 0035](adr/0035-kid-savings-account.md), migration 0024). Unique on `(kid_id, type, ref_type, ref_id)`. |
| `savings_goals` | `id`, `kid_id`, `kind` (`amount`/`reward`), `reward_id` (null for an amount goal), `title`, `target_cents`, `target_date` (New York `YYYY-MM-DD`), `status` (`active`/`completed`/`cancelled`), `created_at`, `resolved_at`, `created_by`, `resolved_by`, `client_id` (unique) | **Built** ([ADR 0041](adr/0041-savings-goals-and-forecast.md), migration 0034). One active goal per kid, enforced by a partial unique index. Mutable, and never writes `point_ledger` or `savings_ledger`. Progress is `savings_cents` plus active Time Vaults (principal while they run, payout once matured). A reward goal's target is the live `rewards.price_cents`; `target_cents` is only the price when it was set. |

Each kid's shop switch is `users.shop_open` ([ADR 0011](adr/0011-per-kid-shop-switch.md)). The older store-wide `shop_enabled` key in `app_meta` is no longer read.

An adjustment is not linked to a submission (ADR 0020). That optional link was dropped.

### 3.1 Invariants

Each is enforced by a single atomic `db.batch()` and covered by tests.

- I1. `users.balance_cents` equals `SUM(point_ledger.delta_cents)` for the kid.
- I2. `users.reserved_cents` equals the sum of `cost_cents_snapshot` for the kid's pending redemptions plus the `amount_cents` of the kid's pending outgoing transfers (ADR 0021).
- I3. A redemption, transfer, Savings deposit, or Spendable-funded investment buy requires `balance_cents - reserved_cents >= cost`. A parent deduct is held to the same limit (ADR 0020), so no balance goes negative.
- I4. Approving a submission atomically: updates the submission, updates the occurrence, inserts the ledger row, and updates the balance. Approving twice is a no-op, enforced by the ledger unique key.
- I5. Submission count with `pending` or `approved` status for an occurrence never exceeds `max_per_period`. Checked inside the same batch as the insert.
- I6. Ledger rows (`point_ledger` and `savings_ledger`) are never updated or deleted.
- I7. `users.savings_cents` equals `SUM(savings_ledger.delta_cents)` for the kid and is always `>= 0` ([ADR 0035](adr/0035-kid-savings-account.md)).

### 3.2 Indexes

Chosen so every common read is index-driven (see section 6).

| Index | Serves |
|---|---|
| `chore_occurrences (kid_id, due_on)` | Kid dashboard |
| `chore_submissions (status, submitted_at)` | Parent approval queue |
| `chore_submissions (kid_id, submitted_at DESC)` | Kid history |
| `point_ledger (kid_id, created_at DESC)` | Ledger and history, paginated |
| `reward_redemptions (status, requested_at)` and `(kid_id, requested_at DESC)` | Queue and history |
| `reward_redemptions (kid_id, reward_id, requested_on)` | Daily limit count |
| `sessions (id_hash)`, `users (email)` | Auth |
| `push_tokens (user_id)`, `push_tokens (session_hash)` | Push token lookup and sign-out cleanup |
| `kid_chat_logs (created_at DESC)`, `(kid_id, created_at DESC)`, `(conversation_id, turn_index)` | Parent Chat insights rollups, log paging, and age-based pruning |
| `investments (kid_id, status, matures_at)` | Kid active/ready Time Vaults, Investment Insights, and History & ledger |
| `savings_ledger (kid_id, created_at, id)` | Kid Savings summary, lazy weekly interest evaluation, Insights, and Activity |
| `savings_goals (kid_id) WHERE status = 'active'` (unique), `(kid_id, created_at DESC)`, `(kid_id, resolved_at DESC, id DESC) WHERE status <> 'active'` | One active goal per kid, the active-goal read, and the recent resolved goals list without a temp B-tree sort (migrations 0034, 0035) |

## 4. Authentication and authorization

### 4.1 Sign-in flow

```mermaid
sequenceDiagram
  participant U as User
  participant W as Worker
  participant D as D1
  participant E as Email
  U->>W: POST /api/auth/request {email}
  W->>D: lookup user, rate-limit check
  W->>E: send 6-digit code (only if registered)
  W-->>U: 200 generic message (always)
  U->>W: POST /api/auth/verify {email, code}
  W->>D: compare HMAC, attempts, expiry, single use
  W->>D: create session
  W-->>U: Set-Cookie session (HttpOnly, Secure, SameSite=Strict)
```

- Codes are 6 digits, valid 10 minutes, 5 attempts, single use. Only an HMAC is stored.
- Rate limits live in D1: per email and per IP hash.
- The response to the request step is identical whether or not the email is registered.

### 4.2 Server-side isolation

1. The actor comes only from the session. Kid routes live under `/api/me/*` and the server injects the actor ID. A kid-facing route never accepts a `kid_id`.
2. A repository layer takes a typed `Actor`. Kid-scoped functions append `WHERE kid_id = actor.id` themselves. A lint rule forbids raw `db.prepare` outside the repository layer.
3. `requireRole('parent')` guards `/api/admin/*`.
4. A kid asking for a sibling's resource gets **404**, not 403.
5. Mutating requests check `Origin`. Money-affecting POSTs require an idempotency key.
6. **Authorization matrix test**: every route is enumerated from the router and exercised as anonymous, kid A, kid B, and parent, against own and sibling resources. A route without a matrix entry fails CI.

## 5. Recurrence engine

A pure function `occurrencesFor(assignment, now, tz)` returns the occurrences that should exist.

- Input is an injected clock, so tests cover DST transitions, month ends, and Monday week starts.
- Output uses a deterministic `period_key` (`2026-11-23` for daily, `2026-W48` for weekly, `2026-11` for monthly). A unique constraint makes generation idempotent.
- Expiry: an occurrence whose period has ended and has no pending submission becomes `expired`. A pending one stays reviewable.
- Past days (ADR 0012): `GET /api/me/chores` and `GET /api/admin/kids/:id/chores`, the money `GET /api/admin/kids/:id/balance` take `?date=YYYY-MM-DD`, within today and the previous 30 days (`resolveChoreDate`, 400 otherwise). `refreshKidOccurrences` inserts that day's occurrences, with rows whose `due_on` is before today inserted as `expired`. `listKidChoresOnDay` returns them in any status. Past days can be completed late (ADR 0014).

- Submitting (I5): `POST /api/me/chores/:id/submit` with `{clientId, comment?}` runs `submitChore`, one `INSERT ... SELECT` that checks the occurrence is the kid's, not archived, not older than 7 days (`LATE_SEND_DAYS`; ad-hoc chores have no day) and under the cap, with any status including `expired` (ADR 0014), takes the next `seq`, and does nothing on a repeated `client_id`. A repeat of the same kid's `client_id` answers 200 (`replay`), a new submission 201, an archived, too old or full chore 409 (`not_open`, `cap_reached`), and a parent or someone else's id 404. `KidChore.lastSubmission` carries the latest attempt for the screen, plus `pending`, `approved` and `undoSubmissionId`. Approving a late send flips an `expired` occurrence to `done`. Undo (ADR 0014): `POST /api/me/submissions/:id/withdraw` (and the parent twin `POST /api/admin/kids/:id/submissions/:submissionId/withdraw`) runs `withdrawSubmission`, which only touches a pending row of that kid, sets `status = 'rejected'` and `withdrawn_at` (migration 0009) and answers 404 or 409 `not_pending` otherwise. The screens skip withdrawn rows. Kid Home history (ADR 0018): `listKidHomeItems` returns waiting rows plus approved and latest-attempt refused rows from the last 30 days (at most 200), waiting first, then newest review first. The screen pages them with the Carbon `Pagination` component. `migrations/0007_ledger.sql` creates `point_ledger`.
- Approving (I1, I4, I6): `POST /api/admin/submissions/:id/approve` runs `approveSubmission` as one `db.batch()`. (1) `UPDATE chore_submissions` to approved `WHERE status='pending'`, copying the template value into `cents_awarded`; this is the guard, so a second approve changes 0 rows. (2) `INSERT INTO point_ledger ... SELECT` the approved row with `cents_awarded > 0`, `ON CONFLICT DO NOTHING`. (3) Recompute `users.balance_cents` as the ledger sum, never as an addition. (4) Mark the occurrence done once approvals reach the cap. No changes in step 1 gives 404 (unknown) or 409 `not_pending`. Rejecting is a single guarded `UPDATE` and writes nothing to the ledger.
- Buying (ADR 0019, I2/I3/I4): `POST /api/me/rewards/:id/request` with `{clientId, comment?, date?}` (`date` is today or up to 7 days back, ADR 0022, stored as `requested_on`; otherwise 400) runs `requestRedemption`, one guarded `INSERT ... SELECT` that checks the shop is open, the reward is the kid's and not archived, the available money (`balance_cents - reserved_cents`) covers the price and the daily limit (pending and approved rows of that New York day) is not reached; a repeated `client_id` does nothing. Answers 201, 200 (`replay`), 409 `shop_closed`, `insufficient` or `limit_reached`, 404 otherwise. `POST /api/me/redemptions/:id/cancel` runs `cancelRedemption` (pending rows of that kid only, 409 `not_pending` otherwise). The parent preview twins are `POST /api/admin/kids/:id/rewards/:rewardId/request` and `POST /api/admin/kids/:id/redemptions/:redemptionId/cancel`, stamped with `requested_by`. `POST /api/admin/redemptions/:id/approve` runs `approveRedemption` as one `db.batch()`: mark approved only if still pending and the balance covers the snapshot price, insert the negative `point_ledger` row (`type = 'redemption'`), recompute `balance_cents` and `reserved_cents`. No change gives 404, 409 `not_pending` or 409 `insufficient`; `/reject` only releases the reservation. `GET /api/me/rewards` and `GET /api/admin/kids/:id/rewards` return `{rewards, shopEnabled, availableCents, reservedCents, pending, bought}` for the day in the optional `?date=` (today to 30 days back, else 400; `reservedCents` covers every waiting purchase and transfer); the Home routes return `purchases` through `kidHomePayload`, each with an `at` time, and `GET /api/admin/home` adds `pendingRedemptions` per kid.
- Adjustments (ADR 0020, I1/I4): `POST /api/admin/kids/:id/adjustments` with `{clientId, direction: 'add'|'deduct', amountCents 1..100000, reason (1..100), note? (..500)}` runs `adjustKidMoney`, one `db.batch()`: a guarded insert (active kid; a deduct must fit `balance_cents - reserved_cents`; `ON CONFLICT (client_id) DO NOTHING`), the ledger insert, and the balance recompute. Answers 201, 200 (`replay`), 400 `invalid_input`, 404 `not_found`, 409 `insufficient`; 403 for a kid. `listKidAdjustments` feeds Home (last 30 days, at most 200).
- Transfers (ADR 0021, I1/I2/I3/I4): `GET /api/me/transfer-recipients` returns `{recipients: [{id, displayName}]}`, the other active kids and nothing more. `POST /api/me/transfers` with `{toKidId, amountCents 1..100000, comment? (..500), clientId}` runs `requestTransfer`, one guarded `INSERT ... SELECT` (sender is the session kid, recipient is another active kid, available money covers the amount; `ON CONFLICT (client_id) DO NOTHING`) plus a `reserved_cents` recompute in one `db.batch()`. Answers 201, 200 (`replay`), 400 `invalid_input`, 404 `not_found` (also for a parent), 409 `insufficient`. `POST /api/me/transfers/:id/cancel` runs `cancelTransfer` (the sender's pending rows only, 409 `not_pending` otherwise). `POST /api/admin/transfers/:id/approve` runs `approveTransfer` as one `db.batch()`: mark approved only if still pending, the sender's balance covers the amount and the recipient is an active kid, insert the two ledger rows, recompute both balances and the sender's `reserved_cents`. No change gives 404, 409 `not_pending`, `insufficient` or `recipient_unavailable`; `/reject` only releases the reservation. Reserved sums go through `recomputeReservedSql` (`repositories/reserved.ts`). The Home routes return `transfers` through `kidHomePayload` (`listKidTransfers`, last 30 days; a received row only once approved, a cancelled row never), and `GET /api/admin/home` adds `pendingTransfers` per kid, under the sender.
- Chore lists: `listCurrentKidChores` returns open occurrences plus done ones that are still due today (or ad-hoc ones reviewed in the last 24 hours), so approved chores stay visible. Expiry settles an occurrence with an approved submission as done, never expired.

## 6. Free-tier budget guardrails

Limits verified against Cloudflare documentation at the time of writing. Re-check before relying on them.

| Resource | Free limit | Expected use |
|---|---|---|
| Worker requests | 100,000/day | A few hundred/day |
| Worker CPU | 10 ms per request | Auth uses HMAC, not slow password hashing |
| D1 rows read | 5M/day | Small, index-driven |
| D1 rows written | 100k/day | Tens to low hundreds |
| D1 size | 500 MB per DB | Megabytes |
| D1 queries per invocation | 50 (a `batch()` counts as 1) | At most about 6 |
| Workers Builds | 3,000 minutes/month | A few dozen |

Over-limit behavior on the free plan is errors until the daily reset at 00:00 UTC, not billing, provided the account stays on the free plan.

Guardrails:

- Query budget of about 6 per request, using `batch()`.
- CI asserts `meta.rows_read` and `meta.rows_written` for key endpoints on a seeded dataset, and that `EXPLAIN QUERY PLAN` shows no table scans on large tables.
- Cursor-based pagination everywhere. No unbounded `SELECT`.
- A usage-check script (`scripts/check-usage.js`, `npm run usage`) that reads D1 analytics, plus a manual dashboard check in [runbook.md](runbook.md).

## 7. PWA and caching

- **Precache** the app shell with hashed assets.
- **API GETs** ([ADR 0023](adr/0023-offline-reads-and-queue.md)): `src/web/offline/offlineReads.ts` asks the Worker first, saves the answer in IndexedDB, and falls back to the last saved answer when the Worker cannot be reached. This lives in the app, not in a service-worker runtime cache, because the HttpOnly session cookie means a service worker cannot tell whose response it holds.
- **Privacy**: saved answers are keyed by user ID, and are wiped on sign-out and on a 401 from `/api/me`. The queue is kept per user and is only ever sent by its owner.
- **Offline queue**: only kid "I did it" submissions, stored in IndexedDB (`offlineStore.ts`) with a client-generated ID. Replayed in order when online (`offlineQueue.ts`, `offlineSync.ts`). The server declines duplicates and over-cap items and the app reports the result per item.
- **Updates** ([ADR 0027](adr/0027-update-prompt.md)): a new build downloads in the background and waits. A Carbon toast (`UpdatePrompt.tsx`) offers an Update button that switches to it and reloads. The app checks for a newer build every hour while visible, and whenever it returns to the foreground or comes back online (throttled to at most once a minute).

## 8. Carbon v12 alpha setup and view mapping

- Pin exact versions (no `^`). Alphas can break between releases.
- Import styles through `@use '@carbon/react'`, with a `Theme` at the root.
- All Carbon usage goes through plain imports. Only composed, repeated pieces get a thin wrapper in `src/web/components/`. Upgrading to GA is a version bump plus typecheck and E2E.
- **Use the Carbon MCP server where possible** (`docs_search`, `code_search`, `get_charts`, `code_audit`) to look up components, props, tokens, icons and accessibility guidance, and to audit new UI code. Prefer it over memory, because the alpha API differs from v11. Where the MCP result and the pinned alpha disagree, the pinned version wins.

| View | Carbon components |
|---|---|
| App shell | Carbon UI Shell (ADR 0025): `Header` with the app name and, at the right, a round profile button (`components/ProfileMenu.tsx`, a Carbon `Popover`; `components/Avatar.tsx` draws the picture or the initials). The menu holds the person, the theme switcher (ADR 0015), My settings, Sign out and, for parents only after a divider, "View as <kid>" links (a preview that shows what the kid sees and allows every kid action, ADR 0022). The `SideNav` is for parents only: a drawer that slides over the content, so the page keeps the full width on a phone. It holds Home, Manage chores, Manage rewards, Manage people and App settings. A kid gets no side nav, hamburger or content margin. My settings (`views/settings/MySettings.tsx`) splits Profile image, Notifications (APK only, ADR 0028) and My devices into a Carbon `ContentSwitcher`; the crop dialog is `components/AvatarCropModal.tsx` (`react-easy-crop`, ADR 0026); Manage people (`views/people/People.tsx`) lets a parent set a kid's picture; App settings (`views/settings/AppSettings.tsx`) holds the family switches and the "API online" tag. A kid's screens (Home, Chores, Rewards, Investments) are tabs in `KidScreens.tsx`, also used for the preview, where a banner above it reads "Viewing as <name>" with an Exit button. Home (`views/home/KidHome.tsx` for a kid and `views/home/ParentHome.tsx` for a parent, sharing the card in `components/homeCards.tsx`, ADR 0016) is the landing screen for both roles (ADRs 0016, 0017 and 0018): `GET /api/me/home`, `GET /api/admin/kids/:id/home` and `GET /api/admin/home` read it. A parent approves or rejects chores and reward requests on its cards through the decision routes (there is no Review screen). A kid sees a paged 30-day history there (ADR 0018) that merges chores, reward requests, adjustments (ADR 0020) and transfers (ADR 0021); there is no Dismiss. A kid also gets a Send money button beside the balance (`views/home/SendMoneyModal.tsx`, also shown in a parent's preview, which uses the `/api/admin/kids/:id/...` twin routes). Parents get Add money and Deduct money icon buttons beside the balance (`views/home/AdjustMoneyModal.tsx`). The Investments tab (`views/investments/Investments.tsx`) shows Savings, Time Vaults, and the Goal pane (`views/goals/GoalPane.tsx`) in a `ContentSwitcher`; goals are set and edited through `views/goals/GoalSetDialog.tsx` (ADR 0041). The bottom tab pattern for kids may come later |
| Sign-in | `Form`, `TextInput`, `Button`, `InlineNotification`, `InlineLoading` |
| People and devices | `Toggle`, `Select`, `Tag`, `StructuredList` |
| Kid dashboard | `Tile`, `ClickableTile`, `Tag`, `ProgressBar`, `Button` |
| Approval queue | `DataTable` with batch actions, `Modal` (comment), `InlineNotification` |
| Chore builder | `Form`, `TextInput`, `Select`, `RadioButtonGroup`, `Checkbox`, `DatePicker`, `NumberInput` |
| Rewards store | `Tile` grid (kid), `DataTable` with `Toggle` (parent) |
| Ledger and history | `DataTable` with pagination, `Tag`, `Accordion` for row detail |
| Feedback | `ToastNotification`, `SkeletonText`, offline `InlineNotification` |

Accessibility is required in every view: keyboard operable, managed focus in modals, and automated axe checks (`e2e/accessibility.spec.ts` via Playwright and `@axe-core/playwright`, run in CI). Every screen has exactly one `h1`: parent pages show it as the title, and the kid frame has a visually hidden one that names the open screen. The avatar initials are drawn by CSS from a `data-initials` attribute so they do not count as text that the profile button's accessible name must match.

## 9. Testing and verification

| Level | Tooling | Covers |
|---|---|---|
| Unit | Vitest | Recurrence engine, money formatting, cap logic |
| Integration | Vitest + `@cloudflare/vitest-plugin` | Real D1 against migrations, authorization matrix, ledger invariants (property test, which also runs savings-goal actions and checks that they write no money, [ADR 0041](adr/0041-savings-goals-and-forecast.md)), concurrency (double approval, double redemption) |
| Budget | Vitest | `rows_read`, `rows_written`, `EXPLAIN` assertions |
| End-to-end | Playwright (`playwright.config.ts`, `e2e/`), desktop (`1280x800`) and mobile (`390x844`) viewports against the built Worker and an isolated local D1 (`scripts/e2e-server.js`) | Email-code sign-in and sign-out, simultaneous parent + two kid contexts with sibling isolation, rewards purchase and View as kid, offline reads and "I did it" queue replay, a kid savings goal from set to celebrate and cancel (`e2e/goals.spec.ts`) |
| Accessibility | Playwright + `@axe-core/playwright` (`e2e/accessibility.spec.ts`), run in CI | Sign-in plus parent and kid screens and dialogs, dark and light themes, desktop and mobile viewports |
| PWA | Lighthouse, run by hand on the live site | Installability, accessibility, best practices and SEO |
| CI | GitHub Actions (light) and local pre-push hook | `npm run check`, commitlint, dependency audit, secrets scan, build, plus `npm run test:e2e` on `main` and PRs labelled `e2e` |

The staged plan for measuring coverage and closing the remaining gaps is in [test-plan.md](test-plan.md).

### 9.1 Code quality gates

Decision and rationale: [ADR 0006](adr/0006-commit-conventions-and-code-quality.md). Every gate runs locally first. CI repeats them as a backstop.

| Gate | Tool | Enforces | Runs |
|---|---|---|---|
| Commit messages | commitlint with `@commitlint/config-conventional` | Conventional Commits, scope list, header length | `commit-msg` hook, CI |
| Hook runner | Husky and lint-staged | Fast fixes on staged files only | `pre-commit` |
| Types | TypeScript `strict`, separate configs for `src/web`, `src/worker`, `tests/`, and `e2e/` | No implicit any, no unchecked index access | `pre-push`, CI |
| Lint | ESLint flat config, `typescript-eslint`, `react-hooks`, `jsx-a11y` | Correctness, hook rules, static accessibility | `pre-commit`, `pre-push`, CI |
| Repository-layer rule | ESLint `no-restricted-syntax` | No `db.prepare` or `db.batch` outside `src/worker/repositories` (ADR 0003) | `pre-push`, CI |
| Format | Prettier plus `.editorconfig` | One style, no style debates in review | `pre-commit` |
| Styles | Stylelint with an SCSS config | Carbon token use, no stray hard-coded colors or spacing | `pre-commit`, CI |
| Docs | markdownlint-cli2 and a small link check | Valid Markdown, no broken relative links, every file in `docs/` is linked from the README or another doc | `pre-commit` (staged), `pre-push` |
| Migrations | Small script over `migrations/*.sql` | Additive only: rejects `DROP` and `RENAME` unless an ADR waiver is referenced in the file header | `pre-push`, CI |
| Secrets | gitleaks | No tokens, keys, or real household data patterns in git | `pre-commit` (if installed), CI |
| Dependencies | `npm audit --audit-level=high`, exact version pins | Known vulnerabilities, reproducible installs | CI |
| Runtime and line endings | `.nvmrc` plus `engines`, `.gitattributes` | Same Node locally and in Workers Builds, LF endings | Always |

Candidates held back until they earn their place: `knip` for unused files and exports, and a bundle-size budget.

## 10. Repository layout

```text
docs/
  spec.md  architecture.md  roadmap.md  runbook.md  android-app.md  adr/
src/shared/   # Runtime-agnostic pure logic shared by web and Worker (goalPlanner, categories, investments, savings, soundCatalog, legacySounds)
src/web/      # React + Carbon app (main.tsx, App.tsx, KidScreens.tsx, styles.scss, api.ts barrel)
  api/           # Domain-split fetch client and API response types (client, core, chat, insights, savings, achievements, goals, profiles)
  components/    # Shared UI components (Card, Avatar, AvatarPicker/Editor/CropModal, DeviceList, homeCards, habitHelpers, IconBadge, EChart, ProfileMenu, ComposeNoteModal, DayNavigator, etc.)
  hooks/         # Shared React hooks (useSession, useOfflineSync, useBackHistory, useActiveKids, useCalendarPendingMarks, useClientIds, useStaleRefresh)
  offline/       # IndexedDB read cache, offline write queue, sync replay, and SW recovery (ADR 0023)
  lib/           # Browser helpers and device bridges (format, icons, categories UI metadata, sounds player, investments/savings UI helpers, push)
  styles/        # Feature-scoped Sass partials imported by styles.scss (_shell, _home-and-cards, _insights-and-history, _investments, _achievements, _goals, _rewards-and-profiles)
  views/         # Feature-grouped screens (home/, chores/, rewards/, investments/, goals/, achievements/, insights/, people/, settings/, plus SignIn & AssistantModal)
src/worker/   # Hono API, repositories, domain logic, and services (index.ts, bindings.ts, middleware.ts, actor.ts)
  routes/        # Domain-paired HTTP handlers (auth, me, admin, home, chores, rewards, transfers, adjustments, savings, investments, goals, achievements, insights, profiles, chat, adminReview, adminHistory, adminChatInsights, androidRelease, diagnostics, helpers, media)
  repositories/  # The only place SQL lives (users, sessions, push_tokens, login challenges, chores, rewards, transfers, adjustments, achievements/Admin/Claims, insights/investmentInsights, history/ledger, etc.)
  domain/        # Worker-only pure logic (clock, dateRange, recurrence, goals, goalNudge, achievements, insights, investments/savings ledger helpers, choreTiers, categories validators, profiles)
  services/      # External & infra integrations (crypto, demo, deviceLabel, gemini, mailer, notify, push)
migrations/   # D1 SQL migrations (additive only)
tests/        # Vitest suites organized by target: worker/ (auth, chores, rewards, money, goals, achievements, insights, system), web/, ui/ (mirroring src/web/views + components), and scripts/
e2e/          # Playwright browser tests and axe-core checks against the built Worker and an isolated local D1 (playwright.config.ts)
scripts/      # Permanent build, deploy, backup, usage, local seed, E2E server and repo-check scripts (see the header comment in each)
.husky/       # Git hooks
```

Root config: `vitest.config.ts`, `playwright.config.ts`, `commitlint.config.js`, `eslint.config.js`, `.prettierrc`, `.editorconfig`, `.gitattributes`, `.nvmrc`, `.stylelintrc.json`, `.markdownlint-cli2.jsonc`, `.gitleaks.toml` if rules need tuning.

Navigation inside the signed-in shell is plain React state, not a router, because Phase 2 has two views and no deep links. Add a router (with an ADR) when views need URLs.

Sign-in implementation notes (Phase 2): the session cookie is `__Host-session` (Secure, Path=/, HttpOnly, SameSite=Strict). Only a hash of the cookie token and of each login code is stored. Rate limits are 5 requests per email and 20 per IP per 15 minutes, counted from `login_challenges` rows (rows are written even for unregistered emails so probing is limited too). Only the newest code for an email is valid, and each code allows 5 wrong guesses, enforced by one atomic `UPDATE ... RETURNING`.

API surface (Phase 2). Guards are attached by path prefix in `src/worker/index.ts`, so a route added under a prefix is protected automatically, and `tests/worker/auth/authorization-matrix.test.ts` calls every registered route as anonymous, kid A, kid B and a parent and fails if a route has no rule.

| Prefix | Who | Routes |
|---|---|---|
| `/api/health`, `/api/auth/*` | Anyone | health, `GET mode`, `POST request`, `POST verify`, `POST demo` (returns `404` unless `DEMO_MODE = "true"`) |
| `/api/me/*` | Any signed-in person | `GET /` (who am I: `id`, `role`, `displayName`, `avatarVersion`, `timeZone`, plus `isDemo` and `demoPersona` when `DEMO_MODE = "true"`), `POST /demo-switch` (instant persona switch in demo mode; `404` otherwise), `GET`, `PUT` and `DELETE /avatar` (my profile picture, ADR 0026; `PUT` takes the raw image body, at most 100 KB, and answers `{avatarVersion}`; upload/delete blocked with `403 demo_uploads_disabled` in demo mode), `PUT` and `DELETE /push-token` (register or remove this phone's FCM push token for the current session, ADR 0028), `GET /sessions`, `DELETE /sessions/:id`, `POST /logout`. Chores (Phase 3, read-only): `GET /chores` (refreshes the kid's occurrences, then lists the open ones with the cap position; a parent gets an empty list), `GET /chores/:id` (a sibling's id gives the same 404 as a missing one). Money: `GET /balance` (the kid's ledger total in cents, 0 for a parent). Submitting: `POST /chores/:id/submit` and `POST /submissions/:id/withdraw` (ADR 0014; a parent's or sibling's id gives 404) |
| `/api/admin/*` | Parents only | `GET` and `POST /people` (each person carries `avatarVersion`), `GET`, `PUT` and `DELETE /people/:id/avatar` (set or remove a person's picture, ADR 0026), `PATCH /people/:id` (any of `active`, `displayName`, `email`, at least one; the role never changes; a taken email gives 409), `GET /people/:id/sessions`, `DELETE /people/:id/sessions/:sessionId`. Chores (ADR 0008, used by the web app): `GET` and `POST /chores`, `GET` and `PUT /chores/:id` (full replace of name, value, schedule, limit and kids in one batch), `POST /chores/:id/archive`. Older building blocks, no longer used by the web app: `GET` and `POST /templates`, `GET` and `PATCH /templates/:id` (edit or archive, never deleted), `GET` and `POST /assignments` (a kid list creates one independent row per kid, all or nothing), `GET` and `PATCH /assignments/:id` (archive or restore, never deleted), `POST /kids/:id/submissions/:submissionId/withdraw` (a parent undoes a pending send, ADR 0014), `POST /kids/:id/chores/:choreId/submit` (a parent sends a chore for a kid, ADR 0013, with an optional `comment`: the same `submitChore` statement, stamped with `submitted_by` from migration 0008, still pending), `GET /submissions` (pending queue, oldest first), `POST /submissions/:id/approve` and `/reject` (optional `{comment}`, 500 characters at most; the reviewer is the session's parent), `GET /kids/:id/chores` (read-only preview of a kid's chores for "View as kid", ADR 0007, with optional `?date=`, ADR 0012; a parent id, unknown id or deactivated kid gives 404). Rewards (ADRs 0010 and 0011): `GET` and `POST /rewards` (the list also carries `shops`, one switch per active kid), `GET` and `PUT /rewards/:id`, `POST /rewards/:id/archive`, `PUT /kids/:id/shop` (open or close one kid's shop), `GET /kids/:id/rewards` (preview of a kid's shop, optional `?date=`). Parent twins of the kid's transfer routes (ADR 0022): `GET /kids/:id/transfer-recipients`, `POST /kids/:id/transfers` (stamped with `requested_by`, migration 0015) and `POST /kids/:id/transfers/:transferId/cancel`; a parent id, a deactivated kid or an unknown id gives 404 |

Every mutating `/api` request must carry an `Origin` equal to the site's own (403 `bad_origin` otherwise), including sign-in. Failed session checks all return the same 401. A signed-in person with the wrong role gets 403. A session's expiry slides forward on use, written at most once an hour to save D1 writes.

Config files that are plain JSON cannot hold comments, so they are described here instead:

- `package.json`: scripts (`build`, `deploy`, `backup`, `usage`, `seed:local`, `seed:demo:local`, `demo:reset`, `check`, `test:e2e`, and the `check:*` and `lint:*` parts of `check`), exact-pinned dependencies, and `lint-staged` (Prettier on staged files at commit).
- `.prettierrc`: single quotes, semicolons, trailing commas, 100-column lines.
- `.stylelintrc.json`: SCSS rules. Hex colors are banned so styles use Carbon tokens.
- `.prettierignore`: files Prettier skips (build output, Playwright reports, lockfile, generated types, Markdown).

Documentation hygiene: no draft or scratch files in the repo. Throwaway work and spike code live on branches that are deleted afterward, and only conclusions land in ADRs. Every file in `docs/` is linked from the README or another doc.

## 11. Security and privacy notes

- Written as if the repo could become public. No real emails, names of minors, or seed data in git. Secrets only through `wrangler secret`.
- Deploys only from the production branch. No `pull_request_target`. Cloudflare API tokens are scoped to this Worker and its D1 databases.
- Auth does not rely on source obscurity.

## 12. Spike results and open items

Resolved:

- **Email sending (ADR 0001):** `send_email` from `noreply@example.com` reached the owner's Gmail Inbox on the free plan in about 2 s, with SPF and DKIM passing. All four household addresses are verified in Email Routing and receive sign-in codes in production (confirmed 2026-11-30). The `_dmarc` record (`p=none`) was added 2026-11-24.
- **Carbon smoke test:** `@carbon/react@2.0.0-alpha.13` and `@carbon/styles@2.0.0-alpha.12`, pinned exactly, build and render with Vite 8, Sass 1.108 and React 19. Modal, Button, TextInput, Checkbox, Tag and InlineNotification worked. Use `@use '@carbon/styles' with ($font-path: '@ibm/plex');`, otherwise Vite reports about 90 unresolved font URLs. Full Carbon CSS is about 114 KB gzipped, so import only what is needed where possible. npm 11 prints `allow-scripts` warnings for blocked install scripts, and the build still works.

Environment notes:

- `wrangler dev` with a remote binding failed from the owner's machine with a TLS handshake error (deferred by owner decision 2026-11-30; local D1 dev and deployed Workers are unaffected).
- The wrangler OAuth login has no DNS permission. Read DNS through public DoH if needed.

Resolved in Phase 1 (details in [ADR 0004](adr/0004-deploy-pipeline.md)):

- The auto-generated Workers Builds token can apply D1 migrations.
- Workers Builds honors `.nvmrc`. npm is pinned through the `packageManager` field.
- The Husky `prepare` script does not break `npm clean-install` in Workers Builds.
- Preview isolation is proven: previews bind only the staging database through the `previews` block in `wrangler.toml` (ADR 0004). Preview URLs stay disabled.
Resolved after Phase 1:

- The `_dmarc` TXT record (`v=DMARC1; p=none`) for `example.com` was added and verified on 2026-11-24 (see [ADR 0001](adr/0001-email-code-sign-in.md)).
- The Chrome install icon appears on `chores.example.com` (owner confirmed 2026-11-24).

Standing operational caveats:

- Verify any new destination email in Cloudflare Email Routing before adding a future user (ADR 0001, [runbook.md](runbook.md)).
- Confirm Email Service beta status if Cloudflare changes free-tier terms.
