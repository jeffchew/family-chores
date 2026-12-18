# ADR 0020: Ad-hoc adjustments, a parent adds or deducts money

Status: accepted, 2026-11-29. Builds on [ADR 0005](0005-money-and-ledger.md) (the ledger) and
[ADR 0019](0019-buying-rewards.md) (reservations). Product rule: spec 5.6.

## Context

A parent needs to add or take money from a kid at any time, outside any chore or purchase: a bonus, a
fine, a fix. Spec 5.6 already says the reason is mandatory. Four questions came up while designing the
screen, and the owner answered each (below).

## Decision

- **Two icon-only buttons on parent Home (owner decision 1).** Carbon `IconButton`s, Add money and
  Deduct money, sit to the right of the big balance. The row wraps on narrow screens.
- **A dialog asks for the details (owner decision 2).** Each button opens a dialog with an amount, a
  mandatory reason (1 to 100 characters) and an optional note (up to 500). The amount is a positive
  number from 1 cent to $1,000.00. The button says which direction, so the request carries
  `direction` (`add` or `deduct`) and a positive `amountCents`.
- **An adjustment is a transaction in the kid's history (owner decision 3).** Kid Home lists it with
  the chores and purchases, as a signed amount and a gray Adjustment tag, so a parent previewing the
  kid sees it too. The list covers the last 30 days, at most 200 rows, like the other history.
- **Deduct is limited to available money (owner decision 4).** A deduct larger than
  `balance_cents - reserved_cents` answers 409 `insufficient` and writes nothing. This narrows
  [ADR 0005](0005-money-and-ledger.md), which let parent adjustments push a balance below zero.
  Adjustments no longer create negatives. A mistaken bonus is fixed by a deduct only while the money
  is still there.
- **A table of its own.** `adjustments` (migration 0012) holds one row per action: `kid_id`,
  `delta_cents` (never zero), `reason`, `note`, `client_id` (unique), `actor_id`, `created_at`. The
  ledger needs an integer `ref_id` for its unique `(type, ref_type, ref_id)` key, and the device's
  `client_id` needs a home. Rows are never changed or deleted. A mistake is a new adjustment.
- **One batch.** `adjustKidMoney` runs one `db.batch()`: a guarded insert into `adjustments` (kid exists,
  is an active kid, and a deduct fits the available money), the `point_ledger` insert (`type =
  'adjustment'`, `ref_type = 'adjustment'`, `ref_id` = the new id), and the recompute of
  `users.balance_cents`. If the guard fails, nothing is written.
- **Idempotent.** A repeated `client_id` changes nothing. The first write answers 201, a replay 200 with
  `replay: true`.
- **The route.** `POST /api/admin/kids/:id/adjustments` with `{clientId, direction, amountCents, reason,
  note?}`. Answers: 400 `invalid_input`, 404 for an unknown, inactive or non-kid id, 409 `insufficient`,
  403 for a kid, 401 when signed out.
- **Not built: the link to a submission.** Spec 5.1 and the architecture notes once allowed an
  adjustment to point at a chore submission, so a bonus showed beside the work. Nobody asked for it, so
  it is left out. `ref_type = 'adjustment'` is the only kind written.

## Consequences

- Migration 0012 is additive. The owner declared Phase 5 whole on 2026-11-29, and migration 0013 then
  moved `schema_phase` from 3 to 5.
- Kid Home data grows a list: `/api/me/home`, `/api/admin/kids/:id/home` return
  `{items, purchases, adjustments}`.
- A kid whose money is all reserved cannot be deducted from until a request is decided.
- Adjustments are online only (spec 7). They are never queued.
