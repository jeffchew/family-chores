# ADR 0019: Buying rewards, with a reservation and a parent decision

Status: accepted, 2026-12-04. Extended by [ADR 0022](0022-view-as-kid-is-full-fidelity.md) (buying for an earlier day, with a
`date` and a `?date=` on the shop). Builds on [ADR 0010](0010-rewards-shop.md) (the shop) and
[ADR 0011](0011-per-kid-shop-switch.md) (the per-kid switch). The money rules come from
[ADR 0005](0005-money-and-ledger.md).

## Context

The shop only listed rewards. Phase 5 lets a kid ask for one and a parent decide. Three questions
came up while building it, and the owner answered each (below).

## Decision

- **A request reserves the cost.** `reward_redemptions` (migration 0011) holds one row per request,
  with the price snapshotted in `cost_cents_snapshot`. A kid can request only while their shop is open,
  the reward is theirs and not archived, and the available money (`balance_cents` minus
  `reserved_cents`) covers the price. `users.reserved_cents` is a cache of the cost of the kid's
  waiting requests, recomputed from the rows on every status change. Nothing is written to the
  ledger at request time, so a refusal or a cancel only changes the rows.
- **Idempotent.** Each tap carries a `client_id`, unique in the table, so a double tap or a retry is
  applied once (same pattern as chore submissions).
- **Approve pays.** Approving is one `db.batch()`: guard the row `WHERE status = 'pending'` and the
  balance, insert
  the negative `point_ledger` entry (`type = 'redemption'`), and recompute `users.balance_cents` from
  the ledger. A second approve changes nothing and answers 409 `not_pending`.
- **Approve is blocked when the money is gone (owner decision 1).** If the balance no longer covers the
  price, approve answers 409 `insufficient`, writes nothing, and the request stays pending. The parent
  can still refuse it.
- **A parent can buy for a kid from "View as kid" (owner decision 2).** The request is stamped with the
  parent in `requested_by`, like [ADR 0013](0013-parent-sends-chore-for-kid.md), and a parent still
  decides it on Home. The same goes for cancelling.
- **Only waiting and approved requests count toward the daily limit (owner decision 3).** The limit is per
  kid, per reward, per New York day (`requested_on`). Refused and cancelled requests free the slot.
  Hitting the limit answers 409 `limit_reached`.
- **A kid can cancel a waiting request.** Cancel sets `status = 'cancelled'` and `cancelled_at`, and
  only works on a pending request of that kid (404 otherwise, 409 `not_pending` once decided).
- **Home shows requests.** Parent Home merges waiting requests with waiting chores, oldest first, each
  with Approve and Reject. The kid Home history merges decided and waiting purchases with chores by
  one `at` time (the review time, or the request time while waiting). Cancelled requests are not listed.
- **Other 409 answers on a request:** `shop_closed` and `insufficient`.

## Consequences

- Migration 0011 is additive. It is the first part of Phase 5 to reach production, and `schema_phase`
  stayed at 3 until Phase 5 (ad-hoc adjustments too) was whole. Migration 0013 then set it to 5.
- The web disables Buy when the price is above the available money and hides it when the daily limit is
  reached, but the Worker is the final judge, because the limit also counts approved buys.
- A refused or cancelled request leaves no ledger trace. Only approvals do.
