# Product spec

Status: **v1, approved by owner 2026-11-23.** This is the source of truth for what the app does. How it is built lives in [architecture.md](architecture.md). Delivery order lives in [roadmap.md](roadmap.md).

## 1. Purpose

A household chore and reward progressive web app (PWA). Parents define chores and rewards. Kids mark chores done and request rewards. Parents approve or refuse both. Points map 1:1 to US cents.

## 2. Hard constraints

| Constraint | Rule |
|---|---|
| Cost | Strictly $0/month. Free tiers only, with no paid add-ons. See [ADR 0002](adr/0002-hosting-and-budget.md). |
| Design system | Carbon Design System v12 alpha packages (`@carbon/react`, `@carbon/styles`), pinned to exact versions. |
| Platform | Installable PWA. Primary devices are Android phones, plus desktop browsers. |
| Privacy | Two of the users are minors. No real household data or secrets in git. |

## 3. Users and roles

| Role | Count | Can do |
|---|---|---|
| Parent | 2 | Everything: manage chores, assignments, rewards, approvals, adjustments, users. Sees all kids' data. |
| Kid | 2 (Leo, 14; Maya, 9) | See and act on **only their own** assignments, balance, history, and redemptions. |

**Sibling isolation is a hard rule.** A kid must never be able to read or infer the other kid's assignments, balance, history, or redemptions. It is enforced on the server (see [ADR 0003](adr/0003-auth-and-authorization.md)), not just by UI routing.

A parent can **preview** a kid's screen ("View as kid", [ADR 0007](adr/0007-parent-preview-of-kid-view.md)). The preview shows exactly what the kid sees and allows every action the kid can take ([ADR 0022](adr/0022-view-as-kid-is-full-fidelity.md)), so a parent can test the whole flow or help a kid. This is not signing in as the kid: the parent's session is unchanged, each action is recorded with the parent as actor, and a parent still approves every request.

Single household. There is no multi-household support in v1.

## 4. Authentication

- All four users sign in with **email + a 6-digit one-time code**. No passwords or PINs.
- A successful sign-in creates a session that lasts about 90 days (rolling) on that device.
- Parents add a user by email. The sign-in screen never reveals whether an email is registered.
- Parents can see and revoke a user's sessions (devices).
- **Optional demo mode**: when the Worker var `DEMO_MODE = "true"` is set on a dedicated demo deployment, email-code sign-in is disabled (`404`) and replaced by one-click sign-in for three fixed synthetic personas (**Alex** Parent, **Maya** Kid, **Leo** Kid) with 24-hour non-rolling sessions, an optional `DEMO_ACCESS_CODE` gate, a persistent demo banner with one-tap persona switching, disabled image uploads (`403 demo_uploads_disabled`), and locked Manage People mutations (`409 demo_protected`). When `DEMO_MODE` is unset or false, all demo routes return `404` and normal household sign-in is unaffected.

## 5. Domain rules

### 5.1 Points and money

- 1 point = 1 US cent. 100 points = $1.00.
- Stored as **integer cents**. Displayed as both points and USD, for example `250 pts · $2.50`.
- The **ledger** is append-only and is the source of truth. Balance is the sum of the ledger.
- **Available** points = balance minus pending reservations (pending redemptions).
- A balance never goes below zero available. Neither a redemption nor a parent deduct can take more than the kid's available money (ADR 0020).

### 5.2 Chore templates

A template is a reusable definition.

| Field | Notes |
|---|---|
| Title, description | Plain text. |
| Value (cents) | Paid for each approved completion. |
| Max completions per period | Integer, default 1. See 5.4. |
| Archived | Hidden from new assignments. History is kept. |

### 5.2a Building a chore

Parents never see templates or assignments. A **chore** is one form: name, optional preset category (`Learning`, `Cleaning`, `Kitchen`, `Household`, `Personal & health`, `Bonus`), repeat (every day, weekdays, days of the week, monthly, or one time), times per period, value, an optional Carbon icon and kids ([ADR 0008](adr/0008-single-form-chore-builder.md), [ADR 0009](adr/0009-chore-icons.md), [ADR 0031](adr/0031-general-insights-and-categories.md)).

- Saving creates the template and one assignment per kid together. Editing changes the name, category, value, schedule and limit **for all kids at once**.
- By default, every kid assigned to a chore earns the same amount. When a chore is assigned to more than one kid, the parent can toggle **Different amount per kid** to set a custom dollar amount for each kid (stored as an optional override on `chore_assignments.value_cents`). Each kid only sees their own amount, and approving freezes that kid's amount onto the submission.
- **Size / effort tiers (optional):** a chore can instead define 2–5 named tiers with their own dollar values (for example `Small $0.25`, `Medium $0.50`, `Large $1.00`) so multi-size chores like washing dishes live under one tile with unified caps, badges, and weekly habits. Tiered pricing is mutually exclusive with **Different amount per kid**. Kids see the price range on the card and must pick one tier when tapping **I did it**; the chosen tier label and server-authoritative payout are stamped onto the submission so later edits never change pending or past items.
- **Require a note (optional):** a parent can toggle **Require a note from the kid** on any chore so kids must type a non-empty note before sending it for approval (enforced in the UI and on the server).
- A kid unticked in the edit form has only their own assignment archived, so their history stays. Ticking them again restores it.
- Changing the schedule removes that chore's open occurrences that nobody has submitted, so the kid sees the new schedule. Done, expired and submitted ones stay.
- **Archive replaces delete.** History is kept. Kids stop seeing an archived chore, including today's occurrence.
- Different schedules for different kids need separate chores.

### 5.3 Assignments and occurrences

An **assignment** says which template, which kid, and when. Assigning to "both kids" creates one independent assignment per kid. There is no shared pool and no claiming.

| Type | Behavior |
|---|---|
| Recurring | Cadence: **daily**, **selected weekdays**, **weekly**, or **monthly**. |
| Ad-hoc | One-off. Optional due date. Stays open until done or archived. |

An **occurrence** is one concrete, dated instance of a recurring assignment, or the single instance of an ad-hoc one.

Recurrence rules:

- Time zone is `America/New_York`. Days roll over at local midnight.
- Weeks start on **Monday**. "Weekly" means once per Monday-to-Sunday week, on any day. "Monthly" means once per calendar month, on any day. For a fixed day of the week, use selected weekdays with one day.
- Occurrences are **created when the kid's chores are read**, not on a schedule. Opening the list creates any that are due and expires any that have passed. Reading twice never creates duplicates.
- An occurrence **expires** at the end of its period. Missed chores carry nothing over and cost nothing, but a kid can still send one late (5.5).
- A kid can look back at the **previous 30 days** (never future days) and sees each chore as Open, Done or Missed. Opening a past day creates the occurrences it should have had, already expired ([ADR 0012](adr/0012-past-day-chores.md)). A chore missed on a past day can still be sent, up to **7 days back**; older days are view only ([ADR 0014](adr/0014-late-completion-undo-notes.md)).
- A submission made before expiry can still be approved or rejected afterward, even on a later day. A chore that was paid is shown as done, never as missed.

### 5.4 Repeatable chores and caps

- Each template has `max completions per period`. Examples: "Take out trash" with a cap of 5 per day.
- The cap is **per kid, per period**. The period follows the cadence (day, week, or month). For ad-hoc chores, the cap is the total completions allowed (usually 1).
- Kids do not compete. Each kid has an independent counter, with no cross-kid tracking.
- A **pending** or **approved** submission uses a slot. A **rejected** submission frees its slot.
- Every approved submission pays the full chore value.

### 5.5 Submissions and approval

1. A kid marks a chore done, picks a size tier when the chore has tiers configured, and adds a comment (optional by default, or mandatory when **Require a note** is turned on). This creates a **pending** submission.
2. A parent **approves** or **rejects**, with an optional note of up to 500 characters (on the parent Home, section 7).
   - **Approve** pays the chore's value (or the submitted tier's frozen value for tiered chores). The amount is frozen on the submission and one row is written to the ledger. Approving the same submission twice, even at the same time, pays once. A $0 chore is approved without a ledger row. Parents can also **Adjust & approve** a pending chore or bonus request with a different dollar amount in one step (automatically recording `Adjusted from $X.XX to $Y.YY` in the review note), or **Batch approve** multiple pending items at once (with credits processed before debits and one consolidated summary notification per kid).
   - **Reject** pays nothing and frees the slot, so the kid can try again. The note is shown to the kid.
   - When approvals reach the chore's cap, that day's occurrence becomes done. Below the cap it stays open for another try.
   - A done chore stays on today's list as **Approved**, so it does not vanish. A done one-off chore stays for 24 hours after review.
3. A rejected submission can be resubmitted, if the cap allows. Every attempt stays in the history.
   - The kid sees four states on a chore: open, **awaiting approval**, **approved**, and **not approved** (with the parent's note).
   - "I did it" shows on today and the previous 7 days while tries are left, and goes away at the limit. Tapping it opens a dialog with an optional note of up to 500 characters, which the parent sees on Home. A late send keeps the chore Missed until a parent approves it, then it becomes done and is paid. A chore that can be done more than once shows "Awaiting approval x2" or "Approved x1". A kid can **Undo** a send that is still awaiting approval, which frees the try. A send a parent has decided cannot be undone. A parent previewing a kid sees "Mark as done" ([ADR 0013](adr/0013-parent-sends-chore-for-kid.md), [ADR 0014](adr/0014-late-completion-undo-notes.md)): it makes the same pending submission, stamped with the parent's name, and a parent still approves it on Home.
   - Each tap carries a device-made id, so a double tap or a retry is applied once and never uses two slots.
4. There is no bonus field on approval. A bonus is an ad-hoc adjustment or kid bonus request with a preset category and reason (5.6, [ADR 0020](adr/0020-ad-hoc-adjustments.md), [ADR 0031](adr/0031-general-insights-and-categories.md)). Linking an adjustment to a submission is not built.

### 5.6 Ad-hoc adjustments and bonus requests

- A parent can add or remove points at any time (ADR 0020). Home has two icon buttons, Add money and Deduct money, beside the kid's balance. Each opens a dialog with a direction-aware preset category (`Bonus / gift`, `Coins & cash`, `Refund`, `Correction`, `Other` for add; `Consequence / fine`, `Purchase / cash-out`, `Correction`, `Other` for deduct), an amount, a reason and an optional note ([ADR 0031](adr/0031-general-insights-and-categories.md)).
- A **reason is mandatory** (1 to 100 characters) and is written to the ledger. The free-text note is optional (up to 500 characters).
- A deduct can take at most the kid's **available** money (balance minus pending reservations). A bigger deduct is refused, so an adjustment never makes a balance negative.
- An adjustment appears as a transaction in the kid's Home history (signed amount, Adjustment tag, and category tag when set), also in View as kid. A mistake is fixed by a new adjustment, never by editing one.
- A kid can request an ad-hoc bonus from Chores (**Request bonus**) by picking a preset category (`Coins & cash`, `Extra help`, `Learning`, `Reimbursement`, `Other`), an amount (with a live points/dollars preview, additive coin chips for `Coins & cash`, quick-amount chips for other categories, and a decimal-slip confirmation guard at `$10.00+`), and an explanation. A parent approves (optionally adjusting the amount in one step) or rejects it on Home; nothing is paid until approved.

### 5.7 Rewards store

- A parent creates, edits, prices (in cents, up to `$10,000.00`), and archives rewards ([ADR 0010](adr/0010-rewards-shop.md), [ADR 0044](adr/0044-one-time-rewards-and-photos.md)). A reward has a name, a description, a price, an optional photo (uploaded, dragged, or pasted from the clipboard, cropped or fit to a square and stored in D1 up to 100 KB) that overrides its optional Carbon icon, the kids who can see it, and either a repeatable **daily limit** or **one-time purchase** mode.
- The **daily limit** is how many times one kid may buy a repeatable reward in one New York day. It is enforced when a kid requests ([ADR 0019](adr/0019-buying-rewards.md)): only waiting and approved requests count, so a refused or cancelled one frees the slot.
- A **one-time purchase** reward ([ADR 0044](adr/0044-one-time-rewards-and-photos.md)) can be bought at most once per assigned kid across all time. The server blocks duplicate requests (`409 already_purchased`) while a redemption is pending or once approved, and re-enables purchase if a pending request is cancelled or refused. While pending it stays on the kid's **Pending** tab across days; once approved it moves to **Received** as **Purchased** across days and cannot be chosen for a new Savings Goal, while the parent catalog shows who has requested or purchased it until archived.
- A parent can open or close **each kid's shop** with its own switch ([ADR 0011](adr/0011-per-kid-shop-switch.md)), so one kid can lose shop access while the other keeps theirs. A kid with a closed shop still sees the list, with a notice, and cannot request anything.
- A kid sees only the rewards set up for them.
- A kid requests a reward, with an optional note. The request **reserves** the cost immediately, so it needs available points of at least the cost. A kid can **cancel** a request that is still waiting. A parent previewing a kid can buy and cancel for them, recorded with the parent as actor. **Earlier days** ([ADR 0022](adr/0022-view-as-kid-is-full-fidelity.md)): the Rewards screen has a Today button and a date picker like Chores. A kid can look back 30 days, and can buy for today or up to 7 days back ("I bought it yesterday and forgot to ask"). The daily limit counts per day. The price is still reserved at once and charged when a parent approves. Undo is cancelling a request that is still waiting. A purchase a parent already approved is corrected by the parent with Adjust money.
- A parent approves or refuses, with an optional comment.
  - Approve: the reservation becomes a final ledger debit. If the kid's balance no longer covers the price, approve is blocked ("insufficient"), the request stays waiting, and the parent can still refuse it.
  - Refuse (or cancel): the reservation is released.
- The price is snapshotted at request time. Later price changes do not affect existing requests.

### 5.8 History and audit

- Parents see all history. A kid sees only their own.
- History shows approved and refused chores and redemptions with: timestamps, the reviewer, kid and parent comments, and the outcome.
- Ledger entries are never edited or deleted. Corrections are new entries.

### 5.9 Kid-to-kid transfers

- A kid can ask to send money to the other kid ([ADR 0021](adr/0021-kid-to-kid-transfers.md)). Home has a **Send money** button beside the balance. It opens a dialog with the person to send to, an amount (at least $0.01, at most $1,000) and an optional comment (plain text, up to 500 characters).
- Only a kid sends, but a parent previewing a kid sees the same Send money button and can send and cancel for them, recorded with the parent as actor ([ADR 0022](adr/0022-view-as-kid-is-full-fidelity.md)). The request still waits for approval. The recipient must be another active kid, never the sender.
- The request starts **waiting** and **reserves** the amount on the sender, like a reward request, so it needs available points of at least the amount. The sender can **cancel** it while it waits, which releases the reservation.
- A parent sees the waiting transfer on Home under the **sender**, with the comment, and approves or rejects it (a reject takes an optional note).
  - Approve: the sender is debited and the recipient is credited, as two linked ledger entries written in one batch. If the sender's balance no longer covers the amount, or the recipient is no longer an active kid, approve is blocked, the request stays waiting, and the parent can still reject it.
  - Reject (or cancel): the reservation is released and no ledger entry is written.
- **Privacy** (ADR 0003): a kid sees only their own side and the other kid's display name, never the other kid's balance or history. The sender sees the transfer from the moment it is sent, with the parent's note if rejected. The recipient sees it only once approved, with the sender's name and the comment. A rejected or cancelled transfer is never shown to the recipient, and a cancelled one is not shown to the sender either.
- **Without approval** (optional): a parent can turn on **Send money without approval** in **App settings**. It is off by default. While it is on, a send moves the money at once and nobody has to approve it, including a send made while previewing a kid. A send the sender cannot afford is still refused, and requests already waiting stay for a parent.
- A transfer appears in each kid's Home history (signed amount, Transfer tag), also in View as kid. Sending twice by a retry or double tap applies once.
- Transfers are online only (section 6).

### 5.10 Push notifications

- Delivered to phones running the Capacitor Android APK via Firebase Cloud Messaging ([ADR 0028](adr/0028-push-notifications.md)). Browser-only sessions do not receive push notifications.
- When the Android app opens after sign-in, it asks for Android notification permission right away and registers the phone unless the person turned notifications off in **My settings**.
- Signing out, revoking a device or deactivating a person stops notifications to that device immediately.
- **Parents are notified when:** a kid submits a chore, requests a reward, requests a transfer, or completes an instant transfer (when **Send money without approval** is on). Actions made by a parent in "View as kid" do not notify that same parent.
- **Kids are notified when:** a parent approves or refuses their chore, reward or transfer; a parent adds or deducts money; or a sibling sends them money (once approved, or immediately when **Send money without approval** is on). A refused transfer notifies only the sender, preserving sibling privacy (5.9).
- Tapping a notification opens Home and refreshes the screen. Retries and double-taps never send duplicate notifications.

### 5.11 Read-only assistant

- Parents and kids can open a full-screen read-only Gemini chat assistant from a Chat icon button in the header next to the profile menu, and close it via the chat header's close button or `Escape` ([ADR 0029](adr/0029-read-only-gemini-assistant.md)).
- The assistant answers read-only questions about chore completions, balances, Savings accounts (balances, weekly interest, transfers), ledger entries, reward purchases, investments (Time Vault CDs) and kid-friendly explanations of how Savings and Time Vaults work, adjustments, bonus requests, and kid-to-kid transfers. It never modifies data.
- **Sibling isolation (ADR 0003):** parents can ask across the whole household (including transfers between two kids); kids can only search their own data (and approved transfers involving them, without the sender's private parent review note), enforced on the server.
- The assistant is online-only and keeps active conversation history only in browser memory (never in `sessionStorage`).
- **Parent Chat insights ([ADR 0030](adr/0030-chat-insights.md)):** kid chat turns (question, assistant reply, derived topic, tools used, conversation ID, and outcome) are recorded in D1 so parents can review usage trends, visualizations, an on-demand Gemini theme summary, and full questions and replies on the **Chat** tab of **Insights** ([ADR 0031](adr/0031-general-insights-and-categories.md)). Parent chats are never logged, and the kid chat welcome screen notes that parents can review chat activity.

### 5.12 Insights and My progress

- Parents and kids can open **Insights** from the chart icon button next to the Chat button in the header ([ADR 0031](adr/0031-general-insights-and-categories.md), [ADR 0034](adr/0034-kid-investments.md), [ADR 0035](adr/0035-kid-savings-account.md)).
- **Parent Insights:** opens with four tabs: **Chores & money** (default), **Investments**, **Habits & badges**, and **Chat**. The **Chores & money** tab provides timeframe (`7d` / `30d` / `90d` / `All`) and kid filters, KPI tiles (Earned, Spent, Net change, Chores done), clickable per-kid summary cards, and Carbon-themed ECharts visualizations (Earned vs. spent cash flow, total-value Balance over time per kid, Chores by category with `$` / count toggle, Top chores with `$` / completions toggle, and Rewards & spending breakdown with `$` / count toggle). The **Investments** tab shows a kid filter, KPI tiles (In Savings, Currently investing, Pending bonuses + next maturity date, Total earned from Savings interest and Time Vault bonuses, Follow-through rate), a 3-series Spendable vs. Savings vs. Time Vaults chart, Time Vaults by duration chart, plus active and recently resolved lists. The **Habits & badges** tab shows each kid's live weekly habit progress, active countdown challenges, earned and in-progress chore badges, and total habit/badge/challenge bonuses paid.
- **Kid My progress:** opens strictly single-kid analytics with a Back button and three tabs: **Overview** (`7d` / `30d` / `90d`, chore streak & personal best, earned this week vs. last week, savings rate, total-value balance journey, chores by category with `$` / count toggle, top chores with `$` / completions toggle, and spending with `$` / count toggle), **Investments** (In Savings, Currently investing, Next payout, Total interest & bonus earned, Vaults completed, duration breakdown chart, active and past Time Vaults), and **Achievements** (Ready to claim payouts, earned chore badges and challenge trophies, and in-progress chore badge ladders). In the header, kids (and parents in **View as kid**) see a Trophy icon for **My progress**. A parent in **View as kid** sees that previewed kid's **My progress** under the "Viewing as `<name>`" banner.
- All Insights endpoints are online-only and enforce strict sibling isolation on the server (ADR 0003).

### 5.13 Kid investments (Savings account & Time Vault CDs)

- **Three-bucket progression:** **Spendable (0%) -> Savings (1%/week, flexible) -> Time Vault CDs (+4% / +10% / +35%, locked)** ([ADR 0034](adr/0034-kid-investments.md), [ADR 0035](adr/0035-kid-savings-account.md)). Inside the kid **Investments** tab, a Carbon `ContentSwitcher` switches between **`Savings`** and **`Time vaults`**.
- **Savings account ([ADR 0035](adr/0035-kid-savings-account.md)):**
  - **Weekly interest:** `1%` (`100` bps) per completed Mon–Sun calendar week (`America/New_York`), computed on the **time-weighted average Savings balance across the week** with every moment capped at **`$500.00`** interest-bearing principal (max `$5.00/week` per kid; kids can hold more than `$500.00`, and first-week or mid-week deposits start earning right away pro-rated for the rest of the week). Formula: `Math.floor(qualifyingAverageCents / 100)`.
  - **Interactive compounding (zero cron):** unclaimed completed weeks are evaluated lazily on read and stack safely across missed weeks. Tapping **Redeem interest** claims all pending qualifying weeks atomically directly into **Savings** (compounding going forward) and plays a random reward celebration sound.
  - **Instant transfers:** **Deposit** (Spendable -> Savings) and **Withdraw** (Savings -> Spendable) modals offer quick-select chips (`$1`, `$5`, `$10`, `$20`, `All`) plus a custom dollar input, and show a live preview of how the move changes Monday's projected interest. Both require no parent approval, respect pending Spendable reservations on deposit, and stay available even when `shop_open = 0` ([ADR 0011](adr/0011-per-kid-shop-switch.md)).
  - **Auto-save / Auto-sweep rules:** kids (and parents in View as kid) can optionally enable **Auto-save** on the Savings pane in two modes: **% of earnings** (`1%`–`100%` of each newly approved chore or bonus automatically moved to Savings) or **Keep Spendable cushion** (keeps up to `$Y` available in Spendable and sweeps excess newly approved earnings into Savings). Auto-saves run atomically inside the approval batch (`ref_type = 'auto_save'` in `savings_ledger`, `ref_type = 'savings_deposit'` in `point_ledger`) and never count against manual transfer rate limits.
- **Time Vault CDs ([ADR 0034](adr/0034-kid-investments.md), [ADR 0035](adr/0035-kid-savings-account.md)):**
  - Kids invest preset amounts (`$5`, `$10`, `$20`, or `$50`) into fixed-term **Time Vault (CD)** investments with guaranteed flat maturity bonuses: **14 days (`+4%`)**, **30 days (`+10%`)**, or **90 days (`+35%`)**.
  - **Funding & payout choice:** when opening a Time Vault, the kid chooses to fund it from **Spendable** or **Savings** (no parent approval, works even when `shop_open = 0`, max **10 active Time Vaults** per kid). When redeeming a matured Time Vault, a destination modal lets the kid cash out principal + bonus to **Spendable** or **Savings**, plays a random reward celebration sound, and offers a one-tap **"Re-invest $X.XX"** shortcut.
  - **Early cancel:** hidden once matured. Cancelling early opens a loss-aversion confirmation modal showing progress so far and the exact free bonus forfeited, requiring typing `CANCEL` to confirm; 100% of original principal is returned immediately to **Spendable** with no bonus.
- **Gifted Time Vaults ([ADR 0045](adr/0045-parent-gifted-time-vaults.md)):** a parent taps **Gift Time Vault** beside Add and Deduct money on a kid's Home and picks an amount (`$5`, `$10`, `$20`, `$50`, or a custom amount from `$1.00` to `$1,000.00`), a term (14, 30 or 90 days, same bonuses), and an optional message of up to 140 characters. The gift does not debit the kid's Spendable or Savings and writes no ledger row until the kid redeems it at maturity, as for any Time Vault. It counts toward the 10-active cap, is locked until maturity (no early cancel), appears as a dismissible celebration banner on the kid's **Home** screen (with a shortcut to **Time vaults** and a persistent **Dismiss** button), and shows on the kid's **Time vaults** list with a **Gift** tag and the note. The kid gets one push when it is gifted. Insights count the gift principal as earned when it is gifted and the bonus as earned when redeemed, and History & ledger shows it as money received.
- **Full View-as-kid parity:** parents previewing a kid ([ADR 0022](adr/0022-view-as-kid-is-full-fidelity.md)) can deposit, withdraw, redeem Savings interest, and open/redeem/cancel Time Vaults, always recording the signed-in parent as `actor_id` / `created_by` / `resolved_by`.
- **Balances & badge:** whenever a kid has money in Savings or active Time Vaults, those amounts appear beside their spendable balance (on Kid screens and Parent Home). The **Investments** tab badge counts matured Time Vaults ready to redeem plus `1` when Savings interest is ready to redeem.
- **Explainer & growth explorer:** beside the balance on the **Investments** tab, a **"How money grows"** button opens an interactive comparison modal where kids can pick a starting amount (`$5`–`$100`), timeframe (`30 days` / `90 days` / `1 year`), and compounding toggle to visually compare Spendable, Savings, and Time Vaults. Both sub-panes also include an explainer link that opens the read-only Assistant and auto-sends a canned explainer prompt (also available as a kid starter pill in Chat).
- **Honest accounting:** internal principal transfers (Spendable <-> Savings, Spendable/Savings <-> Time Vault) are excluded from Insights earned/spent totals, while redeemed Savings interest and Time Vault bonuses count as earned and balance-over-time charts track total net worth (`Spendable + Savings + Time Vaults`). Savings and Time Vaults are online only (section 6).

### 5.14 Weekly habit streaks, per-chore achievement badges, and countdown challenges

- **Weekly habit goals ([ADR 0036](adr/0036-habits-achievements-and-challenges.md)):**
  - Parents may enable a **Weekly habit goal** on any chore template in **Manage chores**: a target of **`3` to `7` days per Monday–Sunday week** (`America/New_York`) and an end-of-week cash bonus (`$0.00` to `$1,000.00`).
  - Only weeks starting on or after the week tracking was enabled qualify (no retroactive back-pay). Each approved submission credits the occurrence's local calendar day (`period_key` when `YYYY-MM-DD`, otherwise the NY date of `submitted_at`), so late parent approval never breaks a habit day.
  - Once Sunday ends, completed weeks meeting the target appear as **Ready to claim**; claiming credits Spendable atomically in `point_ledger` (`ref_type = 'habit_week_bonus'`) and plays a built-in celebration chime.
- **Per-chore achievement badges ([ADR 0036](adr/0036-habits-achievements-and-challenges.md)):**
  - Parents create custom chore-specific badges (individually or in multi-tier ladders, e.g., `"Reading Champion"`, `"Dish Defender"`, `"Keyboard Ninja"`) in **Challenges & badges**, choosing a chore, a metric (**Consecutive days**, **Total completions**, or **Weekly goals in a row**), threshold, optional custom icon, and cash payout (`$0.00` to `$1,000.00`).
  - Every badge counts **only from its `starts_on` date** (defaulting to today; parents may pick a past date to align a mid-season ladder or a future date to queue upcoming seasons like `"2027 Spring"` hidden from kids until that day), supports an optional **season label** (e.g. `"2027 Winter"`) and **end date** (`ends_on`), and awards at most **1 credit per chore per calendar day**. Unearned seasonal badges hide after `ends_on`, while already-qualified or claimed trophies stay permanently in the kid's Trophy Case.
- **Reusable Countdown Challenges ([ADR 0036](adr/0036-habits-achievements-and-challenges.md)):**
  - Parents create dated **Countdown Challenges** (title, optional description and season label, inclusive `starts_on` / `ends_on` dates, target count of approved completions—capped at **1 per qualifying chore per calendar day** so repeating one chore twice in a day counts as 1 while completing distinct chores on the same day counts once each—optional subset of qualifying chores, and bonus payout; includes a one-click Christmas Countdown preset).
  - Active challenges show a live countdown card and progress bar on Kid Home; reaching the target within the challenge window unlocks an instant **Claim** payout (`ref_type = 'countdown_challenge'`) and a permanent trophy.
- **Instant claim & View-as-kid parity:** claiming habit bonuses, chore badges, and countdown challenges requires no extra parent approval, works even when `shop_open = 0`, plays a built-in celebration chime, is online-only (section 6), and works in full fidelity in **View as kid** ([ADR 0022](adr/0022-view-as-kid-is-full-fidelity.md)).

### 5.15 Savings goals and goal forecast

Built ([ADR 0041](adr/0041-savings-goals-and-forecast.md), which has the step-by-step build log): the goal itself (set, edit, complete, cancel and read, for both goal kinds, for the kid and through View as kid), the forecast planner, the Goal pane (progress ring, status chip, headline, ECharts forecast chart), the what-if panel (allocation bar, sliders, vault term select, N-days-sooner chip), lever cards (more chores, skip a reward, move leftover, move the date), the weekly goal card on kid Home, the **Save for this** shortcut on the Shop, and the read-only goal card per kid on Parent Insights -> Investments. The goal routes are covered by the authorization matrix, the ledger invariant property test and a browser end-to-end test (`e2e/goals.spec.ts`).

- **Setting a goal:** a kid sets one active goal, either **a money amount** (`$1.00` to `$10,000.00`, with an optional name, for example "$200 in savings") or **a reward from the shop** (one of the kid's own active rewards, which becomes the goal's name and whose live price is the target), plus a target date (tomorrow to 3 years out, `America/New_York`) that starts pre-filled from the kid's current saving habit. A reward the kid cannot yet afford also has a **Save for this** button in the Shop. A kid can edit an amount goal's name, amount and date, and a reward goal's date only. Kids complete and cancel their own goal. A parent can do the same in **View as kid** and sees each kid's goal, read-only, on Parent Insights -> Investments. No parent approval is needed to set a goal.
- **What counts:** `Savings balance + active Time Vault principal`. Spendable does not count, so moving money into Savings or a Time Vault advances the goal and spending Spendable on a reward does not set it back. A Time Vault's bonus counts once the vault matures. A goal never locks money, moves money, or writes a ledger row.
- **Reaching it:** when the counted amount reaches the target, an amount goal shows as reached and the kid taps **Celebrate** (reward sound), which marks it completed. Nothing changes on a read. The server refuses Celebrate and Done (`409 not_reached`) until the goal is reached, or the reward has been bought.
- **Reward goals:** a goal never buys anything. When the kid's Savings plus available Spendable cover the reward's price, the goal says so and **Get it** opens Withdraw with the missing amount filled in, then the kid requests the reward in the Shop as usual, with the normal parent approval, daily limit and shop switch. If the money is still inside an active Time Vault, the goal shows when the vault pays out. After a parent approves the request, the goal shows **Done** to complete it. If a parent changes the reward's price, the goal follows the new price. If the reward is archived or no longer offered to the kid, the goal becomes a plain amount goal at the last price.
- **Forecast:** a deterministic projection from the kid's last 8 completed Monday to Sunday weeks: median weekly income, median weekly spending, and the kid's current weekly Savings and Time Vault habit. It applies the real rules (1% a week Savings interest with the `$500` cap, Time Vault bonuses paid at maturity, at most 10 active Time Vaults), assumes interest is redeemed weekly and matured vaults are paid into Savings, and never plans deposits the kid does not earn. It gives a projected date, a status (**Ahead**, **On track**, **Behind**, or **Reached**), and an "early estimate" label with fewer than 4 active weeks. The status chip uses an icon and text, never color alone.
- **Try a different plan:** the kid can change weekly Savings (`$1` steps), the amount locked away each week in Time Vaults (`$5` steps, 14, 30 or 90 day term), extra chores a week, and rewards spending, and the projected goal date, the chart, and a "N days sooner/later" chip update at once. Rewards spending is generic: it uses the household's own reward titles, and the app makes no screen-time or health claims. The what-if is not saved.
- **Chart:** history to Today, then the expected line, a slow-weeks band (rerun with 25th-percentile income), the target line, a "no growth" line, Time Vault maturity markers, and a finish flag where the line meets the target.
- **Levers:** ranked suggestions to close a gap or finish sooner (more of a chore the kid already does, skipping one purchase of a reward the kid buys, saving or vaulting leftover money, a longer vault that still matures in time, or moving the date).
- **Weekly goal card on kid Home:** one card above the history. The Worker works out the smallest whole-dollar amount the kid needs to move into Savings or Time Vaults each Monday-to-Sunday week to reach the target on time, and how much of it they have already moved this week (Auto-save counts; interest and bonuses do not). While some is left, the card says "This week: save `$X` for *<goal>*" (the reward's title, or the goal's name) with a progress bar and a **Save `$Y`** button that opens the Deposit dialog with that amount filled in (or **Open my chores** when Spendable is `$0`, or **Deposit** when the goal needs more than the kid usually has left over, which opens the Deposit dialog with nothing filled in). For a reward goal the card also covers the last steps: **Get it** when the kid has enough, "waiting for a parent" while a request is pending, and **Done** after it is approved. Once the week's amount is saved, the card congratulates the kid and, only when it moves the date by at least a day, offers an extra: "Saving an extra `$2` now gets you there 3 days sooner, and it earns about `$0.45` in interest". The extra is `$1`, `$2` or `$5`, never more than half of Spendable, and its numbers are always computed, never estimated in the copy. The card never says "behind", **Dismiss** hides it for the rest of the day, it is not shown to parents on their own Home, and there is no push notification ([ADR 0041](adr/0041-savings-goals-and-forecast.md) section 5a).
- Goals are online-only (section 6) and have full View-as-kid parity.

### 5.16 Kid profiles and seasonal badge showcase

- **Money-free household profiles ([ADR 0046](adr/0046-kid-profiles-and-badge-showcase.md)):**
  - Every active kid has a celebratory **Profile** page showing their avatar, display name, member-since date, optional **equipped title** (chosen from their unlocked profile titles—per-chore badges use their optional `profile_title` override or badge name, while countdown challenges unlock a title only when `profile_title` is set), up to **3 pinned favorite badges**, non-money milestone stats (total badges earned, all-time chores completed, best/current daily streak, streak milestones hit, goals completed, Time Vaults matured, seasons with badges), and their earned badges grouped by season (newest first, e.g., **Winter 2027**, plus an **All-time** group for open-ended badges). Equipped titles also appear as a clickable pill beside the kid's balance on KidScreens and ParentHome and under the kid's name in the profile menu; locked/active challenges and badges preview the title they unlock.
  - Earned badge cards display custom medallion artwork, **title**, optional **subtext** (`description`), milestone achieved (e.g., `"21 completions"` or `"7-day streak"`), and date earned—never balances, bonus payouts, or chore history.
  - All signed-in household members (kids and parents) can view active kids' profiles and switch between kids using the profile switcher bar. Kids can customize only their own title and pinned badges (`PATCH /api/me/profile`); parents have full View-as-kid parity (`PATCH /api/admin/kids/:id/profile`).
  - Profiles are online-only (section 6).

## 6. Offline behavior

| Capability | Offline |
|---|---|
| Open the app | Works, from the cached app shell. |
| View last-seen data | Works, scoped to the signed-in user. A notice says the screen may be out of date. |
| Kid "I did it" submission | **Queued** and synced when online. See below. |
| Approvals, redemptions, adjustments, transfers, investments, goals, reward and chore edits, assistant, Insights | **Online only.** Anything that moves points, calls the assistant, or reads live Insights is never queued. |

Queued submissions carry a client-generated ID so they cannot be applied twice. The server records device time and server receive time, and the server time is authoritative. If the cap was reached in the meantime, the server declines the excess and the app shows it as "not recorded: limit reached".

Saved screens are filed under the signed-in person and are cleared on sign-out. A tap that is still waiting is not cleared: it stays with its owner and is sent after that same kid signs in again, and it is never sent as someone else ([ADR 0023](adr/0023-offline-reads-and-queue.md)).

## 7. Views

| View | Audience | Contents |
|---|---|---|
| Home | Everyone | The landing screen (ADR 0016, 0017, 0018). **Kid:** a history of the last 30 days. The chores waiting for a parent come first, then everything a parent decided, newest first: chores not approved (only the latest try of each chore and day; a kid's own Undo is not a refusal) and chores approved, each with the parent's note if there is one. The list is paged (10, 20 or 50 cards a page). A parent previewing the kid sees exactly the same list. **Parent:** a switcher of the kids, the chosen kid's balance (plus "Currently investing" when active), and that kid's chores waiting for approval, each with the kid's comment, **Approve** (pays at once) and **Reject** (a dialog with an optional note). Reward requests sit beside the chores, oldest first, with the same Approve and Reject (Approve says so when the kid no longer has enough money). The kid's history also lists reward requests (waiting, approved, or not approved with the parent's note) and adjustments. The parent's balance has Add money and Deduct money buttons beside it (ADR 0020). **Transfers** (5.9, ADR 0021): a kid's Send money button sits beside the balance on Home and opens a dialog (person, amount, comment). A waiting transfer sits beside the chores under the sender, with Approve and Reject. The kid's history lists it as "Sent to" or "Received from" the other kid, with a Cancel button for the sender while it waits. A kid with an active savings goal also sees a weekly goal card above the history (5.15, [ADR 0041](adr/0041-savings-goals-and-forecast.md)). |
| Kid history | Kid | Own submissions, redemptions, and ledger, with outcomes and notes. |
| Rewards store | Kid / Parent | Kid ("Shop"): browse their rewards (with photo or Carbon icon, repeatable or one-time status) plus the featured Time Vault (CD) card, request a reward (with an optional note), start a savings goal with **Save for this** on a reward they cannot yet afford (5.15), open a Time Vault anytime, and cancel a waiting request. Parent ("Rewards"): create, edit (including one-time purchase mode and photo upload or clipboard paste), price up to `$10,000.00`, archive, and open or close each kid's shop. |
| Investments | Kid | ContentSwitcher with **Savings** (balance, weekly 1% interest rate up to $500, Deposit/Withdraw modals with quick-select chips and custom input, Redeem interest into Savings with celebration sound, and recent activity) and **Time vaults** (active Time Vault CD cards with live countdowns, progress bars, maturity dates, Redeem destination choice to Spendable or Savings with Re-invest shortcut, and early Cancel) (5.13, [ADR 0034](adr/0034-kid-investments.md), [ADR 0035](adr/0035-kid-savings-account.md)), plus an explainer link into Chat. A third **Goal** pane (`views/goals/GoalPane.tsx`) shows a progress ring, status chip, headline sentence, what-if panel (allocation bar, sliders, vault term select, N-days-sooner chip), lever cards (more chores, skip a reward, move leftover, move the date), and ECharts forecast chart with ghost baseline; `views/goals/GoalSetDialog.tsx` handles set, edit and cancel for both goal kinds (5.15, [ADR 0041](adr/0041-savings-goals-and-forecast.md)). |
| Chore builder | Parent | A searchable chore list, sorted A to Z by name. Add and Edit open one side panel form (name, icon, optional category, repeat, times per period, value, optional weekly habit goal 3–7 days/week + bonus, kids). Archive replaces delete. See 5.2a and 5.14. |
| Challenges & badges | Parent | Opened from the side menu (5.14, [ADR 0036](adr/0036-habits-achievements-and-challenges.md)). Create, edit, and archive dated **Countdown Challenges** (including a one-click Christmas preset) and **Per-Chore Achievement Badges** (single badges or multi-tier ladders with presets). |
| My chores | Kid | Open chores with value, category tag, due date and tries left, each with an "I did it" button (today and the previous 7 days, with Undo while awaiting approval) and its approval state (5.5). A search box under the date row filters the list by name. The list is sorted A to Z. |
| History & ledger | Parent | Opened from **History & ledger** in the side menu (right below Home) or via **View history** on Home (pre-filtered to the selected kid). Two tabs—**Activity** (unified household timeline of chores, rewards, adjustments, transfers, bonuses, Savings, and Time Vaults, including pending and rejected items, with kid chips, timeframe `Today` / `Yesterday` / `Last 7 days` / `Last 30 days` / `Last 90 days` / `All time`, type including **Investments**, status, text search, and pagination) and **Ledger** (settled `point_ledger` audit log with Money in / Money out / Net / Current balance tiles and exact running balance per entry when filtered to a single kid). |
| Profile | Everyone | Opened from **My profile** (or **`<Sibling>'s profile`** for kids, **Kid profiles** for parents) in the profile menu, by tapping the kid's own avatar beside their balance, or via **View my profile** on Achievements (5.16, [ADR 0046](adr/0046-kid-profiles-and-badge-showcase.md)). Displays a kid switcher bar (in multi-kid households), avatar, name, equipped badge title, member-since date, up to 3 pinned favorite badges, money-free milestone stats, and earned badges grouped by season (title, subtext, earned date—no bonus money or chore details). Editable (**Customize profile**) on your own profile and in View as kid; read-only for siblings. |
| My settings | Everyone | Opened from **My settings** in the profile menu (ADR 0025). Uses a Carbon `ContentSwitcher` with panes for **Profile image**, **Notifications** (Android APK only, ADR 0028), and **My devices**. **Profile image:** the person's round picture with an **Add picture** or **Change picture** button and **Remove picture** (ADR 0026). Choosing a file opens a **Crop picture** dialog: a round window on the photo, a zoom slider, Cancel and **Save picture**. The saved picture is always a square, shown round. **Notifications** (Android APK only, ADR 0028): on/off switch for push notifications on this phone, plus a note when Android has blocked permission. **My devices:** the person's signed-in devices, each with a sign-out. |
| Manage people | Parent | Opened from the side menu. A card per person (picture, name, email, a role tag, and a "Sign-in off" tag when sign-in is off) with an **Add a person** button (opens a dialog) and, on each card, an **Edit** button (name and email; the role cannot change), a **Devices** button (opens a dialog listing their devices with a sign-out each) and a picture button, so a parent can set or remove a kid's profile image. Cards, not a table, so nothing scrolls sideways on a phone. The screen has no sign-in switch; the API still accepts it. Adding people is rare, so it stays out of the daily views. |
| Insights | Everyone | Opened from the **Insights** header icon button beside the Chat button (Analytics icon for parents, Trophy icon for kids and View as kid; 5.12, [ADR 0030](adr/0030-chat-insights.md), [ADR 0031](adr/0031-general-insights-and-categories.md), [ADR 0034](adr/0034-kid-investments.md), [ADR 0035](adr/0035-kid-savings-account.md), [ADR 0036](adr/0036-habits-achievements-and-challenges.md)). **Parent:** four tabs—**Chores & money**, **Investments**, **Habits & badges**, and **Chat**. **Kid (and View as kid):** **My progress** with **Overview**, **Investments**, and **Achievements** tabs. |
| App settings | Parent | Opened from the side menu. The switches for the whole family (5.9), such as **Send money without approval**, and the "API online" tag. This was the Household tab of the old Settings screen. |
| View as kid | Parent | Preview of one kid's screens, the same as the kid's own, with every kid action allowed: "Mark as done" and Undo on chores, Buy and Cancel on rewards, Deposit/Withdraw/Redeem interest in Savings, open/Redeem/Cancel Time Vault investments, Send money and Cancel on transfers (ADRs 0013, 0014, 0019, 0021, 0022, 0034 and 0035; adjustments are made by a parent on Home, not as the kid), in the kid's own frame: a banner reading "Viewing as <name>" with an Exit button at the far end, and the kid's balance (a Carbon BigNumber, left-aligned) above a Home / Chores / Rewards / Investments switcher. A preview opens on Home. The kid sees the same balance and switcher. The screens have no page heading of their own: the switcher names them. |
| Assistant | Everyone | Full-screen read-only Gemini chat overlay built with Carbon AI Chat (5.11, [ADR 0029](adr/0029-read-only-gemini-assistant.md)), opened from the Chat icon button next to the profile menu in the header (or the Investments explainer link) and closed via the chat header's close button or `Escape`. |

Everyone lands on **Home** (ADR 0016). The header holds the clickable **Family Chores** app name (which returns kids and parents to Home from any screen, including My settings and Insights) and, at the right, the **Insights** icon button (5.12) and the **Chat** icon button for the read-only assistant (5.11) beside a round profile button (the person's picture, or their initials) that opens the **profile menu** (ADR 0025). The menu shows, top to bottom: the person (picture, name, "Parent" or "Kid"), the light / system / dark theme switcher (ADR 0015), **My profile** (kids) or **Kid profiles** (parents) (5.16, ADR 0046), **My settings**, **Sign out**, and after a divider: **`<Sibling>'s profile`** for kids (when other active kids exist) or **View as <kid>** for parents. The side menu is for **parents only** and holds Home, History & ledger, Manage chores, Manage rewards, Manage people and App settings. A kid has no side menu: their screens are switches in a content switcher at the top of the page (Home, Chores, Rewards, and Investments), plus the header buttons for Insights (**My progress**) and Assistant. The person's picture also sits to the left of the big balance number on Home, for parents (the chosen kid's picture) and for kids (their own, also in a parent's preview). Phones running the Android APK receive push notifications (5.10, ADR 0028) and open Home when a notification is tapped.

**Profile images** (ADR 0026): a person uploads a photo and crops it to a square on their own device; the picture is shrunk to 256 by 256 pixels, stored on the server and shown round. A parent can set or remove a kid's picture in Manage people. A kid can set only their own. A person with no picture, or whose picture cannot load, shows their initials. Pictures are kept on the device for offline use and cleared on sign-out.

## 8. Out of scope for v1

Tracked in [GitHub Issues](https://github.com/jeffchew/family-chores/issues) (migrated from [roadmap.md](roadmap.md)): photo proof, allowance auto-pay, multiple households. Profile images are not photo proof: they are a person's own picture only (ADR 0026), and chores still have no photo attached.

## 9. Acceptance criteria (summary)

- AC1. A kid cannot read or modify any data belonging to the other kid, verified by an automated authorization matrix over every route.
- AC2. For every kid, balance equals the sum of that kid's ledger entries, always.
- AC3. Two simultaneous approvals or redemptions cannot double-pay or double-spend.
- AC4. A submission over the per-period cap is declined.
- AC5. An adjustment without a reason is rejected.
- AC6. Monthly cost remains $0, with no code path that requires a paid plan.
- AC7. The app shell loads offline, and a queued kid submission syncs exactly once.
- AC8. Key screens pass automated accessibility checks and are keyboard-operable.
- AC9. Creating, editing, completing or cancelling a goal never writes `point_ledger` or `savings_ledger`, and a kid cannot read or change the other kid's goal. The forecast is deterministic: the same inputs give the same projection, in the Worker and in the browser.
