# ADR 0021: Kid-to-kid transfers, built as transfer requests

Status: accepted, 2026-11-29. Amended by [ADR 0022](0022-view-as-kid-is-full-fidelity.md): a parent previewing a kid can send
and cancel too, and by the household switch below. Builds on [ADR 0005](0005-money-and-ledger.md) (the ledger),
[ADR 0019](0019-buying-rewards.md) (reservations) and [ADR 0020](0020-ad-hoc-adjustments.md)
(adjustments). Sibling rule: [ADR 0003](0003-auth-and-authorization.md). Product rule: spec 5.9.

## Context

The owner wants Maya and Leo to be able to send money to each other. On 2026-11-28 the owner
decided it is built as a **transfer request**: the sender asks, a parent approves, and the money is
held while the request waits, exactly like a reward purchase. On 2026-11-29 the owner chose the
screen: a **Send money** button next to the big balance on the kid's Home, opening a dialog where
the kid picks who to send to, the amount and a comment.

## Decision

- **A transfer is a request.** A kid sends `{toKidId, amountCents, comment?, clientId}`. It starts
  `pending` and **reserves** the amount on the sender, so the money cannot be spent twice. A parent
  approves or rejects it on Home, with an optional note on a rejection. The sender can **cancel**
  while it waits. Only a kid can send. (Amended by ADR 0022: a parent previewing a kid can send for them, through
  the parent-only twin routes, and it still waits for approval.)
- **Limits.** The amount is a whole number of cents from 1 to $1,000.00 (the same ceiling as an
  adjustment). The recipient must be another active kid, never the sender. The comment is optional
  plain text, up to 500 characters. A request needs `balance_cents - reserved_cents >= amount` (I3),
  checked inside the INSERT, so two quick taps cannot both pass.
- **Reserved money now has two sources (I2 extended).** `users.reserved_cents` is the sum of the
  kid's pending reward requests **plus** the kid's pending outgoing transfers. Every statement that
  recomputes it uses the one shared expression in `repositories/reserved.ts`, so the cache cannot
  drift.
- **A table of its own.** `transfers` (migration 0014) holds one row per request: `from_kid_id`,
  `to_kid_id`, `amount_cents` (at least 1), `status` (`pending`, `approved`, `rejected`,
  `cancelled`), `comment`, `review_comment`, `client_id` (unique), `requested_at`, `reviewed_by`,
  `reviewed_at`, `cancelled_at`. A check keeps the two kids different.
- **Two linked ledger rows, one batch, no ledger migration.** `point_ledger.type` is a CHECK list
  that SQLite cannot widen without recreating the table, and recreating the money table is the one
  risky change this project avoids (ADR 0004 forbids DROP and RENAME). So approval writes the
  existing type **`adjustment`** with two new `ref_type` values: `transfer_out` for the sender
  (negative) and `transfer_in` for the recipient (positive), both with `ref_id` = the transfer id,
  `reason` = `Transfer` (the ledger requires a reason on an adjustment) and `note` = the comment.
  The `UNIQUE (type, ref_type, ref_id)` key makes each side a double-write guard (I4). Both rows,
  both balance recomputes and the reservation recompute run in one `db.batch()`, so a transfer is
  never half done (I1).
- **Approval is blocked when the money is gone.** Like a purchase, approve needs the sender's
  **balance** (not available money, which the request itself reduced) to still cover the amount,
  and the recipient to still be an active kid. Otherwise it answers 409 (`insufficient` or
  `recipient_unavailable`) and the request stays pending so the parent can still reject it.
- **What each kid sees (ADR 0003).** The sender sees the request from the moment it is sent
  (waiting, approved, or not approved with the parent's note). The recipient sees it **only once it
  is approved**, as money received with the sender's display name and the comment. A rejected or
  cancelled request is never shown to the recipient. Neither kid ever sees the other's balance or
  history. The recipient list (`GET /api/me/transfer-recipients`) holds only `id` and `displayName`.
  A sibling's transfer id, or one the kid is not part of, answers 404 like a made-up id.
- **Parents** see every waiting transfer on Home under the **sender**, with both names, the amount
  and the comment, next to that kid's chores and reward requests, with Approve and Reject.
- **Routes.**
  - Kid: `GET /api/me/transfer-recipients`, `POST /api/me/transfers`,
    `POST /api/me/transfers/:id/cancel`. All 404 for a parent.
  - Parent: `POST /api/admin/transfers/:id/approve` and `/reject` with `{comment?}`.
  - Reads: `kidHomePayload` (so `/api/me/home` and `/api/admin/kids/:id/home`) gains a `transfers`
    list; `/api/admin/home` gains `pendingTransfers` on each kid.
- **Idempotent.** A repeated `clientId` changes nothing: the first write answers 201, a replay 200
  with `replay: true`.
- **Online only** (spec 6), like every action that moves money.

## Household switch: transfers without approval

A parent can turn on `auto_approve_transfers` (App settings, formerly the Household tab; `GET`/`PATCH /api/admin/settings`).
It lives in `app_meta`, so there is no migration, and it is off by default. When it is on,
`sendTransfer` approves a new request in the same call, so the money moves at once. It applies to
"View as kid" sends too, because they share `sendTransfer`.

- Funds are still checked first: a send that cannot be covered still answers 409.
- Nobody reviews an auto-approved transfer, so `transfers.reviewed_by` stays NULL, and both ledger
  rows use the sender as `actor_id` (the column is NOT NULL), as purchases do.
- If the auto-approval fails, the request stays pending for a parent. Turning the switch on does not
  touch requests that are already pending.
- A replayed `clientId` never pays twice.

## Consequences

- Migration 0014 is additive. `schema_phase` stays 5: this is a backlog feature, not a phase.
- The ledger can only tell a transfer from an ordinary adjustment by `ref_type`. A future ledger
  view must read `ref_type`, not only `type`.
- A kid whose money is all reserved (by purchases or transfers) cannot send, and a parent cannot
  deduct from them, until a request is decided.
- The kid's Home history grows a fourth list, and the parent's waiting list a third kind of card.
