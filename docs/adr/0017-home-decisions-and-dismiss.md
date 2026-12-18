# ADR 0017: Parents decide on Home, kids see and dismiss decisions

Status: accepted, 2026-12-02. Supersedes the "read only" and "Review remains its own screen" parts
of [ADR 0016](0016-home-screen.md). The rest of ADR 0016 stands. The Dismiss button and the 14 day
window are replaced by [ADR 0018](0018-home-history-pagination.md) (a paged 30-day history).

## Context

The owner used Home for a day and asked for four changes: the parent Home should let a parent
approve or reject straight from the card (which makes the Review screen a duplicate), the kid Home
should also show approved chores and let the kid clear a card, kids should be able to search their
chores like parents can, and the parent chore list should be A to Z.

## Decision

- **Parents decide on Home.** Each waiting card on the parent Home shows the kid's comment and has
  Approve and Reject (Reject opens the same dialog with an optional note). The decision routes
  (`POST /api/admin/submissions/:id/approve` and `/reject`) are unchanged. The **Review screen and
  its side menu link are removed**. `GET /api/admin/submissions` stays, since tests and any future
  all-kids view use it, but no screen calls it today.
- **Kid Home shows decided chores too.** In addition to waiting and not-approved chores, it lists
  approved chores. The rules:
  - A decided chore shows for 14 days after the review, or until the kid dismisses it, whichever
    comes first.
  - A refusal keeps the "latest attempt only" rule (a new try replaces it). An approval always
    shows, because a chore that can be done twice a day has two approvals worth seeing.
  - A kid's own Undo is still left out (ADR 0014).
  - Order: waiting first, then refusals, then approvals, newest first inside each. At most 50.
  - Approved cards carry a green "Approved" tag and the parent's note, if there is one.
- **Dismiss.** Each decided card has a Dismiss button. It calls
  `POST /api/me/submissions/:id/dismiss`, which sets `chore_submissions.dismissed_at` (new
  migration 0010, additive, nullable). Dismiss only hides the card: the status, the points and the
  ledger are untouched. It is kids only and scoped to the kid's own rows, so a sibling's id or a
  made-up id is 404 and a parent gets 404. A waiting submission answers 409 `not_decided`.
  Repeating it is fine (200, the first time is kept). A parent previewing a kid sees no Dismiss
  button, so the preview stays read only apart from "Mark as done" and Undo (ADR 0013, 0014).
- **Kid chore search.** A search box under the date row on the kid's Chores screen filters by title
  in the browser, like the parent list.
- **Parent chore list is A to Z** (ignoring case), sorted on the screen. The API still returns
  newest first, so its test does not change.

## Consequences

- One place for a parent to see what is waiting and act on it. The old Review screen's code is
  gone; its routes and tests stay because Home uses the routes.
- Migration 0010 runs on the next deploy. It is one `ALTER TABLE ... ADD COLUMN`, so existing rows
  get NULL and nothing changes for them. `schema_phase` stays at 3.
- Parent Home shows only pending chores. A parent who wants to see what was already approved will
  need the History views (later in Phase 4).
