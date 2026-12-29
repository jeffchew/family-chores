# ADR 0046: Kid profiles and seasonal badge showcase

Status: accepted, 2026-12-29. Builds on [ADR 0003](0003-auth-and-authorization.md) (sibling isolation
and minimum shared-data disclosure), [ADR 0004](0004-deploy-pipeline.md) (additive migrations),
[ADR 0022](0022-view-as-kid-is-full-fidelity.md) (View as kid parity),
[ADR 0025](0025-profile-menu-and-navigation.md) (profile menu and no side nav for kids),
[ADR 0026](0026-profile-images.md) (profile images),
[ADR 0034](0034-kid-investments.md) (Time Vaults),
[ADR 0036](0036-habits-achievements-and-challenges.md) (habits, badges, and countdown challenges),
and [ADR 0041](0041-savings-goals-and-forecast.md) (savings goals).

## Context

[ADR 0036](0036-habits-achievements-and-challenges.md) introduced **My progress -> Achievements**
(the Trophy Case), which tracks in-progress habit streaks, countdown challenges, claimable cash
bonuses, and per-chore badge ladders. While useful for tracking progress and claiming payouts, it
mixes money, chore details, and uncompleted progress bars into one screen, and is strictly private
to each kid.

Kids want a celebratory **Profile** page where they can show off their earned badges—grouped by
season (such as **Winter 2027**)—and view their siblings' badge showcases without exposing any
balances, bonus dollar amounts, or chore history.

## Decision

### 1. Public showcase boundary (strictly money-free and chore-free)

Consistent with [ADR 0003](0003-auth-and-authorization.md) ("any shared-data feature must expose
only the minimum and never another kid's balance or history"), every household profile response is
strictly limited to celebratory, non-financial data:

- **Identity & personalization:** display name, profile picture (`avatarVersion`), member-since
  timestamp (`users.created_at`), optional **equipped title** (chosen from the kid's own unlocked
  profile titles), and up to **3 pinned favorite badges** (chosen from the kid's own earned
  badges/challenges).
- **Optional profile titles (`migrations/0040_profile_titles.sql`):**
  - `countdown_challenges.profile_title` (optional, up to 60 characters): when set (for example,
    `"Holiday Practice Champ"` on `"Christmas Practice Challenge"`), earning the challenge unlocks
    that title in **Equipped title**; when left blank, the challenge awards its badge and can be
    pinned without adding an event name to the title list.
  - `chore_badges.profile_title` (optional, up to 60 characters): when set, overrides the badge's
    name as its equipable profile title; when left blank, the badge's own `title` is used.
- **Non-money milestone stats:**
  - Total badges earned (claimed chore badges + claimed countdown challenges).
  - All-time approved chores completed (count only; no chore names or payouts).
  - Best daily chore streak and current daily chore streak.
  - Total weekly/monthly habit streak milestones claimed (count only; no bonus dollars).
  - Completed savings goals count and matured (redeemed) Time Vaults count.
  - Number of distinct seasons with earned badges.
- **Seasonal earned badge showcase:**
  - Only **claimed (earned)** per-chore badges and countdown challenges appear.
  - Each badge card displays its medallion artwork, **title**, optional **subtext** (`description`,
    for example `"Complete your practice chores before Christmas to earn the holiday bonus!"`),
    the **milestone achieved** (such as `"10 completions"` or `"7-day streak"`), and the date
    earned (`claimed_at`). Bonus money, chore titles, and progress bars are omitted.
  - Badges are grouped into season sections sorted newest first, with an **All-time** section at
    the end for open-ended badges that have no season label or end date.

### 2. Season normalization and countdown challenge seasons

- **Migration 0039** adds an optional `season_label TEXT NOT NULL DEFAULT ''` column to
  `countdown_challenges` (matching `chore_badges.season_label`), plus a `kid_profiles` table for
  per-kid profile personalization (`featured_badge_key`, `pinned_badges_json`, `updated_at`), and
  covering partial indexes `chore_submissions_kid_approved_submitted` and
  `savings_goals_kid_completed` so profile reads stay within the $0/month D1 budget.
- Standard season labels in either `"YYYY Season"` (`"2027 Winter"`) or `"Season YYYY"`
  (`"Winter 2027"`) format normalize to one canonical key and display heading (`"Winter 2027"`) so
  seasonal chore badges and countdown challenges group together cleanly.
- When a countdown challenge (or dated badge) has an empty `season_label`, its season is derived
  automatically from `ends_on` using the household's seasonal calendar (`Dec 21 – Mar 19` ->
  `Winter <year>`, `Mar 20 – Jun 20` -> `Spring <year>`, `Jun 21 – Sep 22` -> `Summer <year>`,
  `Sep 23 – Dec 20` -> `Fall <year>`), placing late-December holiday challenges like a Dec 25, 2026
  Christmas Practice Challenge under **Winter 2027**.

### 3. API routes and authorization

- `GET /api/profiles` (`requireSession`): returns the lightweight list of active kids in the
  household (`id`, `displayName`, `avatarVersion`, `featuredTitle`, `totalEarnedBadges`) for the
  Profile Menu and profile switcher.
- `GET /api/profiles/:id` (`requireSession`): returns one active kid's full money-free showcase
  profile in a single D1 `db.batch()`. Returns `404` if `:id` is not an active kid (never exposes
  parent accounts or deactivated users).
- `GET /api/profiles/:id/avatar` (`requireSession`): serves an active kid's profile picture so
  siblings can see each other's avatar on the profile switcher and profile header, using the same
  versioned cache discipline as [ADR 0026](0026-profile-images.md) (`private, max-age=...,
  immutable` only when `?v=<version>` is present; `private, no-store` otherwise). Added to
  Workbox's `avatars` runtime cache and cleared on sign-out.
- `PATCH /api/me/profile` (`requireSession`, kid role): lets a kid save their own
  `featuredBadgeKey` and `pinnedBadgeKeys` (at most 3 unique keys). The server verifies every
  referenced badge/challenge is actually claimed by that kid (`400 invalid_input` otherwise).
- `PATCH /api/admin/kids/:id/profile` (`requireSession`, parent role): full View-as-kid parity
  ([ADR 0022](0022-view-as-kid-is-full-fidelity.md)), validating against the target active kid's
  claimed badges.

### 4. Navigation and UX

- **No extra kid tabs or header icons** ([ADR 0025](0025-profile-menu-and-navigation.md)):
  - **Profile Menu (top-right avatar):** kids see **My profile** above **My settings**, plus a
    divided section at the bottom with **`<Sibling>'s profile`** links for other active kids.
    Parents see **Kid profiles** (opening the household kid showcase) alongside their existing
    `View as <kid>` links.
  - **In-page kid switcher:** when a household has 2+ active kids, the Profile page shows a compact
    avatar switcher bar at the top so kids and parents can flip between kid profiles in one tap.
    Single-kid households hide the switcher and sibling menu items automatically.
  - **Natural shortcuts & title highlights:** tapping the kid's avatar or clickable equipped-title
    pill beside their balance on `KidScreens` (and on `ParentHome`) opens their profile,
    `ProfileMenu` shows a kid's equipped title under their name, claiming a badge or challenge
    with a title notes the unlocked title in the celebration banner, locked/active challenge and
    badge cards preview `Unlocks title: <title>`, and the Achievements tab includes a **View badge
    showcase profile** shortcut button.
  - **Personalization:** viewing your own profile (or previewing as that kid via **View as kid**)
    enables a **Customize profile** modal to pick an equipped title and up to 3 pinned badges;
    viewing a sibling's profile is read-only.
  - **Lazy-loaded view:** `KidProfile.tsx` is code-split via `React.lazy` with
    `LazyViewErrorBoundary` so the offline boot bundle stays flat.

## Consequences

- Sibling isolation ([ADR 0003](0003-auth-and-authorization.md)) remains intact and enforced by the
  authorization matrix (`tests/authorization-matrix.test.ts`): `/api/profiles/*` requires a valid
  session and can only ever read active kids' non-financial showcase fields, while writes remain
  strictly scoped to `/api/me/profile` and `/api/admin/kids/:id/profile`.
- Cost stays at `$0/month` on Cloudflare's free tier; `GET /api/profiles/:id` runs in one batched
  D1 round trip backed by covering indexes (`tests/budget.test.ts`).
- Migration `0039_kid_profiles.sql` is additive and applies automatically on deploy; run
  `npm run backup` before promoting to production.
