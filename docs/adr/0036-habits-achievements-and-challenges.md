# ADR 0036: Weekly Habit Streaks, Per-Chore Achievements, and Countdown Challenges

Status: **Accepted.**

## Context

Kids already see an overall consecutive-day chore streak inside **My progress** ([ADR 0031](0031-general-insights-and-categories.md)), but a generic "any chore" streak does not specifically motivate high-value daily/weekly skill habits like **Reading**, **Typing**, or **Practice Piano**, nor does it give kids playful chore-specific milestones (such as **"Reading Champion"** or **"Dish Defender"**) or seasonal countdown excitement (such as a **Christmas Practice Challenge**).

We want a focused, parent-configured engagement system built directly on existing chore templates and approved submissions, preserving sibling isolation ([ADR 0003](0003-auth-and-authorization.md)), integer-cent append-only ledger invariants ([ADR 0005](0005-money-and-ledger.md)), full View-as-kid parity ([ADR 0022](0022-view-as-kid-is-full-fidelity.md)), and the $0/month cron-free architecture ([ADR 0002](0002-hosting-and-budget.md)).

## Decision

### 1. Weekly Habit Goals on chore templates

- Any chore template can optionally enable a **Weekly habit goal** in **Manage chores**:
  - `weekly_target_days`: integer `3` through `7` distinct days per Monday–Sunday calendar week (`America/New_York`), or `NULL` when off.
  - `weekly_bonus_cents`: integer `0` to `100_000` (`$0.00` to `$1,000.00`) awarded for each completed week meeting the target.
  - `habit_started_on`: local NY date (`YYYY-MM-DD`) automatically stamped when weekly tracking is enabled, so only weeks whose Monday is on or after `mondayOf(habit_started_on)` qualify (preventing retroactive back-pay on old history).
- **Effective completion day:** each approved submission is credited to its occurrence's `period_key` when `YYYY-MM-DD` (daily and weekday chores), falling back to the submission's `America/New_York` calendar date (`submitted_at`). Late parent approvals therefore credit the day the kid actually did the chore.
- **End-of-week instant claim (zero cron):** once a Mon–Sun week has ended (`week_start < currentWeekStart`), if the kid reached `weekly_target_days` distinct approved days and `weekly_bonus_cents > 0` and has not yet claimed that `(kid_id, template_id, week_start)`, the payout appears as **Ready to claim**.
- **Multi-week streak:** consecutive qualifying weeks count as a habit's weekly streak (counting backward from the current week if already met, otherwise from the previous completed week).

### 2. Per-chore achievement badges

- Parents create custom **per-chore achievements** (individually or in multi-tier ladders, with optional quick presets) linked to any `chore_templates.id`:
  - `title` (e.g. `"Reading Champion"`, `"Dish Defender"`, `"Keyboard Ninja"`), optional `description`, optional `icon` (defaults to the chore's Carbon icon).
  - `metric`:
    - `'day_streak'`: best consecutive-day run of approved completions for that chore reaches `threshold`.
    - `'total_completions'`: total distinct calendar days with an approved completion of that chore reaches `threshold` (at most 1 credit per chore per day).
    - `'weekly_streak'`: best consecutive Mon–Sun weeks meeting the chore's `weekly_target_days` reaches `threshold`.
  - `threshold`: positive integer (`1` to `3650`).
  - `bonus_cents`: integer `0` to `100_000` credited on claim (`0` allows trophy-only badges).
  - `season_label`: optional label such as `"2027 Winter"` or `"2027 Spring"` shown on earned and active seasonal trophies.
  - `starts_on`: defaults to the creation NY date (`YYYY-MM-DD`), may be set to a future date to queue upcoming seasons in advance, or may be backdated when a parent intentionally aligns a mid-season badge ladder with the rest of the season. Badges with `today < starts_on` stay hidden from kids until their start date arrives.
  - `ends_on`: optional inclusive NY end date (`>= starts_on`) for seasonal badges. Completions after `ends_on` do not count; unearned badges hide once `ends_on` passes, while qualified/claimed trophies stay visible so kids never lose earned seasonal rewards.
- Archiving a badge stops new progress/claims while keeping already-claimed trophies visible in the kid's Trophy Case.

### 3. Reusable Countdown Challenges

- Parents create dated **Countdown Challenges** (such as a Christmas Practice Challenge from `2026-12-15` to `2026-12-25`, reusable for any holiday, break, or household sprint):
  - `title`, optional `description`, `starts_on`, `ends_on` (inclusive local NY dates, `ends_on >= starts_on`), `target_count` (`1` to `500`), `bonus_cents` (`0` to `100_000`), optional `icon`.
  - Optional linked chore templates (`countdown_challenge_chores`): when one or more chores are selected, only approved completions of those chores inside `[starts_on, ends_on]` count; when none are selected, any approved chore counts. Each `(chore, day)` pair counts at most once so repeating the same chore twice in one day counts as 1, while doing multiple distinct qualifying chores on the same day counts once per chore.
- While active, Kid Home displays a countdown card showing days remaining until `ends_on`, progress toward `target_count`, qualifying chores, and the bonus payout.
- Once a kid reaches `target_count` within `[starts_on, ends_on]`, the challenge becomes **Ready to claim** (and remains claimable even after `ends_on`), awarding the cash bonus and a permanent challenge trophy.

### 4. Instant claim, celebration sounds, and ledger accounting

- Claiming a completed weekly habit bonus, unlocked chore badge, or completed countdown challenge requires no extra parent approval (the parent already configured the reward and approved the underlying chores), works even when `shop_open = 0`, and plays a celebration sound picked randomly from the built-in `treasure`, `fanfare`, and `celebrate` chimes via `playAchievementSound()` in `src/web/sounds.ts`.
- Claims are persisted atomically in a single `db.batch()` with `UNIQUE` idempotency keys, writing `type = 'adjustment'` rows into `point_ledger` with descriptive `reason` and `note` and ref types `'habit_week_bonus'`, `'chore_badge'`, and `'countdown_challenge'`, and recomputing `users.balance_cents` in the same batch (preserving Invariant **I1** and **I6** of [ADR 0005](0005-money-and-ledger.md)).
- Claiming works in full fidelity in parent **View as kid** preview ([ADR 0022](0022-view-as-kid-is-full-fidelity.md)), always recording the signed-in user as `actor_id`.

### 5. Navigation & visibility

- **Kids (and View as kid):**
  - **Kid Home:** shows active Countdown Challenge cards, **This week's habits** progress strip, and a **Ready to claim** card whenever weekly bonuses, badges, or challenges are claimable.
  - **My chores:** shows weekly habit progress pills right on tracked chore cards.
  - **Header Trophy button -> My progress -> Achievements** (and the **My achievements** shortcut on Kid Home): full Trophy Case with Ready to claim, Earned trophies, and In-progress chore badge ladders.
- **Parents:**
  - **Manage chores:** weekly habit target (`3`–`7` days/week) and weekly bonus fields in the chore side panel.
  - **SideNav -> Challenges & badges:** create, edit, and archive Countdown Challenges (with a one-click Christmas Countdown preset) and Per-Chore Badge Ladders (with one-click silly preset ladders).
  - **Parent Insights -> Habits & badges tab:** household overview of every kid's weekly habit progress, countdown challenges, earned & in-progress badges, and bonuses paid.
- **Assistant ([ADR 0029](0029-read-only-gemini-assistant.md)):** read-only `query_achievements` tool and prompt context so kids and parents can ask about habits, countdowns, and badges.

### 6. Additive schema (`migrations/0025_habits_achievements_challenges.sql`)

- `chore_templates`: additive columns `weekly_target_days`, `weekly_bonus_cents`, `habit_started_on`.
- New tables: `weekly_habit_claims`, `chore_badges`, `chore_badge_claims`, `countdown_challenges`, `countdown_challenge_chores`, `countdown_challenge_claims`.

## Consequences

- Keeps `GET /api/me/home` and `GET /api/me/balance` D1 query counts untouched by serving achievements/habits/challenges from dedicated indexed endpoints (`/api/me/achievements` and `/api/admin/kids/:id/achievements`).
- Preserves strict sibling isolation ([ADR 0003](0003-auth-and-authorization.md)), append-only ledger accounting ([ADR 0005](0005-money-and-ledger.md)), and $0 cron-free operation ([ADR 0002](0002-hosting-and-budget.md)).
- Requires updating `docs/spec.md`, `README.md`, and reminding the owner to run `npm run backup` before/after deploying migration `0025_habits_achievements_challenges.sql`.
