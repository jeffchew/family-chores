# ADR 0022: "View as kid" shows what the kid sees and allows what the kid can do

Status: accepted, 2026-11-29. Amends [ADR 0007](0007-parent-preview-of-kid-view.md) and
[ADR 0013](0013-parent-sends-chore-for-kid.md), which made the preview read-only and then allowed
single actions. Also amends [ADR 0021](0021-kid-to-kid-transfers.md) (a parent could not send money
from the preview) and extends [ADR 0019](0019-buying-rewards.md) (buying for an earlier day).

## Context

The preview grew one action at a time: mark a chore as done (ADR 0013, 0014), buy a reward
(ADR 0019). Each time a screen gained a button, the preview either hid it or needed its own
decision. The owner has now set a standing rule, and asked for a second change that the same
rule touches:

1. **The preview must show exactly what the kid sees and allow every action the kid can take**, so
   a parent can test the whole flow, or help a kid, from one device. Send money and the sender's
   Cancel on a transfer were the two actions still missing.
2. The Rewards tab should work like the Chores tab: a **Today** button and a date picker, so a
   kid can buy something for an earlier day ("they said they bought screen time and forgot to
   request it in the app before"), and can **undo** a mistaken request.

## Decision

### The standing rule

- Every kid screen, button and list is shown the same way in the preview. Nothing is hidden because
  the viewer is a parent.
- Every action a kid can take has a parent-only twin under `/api/admin/kids/:id/...` that takes the
  kid id in the URL (the caller is a parent, so ADR 0003 allows it). The twin does the same work
  through the same code, and stamps the parent's id on the row (`requested_by`) so history says who
  acted. The decision routes (approve, reject, adjust) are already parent-only and need no twin.
- A kid id in the URL must be an active kid. A parent id, a deactivated kid or an unknown id all
  answer 404. A kid or an anonymous caller is refused by the `/api/admin/` prefix (401 or 403).
- **A new kid action is not done until its preview twin exists.** The review checklist for a kid
  feature asks for it.

### Send money from the preview

- `GET /api/admin/kids/:id/transfer-recipients`, `POST /api/admin/kids/:id/transfers` and
  `POST /api/admin/kids/:id/transfers/:transferId/cancel` mirror the kid routes. The request still
  waits for a parent to approve it and still reserves the money (ADR 0021). The cancel requires the
  transfer to have been sent by that kid, otherwise 404.
- **Migration 0015** adds the nullable column `transfers.requested_by` (the parent who sent it for
  the kid, or null when the kid did). It is additive: no table is rebuilt.

### Buying for an earlier day, and undo

- The buy body gains an optional `date` (`YYYY-MM-DD`, New York time). It must be today or at most
  **7 days back** (`LATE_SEND_DAYS`, the same window as a late chore, ADR 0014). A future day, an
  older day or anything that is not a real date answers 400 `invalid_input`. This applies to both
  the kid's route and the preview twin.
- The date is stored in `reward_redemptions.requested_on`, so the **daily limit counts per day**:
  buying yesterday's screen time does not use up today's.
- `GET /api/me/rewards` and its preview twin accept `?date=` for today or up to **30 days back**
  (`LOOKBACK_DAYS`, like Chores). The answer lists that day's waiting purchases (`pending`) and
  approved purchases (`bought`, a count per reward). `reservedCents` is the money held for **all**
  waiting purchases and transfers, whatever their day, so the "You can spend" text stays true.
- **The money still works as before.** The price is reserved when the request is made and debited
  when a parent approves. The ledger row's `created_at` is the approval time, **not** the day the
  kid picked. The picked day is the day the purchase counts for in the shop and the daily limit,
  not a back-dated money movement.
- **Undo means cancelling a waiting request** (the existing cancel, which frees the money and the
  day's limit). A purchase a parent already approved is not undone by the kid. A parent corrects it
  with Adjust money ([ADR 0020](0020-ad-hoc-adjustments.md)), which keeps the ledger append-only.

## Consequences

- The preview is now a way to act as a kid, not only to look. It stays safe because the session is
  still the parent's, every twin records the parent's id, and approval still needs a parent.
- Migration 0015 must reach production before the new routes work. `scripts/deploy.js` applies it
  on push. `schema_phase` stays 5.
- Specs and docs that called the preview read-only or listed its allowed actions are updated to
  point here.
- A late purchase can sit pending for days and so hold money for longer. The kid sees it in the
  held amount and can cancel it.
