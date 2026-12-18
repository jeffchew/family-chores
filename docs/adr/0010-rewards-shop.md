# ADR 0010: Rewards shop and the shop switch

Status: accepted, 2026-11-27. The store-wide switch below was replaced by a per-kid switch in
[ADR 0011](0011-per-kid-shop-switch.md).

## Context

Phase 5 needs rewards. The owner asked for the shop first, with no buying yet, so parents can set it
up and kids can look at it before points can be spent. Questions to settle: which kids see which
reward, how a parent turns the shop off, and what the "limit per day" means.

## Decision

- A **reward** has a name, a description, a price in cents (`price_cents`, at least 1), a daily
  limit (`daily_limit`, at least 1, default 1), an optional icon key ([ADR 0009](0009-chore-icons.md))
  and an `archived` flag. Migration `0005_rewards.sql` creates the `rewards` table.
- Which kids can see a reward lives in `reward_kids`, one row per reward and kid. A kid sees only
  the rewards listed for them. The kid route filters in SQL, so a sibling's list can never leak.
- **Archive replaces delete and replaces a per-reward on/off switch.** An archived reward leaves
  both lists and its history stays. This matches chores.
- **One store-wide switch**, `shop_enabled` in `app_meta` ('1' open, '0' closed). It closes the
  whole shop at once, for example when a kid is grounded from rewards. Kids still see the list
  with a "The shop is closed right now" notice. Phase 5 refuses requests while it is closed.
- The **daily limit** means: how many times one kid may buy the reward in one New York calendar
  day. It is stored now and **enforced in Phase 5**, when buying exists (done: [ADR 0019](0019-buying-rewards.md)).
- Parents see a "Rewards" screen and kids a "Shop" screen. A parent previews a kid's shop with
  the same "View as kid" rule as chores ([ADR 0007](0007-parent-preview-of-kid-view.md)).
- The icon picker and the icon badge are shared by chores and rewards.

## Consequences

- No new table is needed for the switch, so `schema_phase` stays at 3 until Phase 5 finishes.
- Editing a reward replaces its kid list in one batch. A kid removed from a reward loses sight of
  it, but past purchases (Phase 5) keep a price snapshot.
- A per-kid price or a per-reward off switch would need a new ADR.
