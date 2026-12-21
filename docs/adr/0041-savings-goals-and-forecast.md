# ADR 0041: Kid savings goals, goal forecast, and weekly nudge

Status: **Accepted. Built.** All 8 steps are done (the goal and its routes, the planner, the Goal pane with the forecast chart, the what-if panel and lever cards, the Home weekly nudge, the Parent Insights goal card, and the final test and documentation pass). Build order is in section 9, and the step-by-step log, with what each step left behind, is in section 10.

## Context

Kids can already save in two places: **Savings** (1% a week, flexible) and **Time Vaults** (fixed +4% / +10% / +35% bonuses, locked) ([ADR 0034](0034-kid-investments.md), [ADR 0035](0035-kid-savings-account.md)). Neither has a purpose. A kid can see a balance but cannot say "I want $60 by March 1", cannot see whether they are on track, and cannot see what changes if they save more, vault more, do more chores, or spend less on rewards.

The owner wants a goal feature where a kid sets a target and a target date, sees whether they are on track, and can move controls (weekly Savings, weekly Time Vault, extra chores, rewards spending) to watch the goal date move closer. A target is either **a plain money amount** ("$200 in savings") or **a reward from the shop** ("save up for the Lego set"). It should be generic: it reasons about whatever the kid spends money on, and never about screen time or any other specific kind of reward.

Constraints that shape the design:

- **Money is exact and append-only** ([ADR 0005](0005-money-and-ledger.md)). A goal must never move money or write a ledger row.
- **Sibling isolation on the server** ([ADR 0003](0003-auth-and-authorization.md)), with full View-as-kid parity ([ADR 0022](0022-view-as-kid-is-full-fidelity.md)).
- **$0 a month and the Worker CPU cap** ([ADR 0002](0002-hosting-and-budget.md)): no cron, bounded reads, no heavy computation on the Worker.
- **Growth in this app is not random.** Savings interest and Time Vault bonuses are fixed rules. The only uncertainty is how much a kid earns and spends in a given week. That removes the need for a market simulation.

## Decision

### 1. What a goal is

- A kid has **at most one active goal** at a time (v1). A goal has a **kind**, a **title** (1 to 40 characters), a **target amount** (integer cents) and a **target date** (a New York calendar date, from tomorrow to 3 years out). There are two kinds:
  - **`amount`:** the kid types a dollar target (`$1.00` to `$10,000.00`) and an optional name. With no name the title is "Savings goal". This is the "I just want $200 in savings" goal.
  - **`reward`:** the kid picks a reward from their own shop (an active reward offered to that kid, priced at most `$10,000.00`). The title is the reward's title and **the target is the reward's live price**, so if a parent changes the price the goal follows it. The goal stores the price it saw when it was set, and uses that only if the reward is later archived or no longer offered to the kid. The goal then keeps working as a plain amount goal, with a note that the reward has left the shop. Parents already create high-cost rewards in the shop, so a reward goal needs no new parent screen.
- **What counts toward a goal:** `Savings balance + active Time Vault principal`. **Spendable does not count.** Moving money from Spendable into Savings or a Time Vault therefore visibly advances the goal, and spending Spendable on a reward never sets it back. A Time Vault bonus counts once the vault matures.
- A goal **never locks money**. A kid can still withdraw from Savings or cancel a Time Vault, and the goal's progress drops honestly.
- A goal **never moves money and never writes `point_ledger` or `savings_ledger`**. Invariants I1 to I7 are untouched. A goal is ordinary mutable household data, like a chore template.
- **Status:** `active`, `completed`, `cancelled`. Reaching the target does not change the row. A read computes `reached = countedCents >= targetCents`, and the kid taps **Celebrate** (plays a reward sound, sets `completed`). This keeps `GET` free of writes, like **Redeem interest** in [ADR 0035](0035-kid-savings-account.md). The server refuses the tap with `409 not_reached` unless the goal is reached or, for a reward goal, the shop shows it bought, so a goal cannot be finished early. A Time Vault counts at its principal while it runs and at its payout (principal plus bonus) once it has matured.
- **Reward goals and paying for the reward.** Buying a reward uses Spendable ([ADR 0019](0019-buying-rewards.md)), but a goal counts Savings and Time Vaults, so a reward goal has one extra step at the end. A reward goal is **ready to buy** when `Savings + available Spendable >= price` (`available` is `balance_cents - reserved_cents`). It can be `reached` (counted is enough) but not yet ready when the money is still inside an active Time Vault, and the screen then says when the vault matures. When ready, the kid moves what is missing from Savings to Spendable with the existing **Withdraw** dialog and requests the reward in the shop as usual, including the normal parent approval, daily limit and shop switch. **A goal never buys anything itself.** Once the kid has an **approved** redemption of that reward made after the goal was set, a read reports the goal as bought, and the kid taps **Done** (the same Celebrate action) to complete it. A pending request shows "Waiting for a parent". No code is added to the redemption path.
- Kids create, edit (name, target and date for an amount goal; date only for a reward goal), complete, and cancel their own goal. Parents can do the same through the View-as-kid twin routes and can see each kid's goal on Parent Insights. The signed-in actor is recorded as `created_by` / `resolved_by`.

### 2. The forecast is deterministic code, not Gemini

The planner is a pure function with no I/O. The same inputs always give the same plan, every figure is an integer cent, and it is unit tested. Gemini is not used to compute anything, because language models are unreliable at compound-interest and date arithmetic and a wrong number in a kid's money plan costs trust. Gemini stays optional (section 8).

**Inputs** (assembled by the Worker from the last 8 completed Monday to Sunday weeks, `America/New_York`):

| Input | How it is derived |
|---|---|
| Counted balance | `users.savings_cents` plus active investment principal. |
| Active Time Vaults | Each active vault's `matures_at` and `maturity_cents`. |
| Weekly income `I` | The **median** of weekly positive money in `point_ledger`, excluding internal moves (Savings and Time Vault principal), sibling transfers, Savings interest and Time Vault bonuses. The median damps one-off bonus weeks. |
| Weekly spending `S` | The **median** of weekly money out, excluding internal moves and sibling transfers. Broken down by reward title and adjustment category using the same aggregation as Insights (`spendingBreakdown`). |
| Observed saving habit | The 8-week average weekly Savings deposit (including Auto-save) and Time Vault purchase principal. This is the **baseline plan**: "what you are doing now". |
| Chore headroom | The kid's repeatable assigned chores with their payout and how many more completions each period allows. |
| History quality | The number of completed weeks with any activity. |

**The plan being forecast** has four numbers, all weekly: `savingsCents`, `vaultCents` (split into the `$5` / `$10` / `$20` / `$50` presets, at most 10 active), `vaultTermDays` (14, 30, or 90), and `extraChoresPerWeek` (using the kid's average payout per extra chore). The baseline plan is the observed habit. The what-if panel edits a copy of it.

**Simulation** (day steps, at most 1,095 days, so about 1,100 iterations per run):

- Each **Monday**, the plan's deposits are applied, limited by what the week can afford: `deposit = min(planned, max(0, income - spending))`. A plan that is unaffordable is flagged `overBudgetCents` and the simulation uses the affordable amount, so a kid cannot "plan" money they do not earn.
- Each Monday, Savings earns `floor(min(balance, 50_000) / 100)`, the same 1%-a-week rule as [ADR 0035](0035-kid-savings-account.md), and the simulation **assumes interest is redeemed weekly**. The screen says so, and unclaimed interest is a nudge, not a lever.
- A new Time Vault matures after its term. Matured payouts (principal plus bonus) are assumed to be redeemed **into Savings**. A vault that matures after the target date still counts its principal, but its bonus only lands on the day it matures, so a goal that needs the bonus is reached on that later day and shows as behind. The screen warns "this vault matures after your goal date".
- The run stops on the first day `counted >= target`, or after 1,095 days (`projectedDate = null`, shown as "Not at this pace").

**Rules fixed when the planner was built** (step 3), so the numbers are the same everywhere:

- **Deposits happen on Mondays after today.** Day 0 is today and is never a deposit day, so the first deposit and the first interest payment land on the next Monday (a kid who has not saved yet this week is not credited for it). Deposits and interest are never pro-rated inside a week.
- **Order on a day:** vaults that mature that day pay out first, then (on a Monday) interest, then the week's deposits.
- **Savings first, vaults second.** The week's affordable money is `income + extraChores * choreValue - spending`, never below zero. Savings takes up to its planned amount, and Time Vaults take up to their planned amount from what is left. `overBudgetCents` is `planned total - affordable`, never below zero.
- **Vaults are packed greedily** into `$50`, `$20`, `$10` and `$5` vaults, largest first, and a vault is skipped when the kid already has 10 running (existing vaults count). Money that does not fit a preset is not invested and stays unspent. Vault money comes from Spendable, so buying one raises the counted amount by its principal. When it matures, its bonus is added to the counted amount and the payout (principal plus bonus) goes into Savings.
- **`gapCents`** is the target minus the counted amount on the target date at the expected pace, and is 0 unless the status is `behind`.
- **Weekly pace (`weeklyNeededCents`)** is a constant weekly Savings deposit on every Monday after today, in whole dollars, found by binary search. It **ignores what the kid can afford** (the caller compares it with the kid's usual leftover money for the `too_big` Home state). It is `0` when interest and the vaults the kid already has are enough, and `null` when no deposit can do it because the target date is today, in the past, or before the next Monday. `GoalForecast.weeklyNeededCents` is filled in only when the status is `behind`. Call `findWeeklyPace` for any other state.
- **Slow weeks** reruns the plan with `min(slowIncome, income)`, so the slow line is never faster than the expected line. **No growth** keeps the deposits and drops interest and vault bonuses.
- **Warning flag** `vaultMaturesAfterTarget` is true when an existing vault matures after the target date, or when the plan buys vaults whose term, counted from the first Monday, ends after it.
- Bad numbers (negative, `NaN`, infinite) are treated as `0`, and a vault term that is not 14, 30 or 90 buys nothing.

**Outputs:**

- `projectedDate` and `weeksToGoal` for the expected case, and `daysVsBaseline` for what-ifs.
- Weekly series for the chart: expected, **slow weeks**, **no growth** (same deposits, no interest or bonuses), and Time Vault maturity markers.
- `status`:
  - `reached`: counted is already at the target.
  - `ahead`: the expected date is at least 7 days before the target date.
  - `on_track`: the expected date is on or before the target date.
  - `behind`: the expected date is after the target date, or there is none. The response includes `gapCents` and `weeklyNeededCents`.
- `confidence`: `low` when fewer than 4 completed weeks have any activity (the screen labels the forecast "early estimate" and hides the slow-weeks band), otherwise `normal`.

### 3. The band shows slow weeks, not market risk

Betterment-style charts draw a band of market outcomes. Here growth is a fixed rule, so the band means **how much slower the kid gets there in a slow earning week**:

- The **expected** line uses median weekly income.
- The **slow weeks** line reruns the same plan with the 25th-percentile weekly income (spending stays at the median).
- The band is the area between them. When the plan is affordable even at the 25th percentile, the band collapses to the line, which tells the kid the plan is safe.
- There is no upside band. Surplus above the plan stays in Spendable and is not projected, because the app does not save it automatically.

### 4. Levers

The planner returns a ranked list of ways to close a gap or finish sooner. Each is a number the kid can see move the chart:

| Lever | How it is computed |
|---|---|
| **More chores** | For each repeatable chore with headroom, "do N more per week", using that chore's own payout. Ranked by smallest effort that closes the gap. |
| **Spend less on a reward** | For the biggest reward items in `spendingBreakdown`, "skip one `<reward title>` a week" frees that reward's price each week. The freed amount is added to weekly Savings in the what-if. The reward the kid is saving for is never offered as something to skip. |
| **Save or vault more** | "Move `$X` a week from what is left over into Savings or a Time Vault." Shown only when there is leftover. |
| **Pick a longer vault** | Only when a longer term still matures before the target date. |
| **Move the date** | The date the current plan reaches the target. |

Reward language is **generic**: it uses whatever reward titles the household created. The app makes **no health, screen-time, or "too much for your age" claims** and quotes no studies. A parent decides what is too much, not the app.

### 5. Kid experience

- A third pane on the kid **Investments** switcher: **`Savings` | `Time vaults` | `Goal`**. The **Investments** tab badge is unchanged. A kid with no goal sees a short explainer and a **Set a goal** button.
- **Setting a goal** opens one dialog with a two-choice switch at the top, **A money amount** or **A reward from the shop**:
  - **A money amount:** a dollar field with quick chips (`$25`, `$50`, `$100`, `$200`) and an optional name ("Savings goal" if left empty).
  - **A reward from the shop:** a list of the kid's own active rewards with prices, most expensive first, each showing how much of its price the kid already has in Savings and Time Vaults. A reward priced above `$10,000.00` is not listed. An empty shop shows "Ask a parent to add a reward you want".
  - Both choices then ask for a **target date**, pre-filled with the date the kid's current habit would reach the target, or 90 days out when it never would, so the kid starts from something realistic. They see the forecast for that date before saving.
  - A reward goal can only change its date. To save for a different reward, cancel and set a new goal.
- **Shop shortcut:** on the kid's **Shop** (Rewards tab), a reward the kid cannot yet afford has a small **Save for this** button that opens the same dialog with that reward selected. It is hidden while the kid already has an active goal.
- **Goal pane**, top to bottom:
  1. A progress ring with `$counted of $target` and the status chip (icon plus text, never color alone).
  2. A headline sentence: "You'll hit it on Feb 20, 9 days early".
  3. **Try a different plan** panel (the what-if, with a line saying "Nothing is saved"): sliders for weekly Savings (`$1` steps), **Lock away each week** (`$5` steps, the money that goes into Time Vaults, with a line saying it cannot be spent until the vault ends and then comes back with a bonus) and weekly rewards spending, a **Lock it away for** select (the same 14, 30 and 90 day presets as the buy dialog), and an **Extra earnings in chores per week** slider (one step is one average chore's pay, shown as a dollar amount, not a count of chores). The **Lock it away for** select is disabled while **Lock away each week** is `$0`, because a term only matters when money goes into a vault. On desktop each row is capped at 40rem so the fields line up. Under the sliders one sentence says what they add up to ("In a typical week you'd earn about `$15`, save `$5`, lock away `$0` in Time Vaults and spend `$3` on rewards. That leaves `$7`."), so there is no allocation bar. Spending starts at what the kid spends now, says so ("You are currently spending on average `$X` per week."), and has a **Reset to `$X`** button once it is moved. When the plan costs more than the week's income, the panel says "you'd need to earn $X more". Changes move a large **goal date** readout with a "N days sooner/later than now" chip, announced to screen readers on release (`aria-live="polite"`).
  4. The **forecast chart**: history up to Today, then expected, slow-weeks band, target line, a faded **current plan** ghost line beside the **new plan** (what-if) line, each ending in a dot that says "Goal reached in X days" on hover, a **finish flag** where the line meets the target, and Time Vault maturity markers drawn as steps (the bonus is only paid at maturity). A thin timeline strip under it marks the current-plan and what-if arrival dates.
  5. "Ideas to get there faster": a plain list to read, not something to tap. Each idea says how many days sooner it gets the kid there, and only ideas that really help are shown, best first. Ideas are measured against the kid's real plan, so the list does not move as the sliders move, and nothing in it changes the sliders. The kid tries an idea by moving the sliders. The move-the-date idea is a sentence only; **Edit goal** is the way to change the date.
- The what-if runs **in the browser** on every control change, with no API call per movement. The panel is not saved: closing the screen resets it to the baseline. A later version may let a kid pin a plan.
- Charts use the existing Carbon-themed ECharts setup ([ADR 0030](0030-chat-insights.md), [ADR 0031](0031-general-insights-and-categories.md)). All text and controls are keyboard-operable and pass the axe checks ([ADR 0039](0039-browser-ui-tests.md)).
- **Parent Insights, Investments tab:** a read-only goal card per kid (title, progress, status, projected date). Parents change a goal only through View as kid.

### 5a. Weekly nudge on kid Home

A kid with an active goal sees one **weekly goal card** at the top of **Home**, above the history. Its job is to turn the forecast into one small action this week, with a button that opens the existing **Deposit** dialog ([ADR 0035](0035-kid-savings-account.md)).

**Numbers** (computed by the Worker with the planner, so the card needs no browser simulation):

- **Weekly pace** (`weeklyNeededCents`): the smallest constant weekly Savings deposit that reaches the target by the target date, starting this week, counting existing active Time Vaults at their maturity and Savings interest redeemed weekly. It is found by a bounded binary search over the planner (about 25 runs of about 1,100 steps). It is rounded **up to the next whole dollar** (minimum `$1`) so the card says "$3", not "$2.87". If the goal is already on track with no new deposits, the pace is `$0`.
- **Added this week** (`addedThisWeekCents`): money the kid moved from Spendable into Savings or Time Vaults since this Monday `00:00` (`America/New_York`), minus money moved back to Spendable (withdrawals and early cancels), floored at `$0`. It includes Auto-save. It excludes Savings interest and Time Vault bonuses, because those are not the kid's own saving.
- **Left to save** = `max(0, weeklyNeeded - addedThisWeek)`.

**States** (the card shows exactly one, checked in this order: `bought`, `waiting_parent`, `reached` or `ready_to_buy` or `waiting_vault`, then `too_big`, then `on_pace`, then `save_more` or `no_spendable`):

| State | When | Card |
|---|---|---|
| `reached` | **Amount goal:** counted is at the target | "You reached your savings goal!" with a **See your goal** button. |
| `ready_to_buy` | **Reward goal:** `Savings + available Spendable >= price`, and no request for it is waiting | "You have enough for *Lego set*!" with a **Get it** button. It opens **Withdraw** with the missing amount filled in (skipped when Spendable already covers the price), then the kid requests the reward in the shop. |
| `waiting_vault` | **Reward goal:** counted is at the price but the money is still in an active Time Vault | "Almost there! Your Time Vault pays out on Mar 3, then you can get *Lego set*." |
| `waiting_parent` | **Reward goal:** a request for the reward is pending | "Waiting for a parent to say yes to *Lego set*." No button. |
| `bought` | **Reward goal:** an approved redemption exists since the goal was set | "You got *Lego set*!" with a **Done** button that completes the goal. |
| `too_big` | The weekly pace is more than the kid's median weekly income minus median spending (the plan is not affordable at their usual pace) | A calm line ("*Lego set* needs about `$8` a week, which is more than you usually have left over") and a **Deposit** button that opens the Deposit dialog with no amount filled in (or **Open my chores** when Spendable is `$0`). The levers and the date change stay on the Goal pane. It never fills in an amount the kid cannot afford. |
| `on_pace` | Left to save is `$0` | A **congratulation** ("You saved your `$3` for the week! You're on track for *Lego set*") plus an **extra nudge**, below. |
| `save_more` | Left to save is above `$0`, and the kid has Spendable money | "This week: save `$3` for *Lego set*", a small progress bar (`$1 of $3`), and a **Save `$2`** button that opens Deposit with `$2` filled in. When Spendable is less than what is left, the button fills in what the kid has and the line says so. |
| `no_spendable` | Left to save is above `$0`, and Spendable is `$0` | "Earn a little this week to keep going toward *Lego set*" with an **Open my chores** button. No Deposit button. |

The name in the copy is the reward's title for a reward goal, and the goal's name for an amount goal ("your savings goal", or what the kid typed).

**No goal yet.** A kid with no active goal (the Worker answers `{ state: 'none' }`) sees a short prompt on the same tile: "Set a savings goal. Pick something you want to save for and see how soon you can get it." Its **Set a goal** button opens the same **Set a savings goal** dialog the Goal pane uses, right on Home, so the kid does not have to find the Investments tab first. Saving the goal turns the prompt into the weekly goal card; closing the dialog leaves the prompt. **Dismiss** hides it for the rest of the household day, on this device only, like the other states. A failed read of the kid's data shows "Could not open that right now" and no dialog. A kid who has just finished a goal has no active goal, so they see the prompt for the next one.

**Extra nudge** (`on_pace` only; the reached, buying, and `too_big` states never show it):

- The Worker tries extra amounts of **`$1`, `$2`, then `$5`**, skipping any more than **half the kid's available Spendable** so a nudge never drains them, and picks the **smallest** one that moves the date by **at least 1 day**. It reruns the planner with that one-time deposit this week and reports `daysSooner`, plus `extraInterestCents` (the extra counted value at the target date beyond the amount itself).
- Copy is built only from those computed numbers: "Want to save a little extra? Saving an extra `$2` now gets you to *Lego set* **3 days sooner**, and it earns about `$0.45` in interest by Mar 1." The button is **Save `$2`** and opens Deposit with `$2` filled in.
- If no extra amount moves the date by at least a day, or the kid has under `$1` available, the extra nudge is **not shown**. The app never states a benefit it has not computed, and never rounds "0 days" up to something encouraging.

**Behavior and tone rules:**

- The card is framed as **this week's goal**, never as falling behind. Status words such as **Behind** appear only on the Goal pane, never on Home. No guilt copy, no countdown pressure, and no mention of what the kid "should" give up.
- **Dismiss** hides the card for the rest of that New York day. The choice is kept on the device, per kid and day, and is not sent to the server. The card returns the next day and resets each Monday.
- With under 4 active weeks of history, the card keeps its numbers but adds "early estimate".
- The Deposit dialog gains one optional prop, `suggestedCents`, which pre-selects the amount (a preset chip when it matches one, otherwise the Custom field). The kid can change it, and everything else about Deposit ([ADR 0035](0035-kid-savings-account.md)) is unchanged, including idempotent `clientId` retries. After a successful deposit, Home re-reads the card, which moves to `on_pace` and shows the congratulation and the extra nudge.
- The card appears in **View as kid** with full parity ([ADR 0022](0022-view-as-kid-is-full-fidelity.md)) and **never on a parent's own Home**. There is **no push notification** in v1.
- The card is online only. Offline, it is simply not shown.

### 6. Additive schema (`migrations/0034_savings_goals.sql`)

```sql
CREATE TABLE savings_goals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kid_id INTEGER NOT NULL REFERENCES users (id),
  kind TEXT NOT NULL DEFAULT 'amount' CHECK (kind IN ('amount', 'reward')),
  -- Set for a reward goal. The reward is never deleted (archived only), so this stays valid.
  reward_id INTEGER REFERENCES rewards (id),
  -- Amount goal: what the kid typed or "Savings goal". Reward goal: the reward title when set.
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 40),
  -- Amount goal: the target. Reward goal: the price when the goal was set, used only if the
  -- reward later leaves the shop (otherwise the live reward price is the target).
  target_cents INTEGER NOT NULL CHECK (target_cents BETWEEN 1 AND 1000000),
  target_date TEXT NOT NULL,          -- America/New_York YYYY-MM-DD
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'cancelled')),
  created_at INTEGER NOT NULL,        -- UTC epoch seconds
  resolved_at INTEGER,
  created_by INTEGER NOT NULL REFERENCES users (id),
  resolved_by INTEGER REFERENCES users (id),
  client_id TEXT NOT NULL UNIQUE,     -- idempotency for create
  -- A reward goal has a reward, an amount goal does not, and an amount goal is at least $1.00.
  CHECK ((kind = 'reward') = (reward_id IS NOT NULL)),
  CHECK (kind = 'reward' OR target_cents >= 100)
);
-- At most one active goal per kid, enforced by the database.
CREATE UNIQUE INDEX savings_goals_one_active ON savings_goals (kid_id) WHERE status = 'active';
CREATE INDEX savings_goals_kid_created ON savings_goals (kid_id, created_at DESC);
```

Additive only ([ADR 0004](0004-deploy-pipeline.md)). The table is mutable by design, so `scripts/check-migrations.js` needs no change. The date range, the one-active-goal rule, the `$10,000.00` cap, and "the reward is active and offered to this kid" are also validated in the route. The "was the reward bought" read uses the existing `reward_redemptions (kid_id, reward_id, requested_on)` index.

### 7. API surface (server-scoped per ADR 0003)

- **Kid routes**, always scoped to `actor.id`:
  - `GET /api/me/goal`: the active goal (or `null`), counted balance split into Savings and Time Vaults, `reached`, the planner inputs the browser needs for the what-if (baseline plan, income and spending medians, chore headroom, reward spending breakdown, vault rules), the Worker-computed baseline forecast, and the last 5 resolved goals. For a reward goal it also returns the reward (`id`, `title`, live `priceCents`, `icon`, and whether it is still offered), `readyToBuy`, and the purchase state (`none`, `pending`, or `approved`). Build step 2 returns everything except the planner inputs and the forecast, which build step 4 adds once the planner exists.
  - `POST /api/me/goal` with `{ kind: 'amount', title?, targetCents, targetDate, clientId }` or `{ kind: 'reward', rewardId, targetDate, clientId }`. The reward list in the dialog comes from the existing shop route (`GET /api/me/rewards`).
  - `PATCH /api/me/goal/:id` with any of `title`, `targetCents`, `targetDate` for an amount goal, or `targetDate` only for a reward goal.
  - `POST /api/me/goal/:id/complete`, and `POST /api/me/goal/:id/cancel`.
  - `GET /api/me/goal/nudge`: the Home card (section 5a). Returns `{ state, goalTitle, targetDate, weeklyNeededCents, addedThisWeekCents, leftToSaveCents, availableCents, suggestedDepositCents, extra: { cents, daysSooner, interestCents } | null, earlyEstimate }`, or `{ state: 'none' }` when the kid has no active goal. Read-only.
- **Parent preview twins** ([ADR 0022](0022-view-as-kid-is-full-fidelity.md)): the same under `/api/admin/kids/:id/goal`, including `/api/admin/kids/:id/goal/nudge`.
- **Parent Insights:** the existing Investments insights response gains a `goals` array (read-only, one entry per scoped kid).
- All routes are **online only** (spec section 6). They join the generated authorization matrix test, so a kid reading or changing a sibling's goal fails the build.
- **Budget** ([ADR 0002](0002-hosting-and-budget.md)): one batched read per kid, bounded to 8 weeks of ledger rows with the existing per-kid caps and indexes (`point_ledger (kid_id, created_at)`, `savings_ledger (kid_id, created_at, id)`, `investments (kid_id, status, matures_at)`). The planner runs about 1,100 integer steps per scenario, well inside the 10 ms CPU cap.

### 8. Where the planner lives, and Gemini

- The planner is a dependency-free pure module in the Worker (`src/worker/goalPlanner.ts`) and a mirror in the web bundle (`src/web/goalPlanner.ts`), the same pattern as `investments.ts` and `growthComparison.ts`. The web bundle cannot import from `src/worker`. A **parity test runs the same fixtures through both copies** so they cannot drift. The Worker copy is authoritative for anything it returns or stores.
- **As built**, the two files are identical from the first `import` line down (only the opening comment differs, and both import the same-named constants from their own `investments.ts` and `savings.ts`). `tests/goalPlanner.test.ts` compares that code as text as well as running the fixtures, so **change both files together**.
- **Gemini is not required and not used in v1.** The headline and lever text are templated ("Do 3 more *Dishes* a week and you'll reach it by Jan 15").
- **Possible follow-up:** a read-only `query_goal` tool in `src/worker/gemini.ts` ([ADR 0029](0029-read-only-gemini-assistant.md)) that returns the planner output, so the assistant can answer "what if I save $2 more a week?" with computed numbers and kid-friendly wording. It would be `actor.id`-scoped like every other tool and would not change any data.

### 9. Build order

1. This ADR and the spec update (spec section 5.15).
2. Migration `0034_savings_goals.sql`, the goal repository, and the kid and twin routes, with the authorization matrix and idempotency tests. Includes both goal kinds: a reward the kid is not offered, an archived reward, and a reward over `$10,000.00` are all refused. **Done** (`tests/goals.test.ts`).
3. The planner module (Worker and web mirror), with unit tests: target already met, date in the past, no history, unaffordable plan, vault matures after the target, interest cap, horizon cap, a reward price that changes, a reward that leaves the shop, ready-to-buy with money split across Savings and Spendable, and parity. **Done** (`tests/goalPlanner.test.ts`). It covers the forecast, the status, the slow-weeks and no-growth lines, and the weekly pace. Step 6 later added the extra nudge (`findExtraNudge`). The lever cards (step 5) are built in the web bundle on top of `projectPlan`, not in the planner module.
4. Goal pane: ring, status, headline, and forecast chart. Also adds the planner inputs and the baseline forecast to `GET /api/me/goal`.
5. What-if panel: allocation bar, steppers, goal date readout, and lever cards.
6. Home weekly nudge: the `goal/nudge` routes, the pace and extra-nudge planner functions, the Home card, and the Deposit dialog's `suggestedCents` prop. **Done** (`tests/goalNudge.test.ts`, `tests/ui/KidHomeGoalCard.test.tsx`).
7. Parent Insights goal card. **Done** (`tests/goalInsights.test.ts`, `tests/ui/InvestmentInsightsGoals.test.tsx`).
8. UI, Worker, ledger-invariant (a goal never writes a ledger) and e2e tests, plus `docs/architecture.md` and `docs/test-plan.md` updates. **Done** (`tests/ledgerInvariants.test.ts`, `tests/ui/GoalSetDialog.test.tsx`, `e2e/goals.spec.ts`).

## 10. Build log and handoff

Each build step is its own task. This section records what a step left behind and what the next one needs, so a new task can start from the repo alone. Update it as the last act of every step.

### Step 1: ADR and spec. Done

- This ADR, spec section 5.15, the Views and offline table updates, acceptance criterion AC9, and the README entry.

### Step 2: goal, migration and routes. Done

- `migrations/0034_savings_goals.sql`, `src/worker/goals.ts` (limits), `src/worker/repositories/goals.ts`, `src/worker/routes/goalInput.ts` and `goalRoutes.ts` (kid routes under `/api/me/goal` and parent twins under `/api/admin/kids/:id/goal`), wired in `src/worker/index.ts`.
- Tests: `tests/goals.test.ts` (24 tests). `tests/helpers.ts` and `e2e/helpers/db.ts` clear `savings_goals`.
- `docs/architecture.md` has the table row and the index row.
- **Not in the routes yet:** the `goal/nudge` routes, the planner inputs and the baseline forecast on `GET /api/me/goal`, and the `goals` array on the parent Investments insights.

### Step 3: planner. Done

- Files: `src/worker/goalPlanner.ts`, its identical mirror `src/web/goalPlanner.ts`, `tests/goalPlanner.test.ts` (47 tests), `tests/raw.d.ts` (lets a test import source as text with `?raw`), and `src/web/goalPlanner.ts` added to `tests/tsconfig.json`.
- Public functions (the rules are in section 2, "Rules fixed when the planner was built"):

| Function | Use |
|---|---|
| `forecastGoal(input, plan)` | The whole forecast: `status`, `confidence`, the `expected`, `slow` and `noGrowth` projections, `gapCents`, `weeklyNeededCents`, `overBudgetCents`, `vaultMaturesAfterTarget`. Used by `GET /api/me/goal` (step 4) and the Goal pane. |
| `projectPlan(input, plan, growth?, incomeCents?)` | One run of a plan. A projection has `reachedDay`, `projectedDate`, a weekly `series` for the chart, vault `maturities` for the markers, `countedAtTargetCents` and `overBudgetCents`. The what-if panel (step 5) calls this on every control change. |
| `findWeeklyPace(input)` | Whole-dollar weekly Savings deposit needed by the target date (`0`, or `null` when impossible). Home nudge (step 6). |
| `daysSooner(baseline, whatIf)` | The "N days sooner or later" chip. `null` when either run never reaches the goal. |
| `classifyStatus(...)`, `isRewardReadyToBuy(...)` | `reached`, `ahead`, `on_track`, `behind`, and the reward "ready to buy" rule. |
| `addDaysYmd`, `daysBetweenYmd` | Calendar-day arithmetic on `YYYY-MM-DD` text. |

- **Step 4 must assemble `PlannerInput` in the Worker**, because the planner takes numbers and has no database access: `todayYmd` and `targetDate` (New York dates), `targetCents` (the reward's live price for a reward goal), `savingsCents`, `vaults` (each active vault's `maturesOn` as a New York date, `principalCents` and `payoutCents` from `maturity_cents`), `incomeCents` and `slowIncomeCents` (the median and 25th percentile of weekly income over the last 8 completed weeks), `choreValueCents` (average payout per extra chore), and `activeWeeks`. The baseline `PlannerPlan` comes from the observed habit: the 8-week average weekly Savings deposit and Time Vault purchase, the usual term, `extraChoresPerWeek: 0` and the median weekly spending.
- Known limits, accepted for v1: interest is not pro-rated inside a week, the plan deposits only on Mondays, and what-if lever search (step 5) and the extra nudge (step 6) are new code on top of `projectPlan`.

### Step 4: Goal pane, ring, headline, and forecast chart. Done

- **Worker** (`src/worker/repositories/goals.ts`): `buildPlannerInputs` assembles `PlannerInput` and `PlannerPlan` from a D1 batch (5 queries: active vaults, 8-week point-ledger income/spending buckets, repeatable assigned chores, 8-week savings-deposit average, 8-week vault-purchase average). `getKidGoalPayload` now calls `forecastGoal` and returns `plannerInputs` and `forecast` (both `null` when no active goal).
- **API types** (`src/web/api.ts`): `KidGoalPayload`, `KidGoal`, `GoalHistoryEntry`, `GoalForecastResponse`, `GoalPlannerInputs`, `PlannerPlan`, `PlannerVault`, `PlannerProjection`, `PlannerSeriesPoint`, `PlannerMaturityMarker`, `GoalForecastStatus`, `GoalConfidence`, `GoalPurchase`, `GoalKind`, `GoalReward`. Functions: `getKidGoal`, `createGoal`, `updateGoal`, `completeGoal`, `cancelGoal`.
- **UI** (`src/web/views/GoalPane.tsx`): SVG progress ring, status chip (`Tag`), headline sentence, ECharts line chart (expected / slow-weeks band / no-growth / target lines + maturity markers), behind-status gap card, Celebrate/Done/Edit/Cancel actions, past-goal history list.
- **UI** (`src/web/views/GoalSetDialog.tsx`): Carbon `Modal` with two-choice `ContentSwitcher` (amount / reward), dollar chips, optional name, `DatePicker`, live estimated-date hint from the browser-side planner (`projectPlan`), create/edit routing.
- **UI** (`src/web/views/Investments.tsx`): third "Goal" `Switch` in the `ContentSwitcher`, `getKidGoal` added to the `Promise.all` load, `GoalPane` renders in the goal sub-pane, `GoalSetDialog` and "Cancel goal" confirmation modal wired up.
- **Styles** (`src/web/styles.scss`): `.goal-ring*`, `.goal-chip-row`, `.goal-headline`, `.goal-chart-legend`, `.goal-dialog-*`, `.goal-reward-*`, `.goal-amount-chips`.
- **Tests** (`tests/ui/Investments.test.tsx`): `getKidGoal` mock added (`noGoal` default in `beforeEach`), `GoalPane`/`GoalSetDialog` stubs added. All 2327 tests pass.
- **Not in this step:** the what-if panel (step 5), the Home nudge card and `goal/nudge` routes (step 6), the Parent Insights goal card (step 7).

### Step 5: What-if panel and lever cards. Done

- **API types** (`src/web/api.ts`): `GoalChoreHeadroom` added. `GoalPlannerInputs` gains `choreHeadroom: GoalChoreHeadroom[]` and `spendingBreakdown: Array<{ title, weeklyMedianCents }>`.
- **Worker** (`src/worker/repositories/goals.ts`): `GoalChoreHeadroom` added. `GoalPlannerInputs` gains the same two new fields. `ChoreRow` gains `title`. New `RewardSpendRow` interface. `buildPlannerInputs` runs a 6th query (top reward spending by title over 8 weeks), builds `choreHeadroom` and `spendingBreakdown`, and includes them in the returned object.
- **UI** (`src/web/views/GoalPane.tsx`): file header updated to `steps 4–5`. Added `WhatIfState` and `WhatIfAction` types plus `whatIfReducer`. `useReducer` drives the what-if panel; `projectPlan` and `forecastGoal` run in the browser on every change. `AllocBar` component (four-color allocation strip). The What if? Tile contains the allocation bar, legend, five `NumberInput` steppers (Savings $1, Vault $5, Vault term 14/30/90d toggle, Extra chores, Spending $1), over-budget warning, and a `goal-whatif-result` div with the projected goal date plus an "N days sooner/later" `Tag` (announced `aria-live="polite"`). `LeverCards` component: "More chores" per `choreHeadroom` entry, "Skip one <reward>" per non-goal `spendingBreakdown` entry, "Move leftover" when leftover ≥ $1, and "Move the date" when the current plan differs from `targetDate`. Tapping a lever dispatches the matching `WhatIfAction`. `buildChartOption` now takes `whatIfProjection` and renders it as a green line with the baseline faded to a ghost dashed line when the what-if differs. Legend updated.
- **Styles** (`src/web/styles.scss`): `.goal-alloc-bar`, `.goal-alloc-segment`, `.goal-alloc-{savings,vault,spending,leftover}`, `.goal-alloc-legend`, `.goal-alloc-label*`, `.goal-whatif-fields`, `.goal-term-row`, `.goal-term-buttons`, `.goal-whatif-over-budget`, `.goal-whatif-result`, `.goal-whatif-date`, `.goal-whatif-delta`, `.goal-legend-whatif`, `.goal-lever-list`, `.goal-lever-card`, `.goal-lever-icon`, `.goal-lever-text`, `.goal-lever-chevron`.
- **Tests** (`tests/ui/GoalPane.test.tsx`): 30 new tests covering empty state, ring/status/headline, what-if panel (steppers, allocation bar, N-days chip, Reset button, term buttons), and lever cards (chore, skip-reward, leftover, goal-reward exclusion, applying levers). 2357/2357 tests pass.
- **Later rework after hands-on use:** the allocation bar and its legend were removed (the bar's width changed as sliders moved and it was unclear what it measured), replaced by the one-sentence weekly summary (`.goal-whatif-summary`). The **Vault term** select is disabled at `$0` Time Vault. The "N extra chores at about `$X` each" label was removed from the chores slider. The lever cards are no longer buttons: they are a read-only list measured against the baseline plan, so the Added state, the **Undo changes** button and the click-to-apply behavior are gone. The `.goal-alloc-*`, `.goal-lever-summary`, `.goal-lever-card-applied` and `.goal-lever-chevron` styles were deleted.
- **Not in this step:** the Home nudge card and `goal/nudge` routes (step 6), the Parent Insights goal card (step 7).

### Step 6: Home weekly nudge. Done

- **Worker:** `src/worker/goalNudge.ts` is the pure classifier (`classifyNudge`, `earlyNudgeState`, `leftToSaveCents`, `vaultPayoutDate`) and picks exactly one state in the order of section 5a. `src/worker/repositories/goalNudge.ts` reads the goal, Spendable, and this Monday's moves into and out of Savings and Time Vaults, then calls `findWeeklyPace` and `findExtraNudge`. `getGoalNudge` is read-only and never writes a goal or a ledger row. `src/worker/routes/goalRoutes.ts` adds `GET /api/me/goal/nudge` and the twin `GET /api/admin/kids/:id/goal/nudge`.
- **Planner** (`src/worker/goalPlanner.ts` and the identical mirror `src/web/goalPlanner.ts`): `EXTRA_NUDGE_CENTS` (`$1`, `$2`, `$5`), `ExtraNudge`, and `findExtraNudge`. The parity test still compares both files as text, so change both together.
- **UI:** `src/web/views/KidHomeGoalCard.tsx` renders the one card, with "Dismiss" kept on the device per kid and day. `Home.tsx` shows it for a kid and for View as kid, never on a parent's own Home. `SavingsTransferModal.tsx` gains the optional `suggestedCents` prop. `src/web/api.ts` adds `getGoalNudge` and the `GoalNudge` types. `KidScreens.tsx` passes what Home needs to open Rewards from the card. `styles.scss` adds the `.goal-nudge-*` rules.
- **Tests:** `tests/goalNudge.test.ts` (classifier and routes, including sibling isolation, the admin twin and the no-ledger-write check), `tests/ui/KidHomeGoalCard.test.tsx` (28 tests), new cases in `tests/goalPlanner.test.ts` and `tests/ui/SavingsTransferModal.test.tsx`. All 2434 tests pass, and typecheck and ESLint are clean.
- **Lint fixes carried over from steps 4 and 5:** `GoalSetDialog.tsx` no longer sets the target date from an effect. The date is now the suggested date unless the kid picked one for the current target, and a new amount or reward brings the suggestion back. Unused imports were removed from `GoalSetDialog.tsx`, `GoalPane.tsx` and `tests/ui/GoalPane.test.tsx`.
- **Not in this step:** the Parent Insights goal card (step 7), and the authorization matrix, e2e, and ledger-invariant additions plus the `docs/architecture.md` and `docs/test-plan.md` updates (step 8).

### Step 7: Parent Insights goal card. Done

- **Worker** (`src/worker/repositories/insights.ts`): `getParentInvestmentInsights` returns a new `goals: ParentGoalInsight[]`, one entry per scoped kid (all active kids, or the one chosen with `kidId`). Each entry has `kidId`, `kidName`, `kidAvatarVersion` and `goal`, which is `null` for a kid with no active goal. `ParentGoalSummary` carries `id`, `kind`, `title`, `targetCents`, `targetDate`, `countedCents`, `savingsCents`, `vaultsCents`, `reached`, `status`, `projectedDate`, `gapCents`, `confidence`, `purchase` and `rewardOffered`. It is built from `getKidGoalPayload`, the same read the kid's own Goal screen uses, so a parent and a kid always see the same figures. No new route: the existing `GET /api/admin/insights/investments` (already parent-only, so it is already in the authorization matrix) returns the extra field. The kid's `GET /api/me/insights/investments` and its View-as-kid twin are unchanged.
- **Cost:** one goal read per scoped kid (about 7 D1 queries, plus 6 more for a kid with an active goal), run in parallel. A household has a handful of kids, and the reads use the same per-kid indexes as step 4.
- **UI** (`src/web/views/InvestmentInsights.tsx`): a read-only **Savings goals** tile at the top of the Parent Investments tab. Each kid row shows the avatar, `<kid> · <goal title>`, a Carbon `ProgressBar` (`$counted of $target`), a status tag (**Reached**, **Ahead of pace**, **On track**, **Behind**), "Goal date `<date>` · At their pace: `<date>`" or "Not at their current pace", the dollar gap when behind, "Early estimate" with under 4 active weeks, and a note when a reward goal's reward has left the shop. A reward goal also shows **Waiting for a parent** or **Bought** from the shop history. A kid with no goal shows "No active goal". The tile has no buttons: parents change a goal only through View as kid. Parent wording may say **Behind**, because the "never say behind" rule in section 5a applies to the kid's Home card only.
- **Shop shortcut & dynamic reward loading** (`src/web/views/Shop.tsx`, `GoalSetDialog.tsx`, `Investments.tsx`): on the kid's Shop, an available reward the kid cannot yet afford displays a **Save for this** button when there is no active goal and its price is within the `$10,000` cap. `GoalSetDialog` now dynamically loads active rewards via `getKidRewards`, sorting most expensive first with a "You have $X saved" progress indicator, removing the stub list from `Investments.tsx`.
- **API types and styles:** `ParentGoalSummary` and `ParentGoalInsight` in `src/web/api.ts`, and `.goal-insight-row` in `src/web/styles.scss`.
- **Tests:** `tests/goalInsights.test.ts` (8 tests: an entry per kid with `goal: null` when none, title and progress and status and gap, parity with the kid's own `GET /api/me/goal`, reached, the `kidId` filter, cancelled goals ignored, a reward that left the shop keeps its stored price and is flagged, a kid gets 403, and no ledger row is written). `tests/ui/InvestmentInsightsGoals.test.tsx` (7 tests). `tests/ui/Shop.test.tsx` (9 tests covering the "Save for this" button, cap, active goal hiding, dialog opening and preview routing). `tests/goals.test.ts` (5 tests verifying planner inputs for kids with no active goal).
- **Spec:** section 5.12 (Parent Insights Investments tab) and section 5.15 status line updated.
- **Not in this step:** the e2e test, the authorization matrix additions for the goal routes, the ledger-invariant test across all goal routes, and the `docs/architecture.md` and `docs/test-plan.md` updates (step 8).

### Step 8: tests and documentation. Done

- **Authorization matrix:** no new code. `tests/authorization-matrix.test.ts` reads the app's route table and calls every route as an anonymous visitor, both kids and a parent, so the kid routes (`/api/me/goal*`) and the twins (`/api/admin/kids/:id/goal*`) were already covered from step 2 on, and it fails the build if a goal route ever gets no rule. Sibling isolation with real data stays in `tests/goals.test.ts` and `tests/goalNudge.test.ts`.
- **Ledger invariants:** `tests/ledgerInvariants.test.ts` now runs one goal action after every random money step: set an amount or reward goal, set one through the parent twin, read the goal and the nudge (as the kid and through the twin), edit the date, complete (a `409` is expected until the goal is reached or bought) and cancel. It uses its own PRNG (`seed + 7919`), so the money sequence of each seed is the same as before. After each goal action it compares both ledger row counts and every user's `balance_cents`, `reserved_cents` and `savings_cents` with what they were before, then the existing I1 to I7 checks run as usual. It also fails if no goal was ever set in a run, so the actions cannot silently become no-ops.
- **UI:** `tests/ui/GoalSetDialog.test.tsx` (29 tests) is new, because `Investments` and `Shop` only render a stand-in for the dialog. It covers the amount limits and the cents sent, the optional name, the quick chips, the reward list (the kid's own shop, most expensive first, nothing over the cap, "Have it!" and the saved amount), the empty and unreadable shop, the Shop shortcut preselecting a reward, edits sending only what changed, a reward goal being locked to its reward, the explained refusals and the fresh `clientId` on a retry, and the parent preview sending the kid's id. `GoalPane`, `KidHomeGoalCard` and the Parent Insights tile already had view tests from steps 4 to 7.
- **E2E:** `e2e/goals.spec.ts` runs on desktop and mobile. A kid with `$5.00` in Savings sets a named `$10.00` goal, sees `$5.00 of $10.00` while Spendable is ignored, and sees the Home card. Both ledgers and the balances are checked to be unchanged by setting it. The parent sees the goal on Insights, Investments, and the other kid sees none. After a second deposit the kid taps **Celebrate!**, the goal moves to Past goals, a second goal is cancelled behind a confirmation, and at the end the ledgers hold only the two real deposits. axe runs on the dialog and the Goal pane.
- **Docs:** `docs/architecture.md` (testing table), `docs/test-plan.md` (counts and goal coverage) and `docs/spec.md` (section 5.15 status, and the Home and Shop rows no longer say "Planned"). The table row and indexes for `savings_goals` were added in step 2.
- **Known gap:** `formatDollars` prints `$10000.00` with no thousands separator, so the dialog's maximum message reads "Maximum is $10000.00". This is existing behavior in `src/web/format.ts` and was left alone.
- **Known flaky tests:** two full-suite runs failed once each, in `tests/goalNudge.test.ts` and `tests/goalInsights.test.ts`, and both files pass when run alone. The cause is not found yet. It is written up, with the likely fix (pass the tests a fixed `now`), in [test-plan.md](../test-plan.md#known-flaky-tests).

### Step 9: staging feedback on the Goal pane. Done

Fixes and changes after looking at the Goal pane on staging, in `src/web/views/GoalPane.tsx`, `src/web/styles.scss` and `tests/ui/GoalPane.test.tsx`:

- **What if? controls:** the `NumberInput` steppers are now Carbon `Slider`s, the three vault-term buttons (which overflowed the card on a phone) are a Carbon `Select` using `INVESTMENT_TERM_PRESETS`, and **Extra chores a week** became **Extra earnings in chores per week**, a dollar slider stepping by one average chore's pay (the planner still takes a whole number of chores, so the slider converts). The money sliders share one top, the week's income plus the most extra chores. Spending shows what the kid spends now and has a **Reset to `$X`** button. The baseline spending is the 8-week median, which the copy calls an average.
- **Ideas did nothing:** the cards changed the what-if, but it is far above them, and two of the three kinds had no effect on the date even then. The planner caps Savings at what the week can afford (income, plus extra chores, minus spending), so an extra chore or a skipped reward changed nothing unless Savings also rose. Each idea now moves the controls it really affects. The date each idea would give is computed by the planner, so ideas that would not help are dropped, the rest show "N days sooner", and a tapped card stays as **Added** with the new date and an undo. The move-the-date idea used to reset the what-if. It now opens Edit goal, and is only shown for an amount goal, because a reward goal cannot be edited.
- **Forecast chart:** the x axis now ends at the latest of the goal date and the projected dates. Before, the slow-weeks run (up to three years when the kid never gets there) set the axis, which squashed the plan into one corner. The band is built on the expected line's own dates so the two stacked series line up, axis labels show the year on spans over about ten months, the y axis top is a tidy number instead of `$227`, and the target line is labelled. The tooltip no longer throws (it passed a number to `formatDate`). The key under the chart is HTML drawn with the chart's own colors, because the old text key was blue while the line was purple. The chart sits in `.goal-chart-wrap`, which clips the SVG to the card, and uses `containLabel` so the grid cannot bleed past the right edge on a phone. This was fixed from the code and the screenshots, not reproduced in a browser.
- **Buttons**, from the Carbon button guidance: one primary per screen, a danger button for a destructive action, and a danger tertiary is only paired with a primary (primary + danger tertiary, or primary + tertiary + danger tertiary), never with a tertiary or ghost on its own. So **Cancel goal** is `danger--tertiary`, **Edit goal** is the primary (and steps down to tertiary when **Celebrate!** is shown), and **Celebrate!** lost its icon so no button in the group has one.

## Alternatives considered

- **Count Spendable toward the goal.** Rejected: the money is one tap from being spent on a reward, so progress would swing up and down. Counting Savings and Time Vaults rewards setting money aside. (Spendable is only counted for the last step of a reward goal, "ready to buy", because that is where the reward is paid from.)
- **Reward goals only.** Rejected: "I want $200 in savings" is a goal with no reward behind it, and both kinds share one forecast, so supporting both costs little.
- **A goal that buys the reward or completes itself.** Rejected: it would put goal logic in the money-critical redemption path ([ADR 0019](0019-buying-rewards.md)) and skip the parent's approval. The goal only reads redemptions.
- **Monte Carlo market-style band.** Rejected: growth is rule-based, so the only uncertainty is weekly earnings, and the 25th-percentile rerun explains that more honestly and costs almost nothing on the Worker.
- **Let Gemini write the plan.** Rejected: it cannot be trusted with arithmetic, it spends free-tier quota, and the screen would not work when Gemini is rate limited.
- **Screen-time tracking or health guidance.** Rejected: the app only knows reward purchases, not device use, and fixed hour limits are not a claim the app can back. Reward spending is generic and works for any family.
- **Saving the what-if plan.** Deferred: a stored plan raises questions about what "on track" means against a plan the kid may not follow. The baseline is what the kid actually does.

## Consequences

- One new table and migration, no change to the money invariants, and no new `point_ledger` or `savings_ledger` writers.
- `docs/spec.md` gains section 5.15 and updates to the Views table, the offline table, and the acceptance criteria in the same change. `README.md` lists this ADR. `docs/architecture.md` gets the table row and index when migration 0034 lands.
- Because a migration is added, remind the owner to run `npm run backup` before and after deploying it ([runbook](../runbook.md#when-to-take-a-backup)).
- The forecast is an **estimate from the past 8 weeks**. The screen must say so, show "early estimate" for new households, and never present a date as a promise.
