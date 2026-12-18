# ADR 0011: The shop switch is per kid

Status: accepted, 2026-11-27. Partly supersedes [ADR 0010](0010-rewards-shop.md).

## Context

[ADR 0010](0010-rewards-shop.md) gave the shop one store-wide switch. The owner pointed out the
real use: one kid may lose shop access (grounded from rewards) while the other keeps theirs. A
single switch closes both shops.

## Decision

- The switch is a column on the kid: `users.shop_open` (`INTEGER NOT NULL DEFAULT 1`, checked to be
  0 or 1). Migration `0006_shop_per_kid.sql` adds it. Every kid starts open.
- The old `app_meta` key `shop_enabled` stays in the table, unused (migrations are additive only).
  If it was closed when 0006 ran, 0006 closes every existing kid, so no shop reopens by surprise.
- API:
  - `GET /api/admin/rewards` returns `{ rewards, shops: [{ kidId, name, enabled }] }`, one entry per
    active kid.
  - `PUT /api/admin/kids/:id/shop` with `{ enabled: boolean }` opens or closes one kid's shop. It
    gives 400 for a non-boolean and 404 for a parent, unknown or deactivated id.
  - `GET /api/me/rewards` and `GET /api/admin/kids/:id/rewards` return `shopEnabled` for that kid.
  - `PUT /api/admin/shop` is removed.
- Everything else in ADR 0010 stands: a closed shop still shows the list with a notice, and Phase 5
  refuses requests while that kid's shop is closed.

## Consequences

- A kid's flag cannot leak to a sibling, because each kid only reads their own row.
- A closed shop keeps its rewards, so reopening needs no setup.
- A deactivated kid keeps their flag, which is harmless: they cannot sign in.
