# ADR 0035: Kid Savings Account and Time Vault Interoperability

Status: **Accepted.**

## Context

[ADR 0034](0034-kid-investments.md) introduced fixed-term **Time Vault (CD)** investments (`$5` / `$10` / `$20` / `$50` locked for 14, 30, or 90 days). Before rolling it out to the kids, we identified two adoption gaps with CDs alone:

- **Small-balance lockup friction:** Locking `$5` or `$10` for 14 days earns `+$0.20` or `+$0.40`, which can feel small next to completing a quick `$0.50` chore when the kid has to give up access to their money for two weeks.
- **Idle sub-preset change:** Money below `$5` (or leftover dollars above a preset chip) has nowhere to sit and earn anything while a kid builds up toward a larger Time Vault.

We want a flexible **Savings** account that teaches the real-world three-bucket progression — **Spendable (0%) -> Savings (low yield, flexible) -> Time Vault CDs (higher yield, locked)** — lets kids experience compound interest through an explicit **"Redeem interest"** action, connects smoothly with Time Vaults for funding and cashing out, and keeps household budget exposure bounded while preserving ledger invariants ([ADR 0005](0005-money-and-ledger.md)), sibling isolation ([ADR 0003](0003-auth-and-authorization.md)), full View-as-kid parity ([ADR 0022](0022-view-as-kid-is-full-fidelity.md)), and the $0/month cron-free architecture ([ADR 0002](0002-hosting-and-budget.md)).

## Decision

### 1. Savings account rules (fixed v1 constants)

- **Weekly interest rate:** **`1%` (`100` bps) per completed calendar week** — Monday `00:00:00` through Sunday `23:59:59` in `America/New_York` (matching chores recurrence and Insights weekly windows).
  - Over 2 weeks (`~2%`), 30 days (`~4.3%`), and 90 days (`~13%`), Savings stays cleanly below Time Vault CDs (`+4%` / `+10%` / `+35%`), so locking money into a Time Vault always pays `2x–2.7x` more.
- **Qualifying balance (time-weighted average, anti-gaming):** Interest for a completed Mon–Sun week is calculated on the **time-weighted average Savings balance across that entire week** (from Monday `00:00:00 ET` through next Monday `00:00:00 ET`), capping every second's balance at `$500.00`.
  - First-week and mid-week deposits start earning right away (pro-rated for the remaining fraction of the week), so a kid who deposits `$20.00` on Wednesday sees real interest (`+$0.12`) on their very first Monday instead of waiting up to 13 days.
  - Mid-week withdrawals (or funding a Time Vault from Savings) only reduce earnings for the remainder of the week without erasing interest already earned earlier in the week or imposing any penalty.
  - Dropping money in right before Sunday midnight earns virtually nothing (e.g. `$100` held for 5 minutes averages `$0.04` -> `$0.00`), preventing Sunday-night gaming.
- **Interest-bearing cap (`$500.00`):** Kids may hold more than `$500.00` in Savings (deposits are never blocked by the cap), and every moment's balance is capped at `50_000` cents before averaging — bounding maximum weekly interest payout to **`$5.00/week` per kid** (`500` cents), matching the implicit `$500` principal ceiling of 10 active `$50` Time Vaults and preventing brief above-cap spikes from inflating a week's average.
- **Exact integer-cent math:**
  - `qualifying_cents = Number(sum(min(max(balance_cents, 0), 50_000) * duration_seconds) / week_duration_seconds)` using `BigInt` arithmetic so there is zero floating-point drift.
  - `interest_cents = Math.floor(qualifying_cents / 100)` (`1¢` per whole average qualifying dollar, capped at `$5.00`).
- **Interactive redemption & compounding (zero cron jobs):**
  - Completed unclaimed weeks are evaluated lazily on read from the kid's append-only `savings_ledger` history.
  - Weeks with `interest_cents = 0` earn nothing and require no claim.
  - Unclaimed qualifying weeks stack safely (e.g., if a kid does not open the app for two weeks, both weeks are calculated independently from their historical balances and redeemed together in one tap).
  - Tapping **Redeem interest** claims all pending qualifying weeks atomically in a single `db.batch()`, **adds the redeemed interest directly to Savings** (not Spendable) so it compounds right away going forward, and plays a random reward sound (`playSound(RANDOM_SOUND)` from `src/web/sounds.ts`).
  - Redeemed interest is timestamped at claim time (`now`), so it increases the Savings balance starting then (never retroactively boosting already-completed weeks or past seconds of the current week).
- **Instant transfers & shop independence:**
  - **Deposit (Spendable -> Savings)** and **Withdraw (Savings -> Spendable)** require no parent approval, accept any integer-cent amount from `$0.01` up to the available source balance (`balance_cents - reserved_cents` for Deposit; `savings_cents` for Withdraw), and remain available even when a kid's spending shop is paused (`shop_open = 0`, [ADR 0011](0011-per-kid-shop-switch.md)).
  - Full parity applies in parent **"View as kid"** preview ([ADR 0022](0022-view-as-kid-is-full-fidelity.md)), always recording the **signed-in actor's user ID** in `actor_id` for an honest audit trail ([ADR 0005](0005-money-and-ledger.md)).

### 2. Kid experience inside the Investments tab

- **Sub-navigation (`ContentSwitcher`):** Because the top-level kid frame uses Carbon `Tabs` (`Home`, `Chores`, `Rewards`, `Investments`), the **Investments** screen uses a Carbon `ContentSwitcher` with two panes: **`Savings`** and **`Time vaults`**.
  - The **`Investments (N)`** tab badge counts matured Time Vaults ready to redeem **plus** `1` when Savings has unclaimed interest ready to redeem.
  - The header balance area continues to display spendable `Balance ($)` and updates its secondary line to reflect total money working across Savings and active Time Vaults when nonzero.
- **Savings pane:**
  - Summary strip matching the Time Vaults look: **Savings balance** (with a note when above the `$500` interest-earning cap) and **Interest earned so far**.
  - Primary actions: **Deposit** and **Withdraw** buttons opening a shared `SavingsTransferModal`.
  - **Interest card:**
    - When unclaimed completed weeks exist: shows total claimable interest (and week count when `> 1`) with an active **"Redeem $X.XX interest"** CTA that credits Savings and plays a celebration sound.
    - Current week preview: shows projected Monday payout (`+$X.XX`) and countdown to next Monday `00:00 ET`.
  - Recent Savings activity list (deposits, withdrawals, redeemed interest, and Time Vault transfers) plus the `"Questions about how Savings and Time Vaults work?"` assistant link.
- **Transfer modal (`SavingsTransferModal`):**
  - Supports both **Deposit to Savings** and **Withdraw to Spendable**.
  - Shows available source balance, pre-canned quick-select chips (**`$1`**, **`$5`**, **`$10`**, **`$20`**, **`All`** — disabled when exceeding available balance), and a **`Custom`** option revealing a dollar input so kids can transfer any amount without typing unless they want to.
  - Displays a live non-blocking Monday interest preview when a **Deposit** increases projected Monday interest or a **Withdraw** reduces it.
  - Carries a fresh UUID `client_id` per submission so retries and double-taps are idempotent.

### 3. Time Vault interoperability (extends ADR 0034)

- **Choose funding source when opening a Time Vault:**
  - [`BuyInvestmentModal`](../../src/web/views/investments/BuyInvestmentModal.tsx) adds a **"Pay from"** selector: **`Spendable ($X.XX)`** vs. **`Savings ($Y.YY)`** (`source: 'spendable' | 'savings'`, defaulting to `'spendable'` on the API for backward compatibility, and in the UI defaulting to Spendable when it can afford a vault or Savings if only Savings can).
  - Preset chips (`$5`, `$10`, `$20`, `$50`) enable/disable against the selected funding source.
  - Funding from Savings deducts `principal_cents` from Savings atomically in the same `db.batch()`, immediately lowering Savings so those dollars switch from Savings yield to Time Vault yield without double-dipping.
- **Choose payout destination when redeeming a matured Time Vault:**
  - Tapping **Redeem** on a matured Time Vault opens a compact **Redeem Time Vault** confirmation modal displaying the principal + bonus breakdown (`$10.00 + $1.00 = $11.00`) and letting the kid choose where to cash out: **`Spendable balance`** or **`Savings account`** (`destination: 'spendable' | 'savings'`, defaulting to `'spendable'`).
  - Confirming credits the chosen destination atomically, plays the random reward sound, and shows the post-redemption banner with the **"Re-invest $X.XX"** shortcut pre-selecting the chosen destination as the funding source.
- **Early cancellation of an unmatured Time Vault:**
  - Cancelling early continues to return `principal_cents` to **Spendable** (keeping the loss-aversion `CANCEL` modal focused and matching why kids break a vault early; they can move it to Savings in one tap if desired).

### 4. Additive schema & dual append-only ledger accounting (`migrations/0024_savings.sql`)

All schema changes are strictly additive ([ADR 0004](0004-deploy-pipeline.md)):

- `users`: `ALTER TABLE users ADD COLUMN savings_cents INTEGER NOT NULL DEFAULT 0 CHECK (savings_cents >= 0);`
- `investments`:
  - `ALTER TABLE investments ADD COLUMN funding_source TEXT NOT NULL DEFAULT 'spendable' CHECK (funding_source IN ('spendable', 'savings'));`
  - `ALTER TABLE investments ADD COLUMN payout_destination TEXT CHECK (payout_destination IN ('spendable', 'savings'));` (remains `NULL` while active or cancelled; recorded on redeem).
- New append-only table **`savings_ledger`**:
  - Columns: `id`, `kid_id`, `delta_cents` (`CHECK (delta_cents <> 0)`), `type` (`'deposit' | 'withdraw' | 'interest' | 'cd_buy' | 'cd_redeem'`), `ref_type`, `ref_id` (`TEXT`), `actor_id`, `created_at` (UTC epoch seconds).
  - Uniqueness / idempotency: `UNIQUE (kid_id, type, ref_type, ref_id)` — keyed by `client_id` for transfers, Monday ISO date `'YYYY-MM-DD'` (`ref_type = 'savings_interest_week'`) for weekly interest claims, and `String(investment_id)` for CD funding/redemption.
  - Composite index: `savings_ledger_kid_created ON savings_ledger (kid_id, created_at ASC, id ASC)` for fast single-kid ordered scans within the D1 free-tier read budget ([ADR 0002](0002-hosting-and-budget.md)).
  - `scripts/check-migrations.js` is extended to forbid `UPDATE` or `DELETE` on `savings_ledger`, matching `point_ledger`.

**Ledger invariants (extending [ADR 0005](0005-money-and-ledger.md)):**

- **I1 (unchanged):** `users.balance_cents = SUM(point_ledger.delta_cents)` per kid, always.
- **I2 (unchanged):** `users.reserved_cents` equals pending redemptions + pending transfers.
- **I7 (new):** `users.savings_cents = SUM(savings_ledger.delta_cents)` per kid, always, updated in the same atomic `db.batch()` as every `savings_ledger` insert.

**Money movement mapping (no synthetic wash rows in `point_ledger`):**

| Action | `point_ledger` (Spendable) | `savings_ledger` (Savings) |
|---|---|---|
| **Deposit (Spendable -> Savings)** | `-amount` (`adjustment`, `ref_type = 'savings_deposit'`, `reason = 'Moved to Savings'`) | `+amount` (`deposit`, `ref_type = 'savings_transfer'`, `ref_id = client_id`) |
| **Withdraw (Savings -> Spendable)** | `+amount` (`refund`, `ref_type = 'savings_withdraw'`, `reason = 'Moved from Savings'`) | `-amount` (`withdraw`, `ref_type = 'savings_transfer'`, `ref_id = client_id`) |
| **Redeem weekly interest** | *(none — stays in Savings)* | `+interest_cents` per qualifying week (`interest`, `ref_type = 'savings_interest_week'`, `ref_id = week_monday_iso`) |
| **Buy Time Vault (`source = 'spendable'`)** | `-principal` (`investment_buy`, unchanged) | *(none)* |
| **Buy Time Vault (`source = 'savings'`)** | *(none)* | `-principal` (`cd_buy`, `ref_type = 'investment_buy'`, `ref_id = investment_id`) |
| **Redeem Time Vault (`destination = 'spendable'`)** | `+principal` (`investment_principal`) + `+bonus` (`investment_bonus`, unchanged) | *(none)* |
| **Redeem Time Vault (`destination = 'savings'`)** | *(none)* | `+maturity_cents` (`cd_redeem`, `ref_type = 'investment_redeem'`, `ref_id = investment_id`) |
| **Cancel Time Vault early** | `+principal` (`investment_cancel`, unchanged) | *(none)* |

### 5. Insights, History, and Assistant integration

- **Honest accounting across Insights:**
  - Internal transfers (`savings_deposit`, `savings_withdraw`, `cd_buy`, `cd_redeem` principal portion) are excluded from `earnedCents`, `spentCents`, and `spendingBreakdown`.
  - **Earned income** includes `savings_ledger` `interest` rows AND redeemed Time Vault `bonus_cents` regardless of whether a Time Vault cashed out to Spendable or Savings.
  - **Balance history charts** track total net worth (`balance_cents + savings_cents + active_cd_principal_cents`) so moving money between Spendable, Savings, and Time Vaults never looks like a sudden drop or spike.
- **Insights -> Investments tab ([ADR 0031](0031-general-insights-and-categories.md), [ADR 0034](0034-kid-investments.md)):**
  - **Parent Insights:** Adds Savings visibility per kid (current Savings balance, unclaimed/projected weekly interest, total Savings interest paid) alongside Time Vault KPIs and updates the stacked allocation chart to **Spendable vs. Savings vs. Time Vaults**.
  - **Kid "My progress" -> Investments:** Shows Savings balance and lifetime Savings interest alongside Time Vault stats.
- **Parent Home & History:**
  - Parent Home kid cards surface Savings alongside active Time Vaults when nonzero.
  - Parent **History & ledger** includes Savings deposits, withdrawals, redeemed interest, and Savings-funded/redeemed Time Vault events under the **`Investments`** filter.
- **Gemini Assistant ([ADR 0029](0029-read-only-gemini-assistant.md)):**
  - Update system prompt context with each kid's `savings_cents`, unclaimed interest, and exact Savings rules (`1%/week` on time-weighted average balance Mon–Sun, `$500` interest cap, Redeem compounds into Savings, Spendable/Savings Time Vault funding & payout).
  - Extend the read-only `query_investments` tool (strictly `actor.id`-scoped for kids; optional `kidId` for parents) to return Savings balance, projected current-week interest, unclaimed interest/weeks, lifetime interest earned, and recent Savings activity.

### 6. API surface (server-scoped per ADR 0003)

- **Kid routes:**
  - `GET /api/me/savings` — returns Savings balance, Spendable available balance, current-week start & projected Mon–Sun average qualifying balance, projected Monday interest, next Monday payout timestamp, unclaimed completed weeks & total claimable interest, lifetime interest earned, cap (`50_000`), and recent Savings activity.
  - `POST /api/me/savings/deposit` (`{ amountCents, clientId }`)
  - `POST /api/me/savings/withdraw` (`{ amountCents, clientId }`)
  - `POST /api/me/savings/redeem-interest` — claims all pending qualifying completed weeks atomically.
  - Updated Time Vault payloads: `POST /api/me/investments` accepts optional `source: 'spendable' | 'savings'` (default `'spendable'`); `POST /api/me/investments/:id/redeem` accepts optional `destination: 'spendable' | 'savings'` (default `'spendable'`).
  - `GET /api/me/balance` also returns `savingsCents` and `savingsInterestReadyCents` (and includes ready Savings interest in the Investments badge count).
- **Parent preview twin routes ([ADR 0022](0022-view-as-kid-is-full-fidelity.md)):**
  - `GET /api/admin/kids/:id/savings`
  - `POST /api/admin/kids/:id/savings/deposit`
  - `POST /api/admin/kids/:id/savings/withdraw`
  - `POST /api/admin/kids/:id/savings/redeem-interest`
  - Twin Time Vault routes (`POST /api/admin/kids/:id/investments` and `POST /api/admin/kids/:id/investments/:investmentId/redeem`) accept the same `source` and `destination` fields.

## Consequences

- Extends [ADR 0005](0005-money-and-ledger.md) with invariant **I7** (`users.savings_cents = SUM(savings_ledger.delta_cents)`), enforced by an updated ledger-invariant property test (`tests/ledgerInvariants.test.ts`).
- Extends [ADR 0034](0034-kid-investments.md) with a **Savings | Time vaults** `ContentSwitcher` under Investments, dual-source Time Vault funding, and dual-destination Time Vault redemption.
- Preserves [ADR 0002](0002-hosting-and-budget.md) ($0/month, zero cron jobs, bounded single-kid D1 reads) and caps household weekly Savings interest exposure at `$5.00/week` per kid.
- Requires updating `docs/spec.md` and `docs/architecture.md` in the same change when implemented, and running `npm run backup` before/after deploying migration `0024_savings.sql` per `docs/runbook.md`.
