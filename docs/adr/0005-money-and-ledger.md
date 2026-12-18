# ADR 0005: Integer cents and an append-only ledger

Status: **Accepted.**

## Context

Points equal US cents. Parents can adjust balances. Kids request rewards that reserve funds until a parent decides. Both parents and kids need a trustworthy history. Cloudflare D1 is SQLite, so there are no long-lived transactions, but `db.batch()` runs its statements atomically.

## Decision

- **Integer cents everywhere.** No floats. One shared helper formats `250 pts · $2.50`.
- **The ledger is the source of truth.** `point_ledger` is append-only. Rows are never updated or deleted, and corrections are new rows. An adjustment requires a non-empty `reason`.
- **Cached projections.** `users.balance_cents` and `users.reserved_cents` exist for fast reads and are updated in the same batch as the ledger insert.
- **Atomic writes.** Each money-affecting action is one `db.batch()`: the status change, the ledger insert, and the projection update.
- **Idempotency.** A unique key on `(type, ref_type, ref_id)` prevents a second payout for the same submission or redemption. Offline kid submissions carry a client-generated ID that is unique.
- **Reservation model.** A redemption request needs `balance - reserved >= cost` and increases `reserved`. Approval writes a debit and releases the reservation. Refusal or cancel only releases the reservation. Kid-to-kid transfers ([ADR 0021](0021-kid-to-kid-transfers.md)) reserve the same way. Parent adjustments were once allowed to make the balance negative; [ADR 0020](0020-ad-hoc-adjustments.md) limits a deduct to available money, so no balance goes negative.
- **Price snapshot.** A redemption stores the cost at request time.
- **Cap enforcement.** A submission insert checks the count of `pending` and `approved` rows against `max_per_period` inside the same batch.

## Invariants (tested)

1. `balance_cents = SUM(ledger.delta_cents)` per kid, always.
2. `reserved_cents` equals the sum of pending redemption snapshots per kid.
3. No double payout and no double spend under concurrent requests.
4. Pending and approved submissions per occurrence never exceed the cap.

A property test applies random operation sequences and checks 1 and 2 after each step.

## Consequences

- Any code path that writes money outside the repository layer fails the lint rule.
- Reconciliation is cheap: recompute from the ledger and compare.
- History views read the ledger and submissions directly, so audit data cannot drift from the balance.
