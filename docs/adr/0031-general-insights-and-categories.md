# ADR 0031: General Insights, Kid "My progress", and Preset Categories

Status: **Accepted.**

## Context

[ADR 0030](0030-chat-insights.md) introduced Carbon-themed ECharts visualizations for kid assistant activity behind a parent-only **Chat insights** side-navigation item. Parents now want household analytics on chores, earnings, balances, and spending—and kids want a motivating personal progress view—without adding clutter to the side menu, leaking sibling data ([ADR 0003](0003-auth-and-authorization.md)), inviting dirty free-text tags, or exceeding the $0/month free tier ([ADR 0002](0002-hosting-and-budget.md)).

## Decision

### 1. Unified header entry point (Option A)

- Add an **Insights** icon button (`Analytics`) next to the **Ask assistant** (`Chat`) button in the top header (`HeaderGlobalBar`).
- **Signed-in parent:** opens **Insights** with two Carbon tabs: **Chores & money** (default) and **Chat** (embedding `ChatInsights` without a duplicate `<h1>`). Remove the standalone **Chat insights** link from the parent side navigation so the side nav stays focused on management pages.
- **Signed-in kid:** opens **My progress**, strictly scoped to that kid, with a visible **Back** button and toggleable header icon (since kids have no side navigation).
- **Parent in "View as kid" preview ([ADR 0007](0007-parent-preview-of-kid-view.md), [ADR 0022](0022-view-as-kid-is-full-fidelity.md)):** opens the previewed kid's **My progress** view while preserving the "Viewing as `<name>`" banner.
- Lazy-load both `ParentInsights` and `KidInsights` so initial app loads never download `echarts` or `@carbon/echarts-theme`.

### 2. Fixed preset categories (migration `0022_categories.sql`)

To keep analytics clean without free-text drift, add nullable `category TEXT` columns to `chore_templates`, `bonus_requests`, and `adjustments` via an additive migration (`migrations/0022_categories.sql`) and validate values against fixed preset catalogs in the Worker (`src/worker/categories.ts`) mirrored in the web client (`src/web/categories.ts`):

- **Chores (optional, `NULL` displays as "Uncategorized" in charts):** `learning`, `cleaning`, `kitchen`, `household`, `personal` ("Personal & health"), `bonus`.
- **Bonus requests (required 1-tap chip in UI; omitted/`null` tolerated by Worker for rolling deploys, invalid values rejected with `400`):** `coins_cash`, `extra_help`, `learning`, `reimbursement`, `other`.
- **Parent adjustments (required direction-aware 1-tap chip in UI; omitted/`null` tolerated by Worker, invalid values rejected with `400`):**
  - Add: `bonus` ("Bonus / gift"), `coins_cash`, `refund`, `correction`, `other`.
  - Deduct: `consequence` ("Consequence / fine"), `purchase` ("Purchase / cash-out"), `correction`, `other`.

Historical chore submissions automatically inherit their template's category on read via the existing `chore_templates` join, so categorizing an existing template retroactively categorizes its history without modifying `point_ledger` ([ADR 0005](0005-money-and-ledger.md)).

### 3. Server-scoped, index-driven analytics API

- **`GET /api/admin/insights/overview?days=7|30|90|all&kidId=<optional>`** (parent-only): returns KPI totals (earned, spent, net, chores done, current balance), daily/weekly earned-vs-spent cash flow (excluding internal sibling transfers when viewing "All kids" and including them when viewing one kid), backwards-reconstructed end-of-bucket balance series per kid starting from `users.balance_cents`, chores by category, top chores, and spending breakdown separating Shop rewards, off-shop purchases, consequences/fines, corrections, other deductions, and sibling transfers.
- **`GET /api/me/insights?days=7|30|90`** (signed-in kid; returns zeroed metrics for a parent) and **`GET /api/admin/kids/:id/insights?days=7|30|90`** (parent preview twin): returns strictly single-kid motivation tiles (chore streak current & personal best in `America/New_York`, earned this Mon–Sun week with delta vs. last week, savings rate), balance journey, chores by category, top 5 money-makers, and spending breakdown.
- Every query runs per active `kid_id` through existing composite indexes (`point_ledger_kid_created`, `chore_submissions_kid_submitted`, `reward_redemptions_kid_requested`, `adjustments_kid_created`) with strict row caps and batched D1 calls. Verified by `EXPLAIN QUERY PLAN` and budget assertions in `tests/budget.test.ts`.
- All Insights endpoints are online-only; the UI displays an offline notice without caching stale chart snapshots.

## Consequences

- Modifies [ADR 0025](0025-profile-menu-and-navigation.md) and [ADR 0030](0030-chat-insights.md): adds the **Insights** button beside the **Chat** button in the header and moves **Chat insights** into the **Chat** tab of Parent Insights.
- No extra D1 writes are introduced for analytics; zero new indexes are required because all queries reuse per-kid composite indexes.
- Existing production records can be categorized retroactively via a one-time out-of-repo SQL backfill executed manually against D1 (keeping real household data out of git per `docs/spec.md`).
