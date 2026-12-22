# ADR 0044: One-time purchase rewards and reward photos

Status: accepted, 2026-12-22. Builds on [ADR 0002](0002-hosting-and-budget.md) (free tiers),
[ADR 0003](0003-auth-and-authorization.md) (sibling isolation),
[ADR 0010](0010-rewards-shop.md) (rewards shop),
[ADR 0019](0019-buying-rewards.md) (buying rewards),
[ADR 0026](0026-profile-images.md) (profile images in D1), and
[ADR 0041](0041-savings-goals-and-forecast.md) (savings goals).

## Context

Every reward in the shop previously repeated with a per-day cap (`daily_limit`) and could only show
a Carbon icon (ADR 0009), with a `$1,000` price ceiling shared with chores. For bigger-ticket items
— especially ones kids save toward with Savings Goals (ADR 0041) — parents need one-time purchase
rewards that cannot be requested again once pending or bought, and kids are much more motivated when
they can see an actual photo of the item (such as a product image copied from a retailer) instead of
a generic icon.

## Decision

### 1. One-time purchase rewards (per kid)

- **Migration 0036** adds `one_time INTEGER NOT NULL DEFAULT 0 CHECK (one_time IN (0, 1))` to
  `rewards`, plus composite indexes `reward_redemptions_kid_reward_status (kid_id, reward_id, status)`
  and `reward_redemptions_reward_status (reward_id, status, kid_id)` so lifetime one-time checks stay
  indexed without scanning a kid's full history.
- **Per-kid limit:** when `one_time = 1` on a reward offered to multiple kids, each assigned kid may
  buy it once. This preserves sibling fairness and strict sibling isolation (ADR 0003: one kid never
  learns whether a sibling requested or bought a reward).
- **Atomic server enforcement:** `requestRedemption` checks `NOT EXISTS (... status IN ('pending', 'approved'))`
  across all days inside the single `INSERT ... SELECT`. A duplicate request while pending or after
  approval fails with `409 already_purchased`. Cancelling or rejecting a pending request releases it
  so the kid can ask again.
- **Post-purchase visibility:** once approved, a one-time reward leaves the kid's **Available** tab
  (and is excluded from new Savings Goals both in the UI and server-side in `createGoal`), and stays
  visible on the **Received** tab as **Purchased** across days until a parent archives it. While a
  request is waiting, it stays on **Pending** across days so the kid can see and cancel it regardless
  of the selected date. On the parent **Rewards** screen, one-time cards show a **One-time** tag plus
  per-kid **Pending** / **Purchased by** tags, and parents can archive the reward whenever they wish.
- **Price cap alignment:** rewards accept prices up to `$10,000.00` (`MAX_REWARD_PRICE_CENTS = 1_000_000`,
  matching `MAX_GOAL_CENTS` in `src/worker/goals.ts`), while chores remain capped at `$1,000.00`.

### 2. Reward photos in lieu of icons

- **Storage:** Migration 0036 adds a separate `reward_images` table (`reward_id` primary key,
  `content_type`, `bytes`, `updated_at`), mirroring `user_avatars` (ADR 0026). Keeping BLOB bytes in
  a separate table ensures catalog and shop reads never pull image bytes. `updated_at` strictly
  increases on replace and is exposed as `imageVersion` (`null` when no photo is set).
- **No external image URLs:** photos are stored directly in D1 as compressed WebP/JPEG bytes under
  **100 KB** (`MAX_REWARD_IMAGE_BYTES`), avoiding third-party hotlinks, broken retailer URLs, CSP
  changes, SSRF, and paid storage (ADR 0002).
- **Capture and framing on the device:** in the Add/Edit reward side panel, parents can attach a
  photo by file upload, drag-and-drop, pressing `Ctrl+V` / `Cmd+V` anywhere in the panel, or clicking
  **Paste image** (Async Clipboard API where supported). A lazy-loaded modal
  (`RewardImageCropModal`) lets the parent choose between **Crop square** (rectangular `react-easy-crop`
  window + zoom slider) and **Fit whole image** (letterboxed onto a white square canvas so wide or
  tall product shots do not clip). Before upload, the browser encodes to WebP (JPEG fallback) and
  steps down size/quality (384×384 -> 256×256) so the payload stays within 100 KB.
- **Fallback:** removing a photo (or failing to load it offline) falls back cleanly to the reward's
  Carbon icon.

### 3. Routes and caching

| Route | Who | What |
|---|---|---|
| `GET /api/me/rewards/:id/image` | Signed-in user | Serves the reward's photo. Parents may read any reward (including archived rewards in history); kids may read only rewards offered to them or referenced in their own redemptions or savings goals (ADR 0003). |
| `GET`, `PUT`, `DELETE /api/admin/rewards/:id/image` | Parents | Read, upload/replace (raw bytes, bounded stream, magic-byte sniffed JPEG/PNG/WebP, <= 100 KB), or remove an active reward's photo. |

- Versioned URLs (`/api/me/rewards/:id/image?v=<imageVersion>`) return
  `Cache-Control: private, max-age=31536000, immutable`, `Vary: Cookie`, and
  `X-Content-Type-Options: nosniff`. Unversioned or stale `?v=` requests return `private, no-store`.
- Workbox caches versioned reward image URLs in a dedicated `reward-images` runtime cache (CacheFirst,
  max 100 entries, status 200 only). Sign-out and 401 session resets delete both `avatars` and
  `reward-images` caches so shared family devices never leak images across sessions.

## Consequences

- Cost stays at `$0/month` on Cloudflare's free tier.
- Reward photos appear consistently across parent Rewards, kid Shop (and View as kid), Savings Goals
  (`GoalSetDialog`, `GoalPane`, `KidHomeGoalCard`), Home approvals and history, and Parent History &
  Ledger.
- Because `RewardImageCropModal` is lazy-loaded, `react-easy-crop` stays out of the entry boot bundle.
- Migration 0036 is additive and applies automatically on deploy; run `npm run backup` before
  promoting to production.
