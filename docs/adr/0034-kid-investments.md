# ADR 0034: Kid Investments (Time Vault CDs)

Status: **Accepted.**

## Context

Household transaction history shows two distinct spending patterns that both drain a single spendable balance quickly:

- One kid accumulates large balances (over $40 in under two weeks) and then cashes out nearly everything at once because leaving money in the app earns $0 and the Rewards shop only offers cash-outs and screen time.
- The other kid builds a cushion during the school week and then burns through it in a single weekend on screen time and in-game purchases because all funds sit in one spendable pile.

We want an investment feature that encourages delayed gratification and teaches saving mechanics without blowing up the household budget through uncapped high-rate weekly compounding, without relaxing ledger invariants ([ADR 0005](0005-money-and-ledger.md)), and without leaking sibling data ([ADR 0003](0003-auth-and-authorization.md)) or exceeding the $0/month free tier ([ADR 0002](0002-hosting-and-budget.md)).

## Decision

### 1. Time Vaults (Certificates of Deposit) with fixed v1 presets

Kids can lock spendable money into fixed-term **Time Vault (CD)** investments with a guaranteed bonus at maturity:

- **Preset principal amounts:** `$5`, `$10`, `$20`, `$50` (not editable in v1).
- **Preset terms & flat bonuses** (upward-sloping yield curve so longer locks always beat rolling shorter locks back-to-back):
  - **14 days:** `+4%` (`400` bps) — e.g., `$10.00 -> $10.40`
  - **30 days:** `+10%` (`1000` bps) — e.g., `$10.00 -> $11.00`
  - **90 days:** `+35%` (`3500` bps) — e.g., `$10.00 -> $13.50`
- **Exact integer-cent math:** Every v1 preset combination yields exact integer cents (`(principal_cents * bonus_bps) % 10000 === 0`). The Worker still enforces exact integer arithmetic (`Math.round((principal_cents * bonus_bps) / 10000)` with a preset divisibility guard) so fractional-cent drift can never reach `point_ledger`.
- **Immutable snapshots:** Each active CD stores its exact `principal_cents`, `bonus_bps`, `bonus_cents`, `maturity_cents`, and exact UTC maturity timestamp (`matures_at = created_at + duration_days * 86400`). Future preset changes, if ever introduced later, never alter existing active CDs.
- **Active-CD cap & idempotency:** Each kid can hold at most **10 active Time Vaults** at once (checked atomically inside the buy batch), keeping the UI readable, encouraging larger vaults, and bounding D1 read payloads ([ADR 0002](0002-hosting-and-budget.md)). Every modal submission carries a fresh UUID `client_id` so retries and double-taps are idempotent.
- **Instant & always available:** Buying a CD requires no parent approval and stays available even when a kid's spending shop is paused (`shop_open = 0`, [ADR 0011](0011-per-kid-shop-switch.md)). Full parity applies in parent "View as kid" preview ([ADR 0022](0022-view-as-kid-is-full-fidelity.md)), while always recording the **signed-in actor's user ID** (the parent's ID during preview) in `created_by`, `resolved_by`, and `point_ledger.actor_id` for an honest audit trail ([ADR 0005](0005-money-and-ledger.md)).

### 2. Kid experience & card lifecycle

- **Navigation:** Add a 4th kid screen **`Investments`** to the `ContentSwitcher` (`Home`, `Chores`, `Rewards`, `Investments`), showing a ready-to-redeem count when any CD has matured.
- **Balance header:** When a kid has active investments, display **"Currently investing: $X.XX"** alongside `Balance ($)` so locked money feels like an investment rather than missing money.
- **Buying flow:** A **Time Vault (CD)** entry sits in both the **Rewards** tab (putting saving directly beside cash-outs and screen time) and the **Investments** tab. Picking a preset amount chip and a duration dropdown dynamically previews the exact maturity payout, bonus, and maturity date/time before confirming.
- **Active CD cards:** Each active CD renders as a card showing:
  - Term label, live ticking countdown timer (`12d 4h 22m left`), visual progress bar, and exact maturity date/time.
  - Purchase amount (`Invested`) and maturity payout (`At maturity`, including the `+bonus`).
  - Two CTAs:
    - **Redeem:** Disabled while maturing; becomes active once `now >= matures_at`. Tapping **Redeem** credits principal + bonus back to the kid's spendable balance, plays a random reward sound (`playSound(RANDOM_SOUND)` from `src/web/sounds.ts` — picking randomly from the built-in coin, treasure, fanfare, and celebrate chimes), removes the card from the active list, and shows a celebratory banner with a one-tap **"Re-invest $X.XX"** shortcut (pre-filling the original principal & duration so kids can pocket the bonus while keeping principal working).
    - **Cancel:** Visible only while maturing (hidden once matured so a kid cannot accidentally forfeit a ready bonus). Opens a loss-aversion confirmation modal showing progress so far, the exact principal returned, and the exact free bonus lost, requiring the user to type `CANCEL` before confirming to prevent impulse double-taps.

### 3. Additive schema & append-only ledger accounting (`migrations/0023_investments.sql`)

Create an additive `investments` table (`id`, `kid_id`, `principal_cents`, `duration_days`, `bonus_bps`, `bonus_cents`, `maturity_cents`, `status` in `'active' | 'redeemed' | 'cancelled'`, `client_id` unique, `created_by`, `created_at`, `matures_at`, `resolved_at`, `resolved_by`) with composite index `(kid_id, status, matures_at ASC)`.

All money movements use existing `point_ledger` types and `UNIQUE (type, ref_type, ref_id)` idempotency inside atomic `db.batch()` calls, keeping invariants I1 (`balance_cents = SUM(delta_cents)`) and I2 (`reserved_cents` = pending redemptions + pending transfers) intact without modifying `point_ledger` constraints:

- **Buy** (requires `balance_cents - reserved_cents >= principal_cents` and active count `< 10`): `delta = -principal_cents`, `type = 'adjustment'`, `ref_type = 'investment_buy'`, `reason = 'CD investment'`.
- **Cancel** (requires `status = 'active'` and `now < matures_at`): `delta = +principal_cents`, `type = 'refund'`, `ref_type = 'investment_cancel'`, `reason = 'CD cancelled'`.
- **Redeem** (requires `status = 'active'` and `now >= matures_at`): two rows in the same batch — principal return (`delta = +principal_cents`, `type = 'refund'`, `ref_type = 'investment_principal'`, `reason = 'CD matured'`) and bonus earnings (`delta = +bonus_cents`, `type = 'adjustment'`, `ref_type = 'investment_bonus'`, `reason = 'CD bonus'`).

### 4. Insights, History, and Assistant integration

- **Honest accounting in Insights & Assistant:** Principal movements (`investment_buy`, `investment_cancel`, `investment_principal`) are internal transfers between spendable and investing, so they are excluded from `earnedCents`, `spentCents`, and `spendingBreakdown`. `investment_bonus` counts as earned income. Balance history charts track total net worth (`balance_cents + investing_cents`) so opening a CD does not appear as a sudden drop.
- **Insights -> Investments tab ([ADR 0031](0031-general-insights-and-categories.md)):**
  - **Parent Insights (`Chores & money` | `Investments` | `Chat`):** Kid filter (`All kids` or single kid), KPI tiles (**Currently investing**, **Pending bonuses** with next maturity date, **Total bonus paid**, and **Follow-through rate** `redeemed / (redeemed + cancelled)`), ECharts charts (**Spendable vs. Currently investing** per kid and **Investments by duration**), active CDs list across kids, and recent redeemed/cancelled history.
  - **Kid "My progress" (`Overview` | `Investments`):** Kid-scoped KPI tiles (**Currently investing**, **Next payout**, **Total bonus earned**, **Vaults completed**), **Investments by duration** chart, and past Vaults history.
- **Parent Home & History:** Parent Home kid cards show **Currently investing** when nonzero. Parent **History & ledger** adds `'investment'` (**Investments**) to `HistoryKind` and the **"All types"** filter dropdown across both the **Activity** tab (active, redeemed, and cancelled Time Vaults) and the **Ledger** tab (opened, cancelled, matured, and bonus entries).
- **Gemini Assistant ([ADR 0029](0029-read-only-gemini-assistant.md)):**
  - **Expanded scope & prompt context:** Update `src/worker/gemini.ts` so the off-topic guardrail explicitly allows questions about **investments / Time Vaults (CDs)** — both personal account questions (*"When does my next Time Vault mature?"*) and kid-friendly explanations of how Time Vaults, CDs, and saving/investing work (including exact v1 presets and cancel/redeem rules). Include each kid's `currently investing` total in the system context and add `investments` to the canned off-topic refusal strings.
  - **Read-only tool (`query_investments`):** Add a read-only `query_investments` tool backed by `src/worker/repositories/chatQueries.ts` (strictly `actor.id`-scoped for kids; optional `kidId` filter for parents) returning active, matured, redeemed, and cancelled Time Vaults and totals.
  - **Starter pill & Investments tab shortcut:** Add `"How do Time Vaults and investing work?"` to `KID_STARTERS` in `src/web/views/AssistantModal.tsx` (tracked as a starter in Chat Insights per [ADR 0030](0030-chat-insights.md)). Add a `"Questions about how investing works?"` link in the **Investments** tab that opens the assistant and automatically submits that canned question so kids get an instant answer in one tap.

### 5. API surface (server-scoped per ADR 0003)

- Kid routes: `GET /api/me/investments`, `POST /api/me/investments`, `POST /api/me/investments/:id/redeem`, `POST /api/me/investments/:id/cancel`, `GET /api/me/insights/investments`.
- Parent preview & insights routes: `GET|POST /api/admin/kids/:id/investments`, `POST /api/admin/kids/:id/investments/:investmentId/redeem|cancel`, `GET /api/admin/kids/:id/insights/investments`, `GET /api/admin/insights/investments?kidId=<optional>`.
- `GET /api/me/balance` and `GET /api/admin/kids/:id/balance` also return `investingCents` and `readyInvestmentsCount`.

## Consequences

- Modifies [ADR 0011](0011-per-kid-shop-switch.md) (clarifies that pausing a kid's spending shop never blocks investing), [ADR 0025](0025-profile-menu-and-navigation.md) (adds `Investments` to the kid switcher), and [ADR 0031](0031-general-insights-and-categories.md) (adds an `Investments` tab to Parent Insights and Kid "My progress").
- Preserves [ADR 0005](0005-money-and-ledger.md) invariants with zero destructive migrations and zero external APIs or recurring cron jobs (maturity is evaluated from `matures_at` on read and on redeem).
- Requires running `npm run backup` before/after deploying the migration and money-path changes per `docs/runbook.md`.
