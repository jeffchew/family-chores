# ADR 0018: Kid Home is a paged 30-day history, and Dismiss is removed

Status: accepted, 2026-12-03. Supersedes the "Dismiss" and "14 days" parts of
[ADR 0017](0017-home-decisions-and-dismiss.md). The rest of ADR 0017 stands.

## Context

The owner used the Dismiss button from ADR 0017 and noticed two things: a parent previewing a kid
cannot dismiss (by design, the preview is read only), and a button that clears cards is the wrong
tool for a list that will grow. A history that pages is simpler and the preview then shows exactly
what the kid sees.

## Decision

- **Kid Home is a history.** It lists the chores waiting for a parent first, then every chore a
  parent decided on in the last **30 days**, newest review first. The rules for refusals (only the
  latest attempt of a chore and day counts, a kid's own Undo is not a refusal) and approvals (always
  shown) are unchanged from ADR 0017.
- **Paged in the browser.** `GET /api/me/home` and `GET /api/admin/kids/:id/home` return the whole
  30-day window (at most 200 items) and the screen pages it with the Carbon `Pagination` component
  (10, 20 or 50 per page, default 10). Waiting chores sit on page 1 because they sort first.
- **No lazy loading and no older history yet.** Thirty days is a few hundred cards at most, which
  one response carries easily. Anything older waits for the History views later in Phase 4. If the
  list ever feels slow, paging can move to the server without changing the screen.
- **Dismiss is removed.** The button, the `POST /api/me/submissions/:id/dismiss` route and its
  tests are gone, so a parent previewing a kid sees the same screen as the kid.
- **Parent Home is unchanged:** waiting chores only, with Approve and Reject.

## Consequences

- Migration 0010 already ran in production, and migrations are additive only, so the nullable
  `chore_submissions.dismissed_at` column stays. Nothing reads or writes it any more. Rows that
  were dismissed in that short window show up in the history again.
- One screen for kid and preview, with no read-only exception to explain.
