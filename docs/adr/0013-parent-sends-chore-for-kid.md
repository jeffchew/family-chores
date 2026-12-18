# ADR 0013: A parent can send a chore for a kid

Status: accepted, 2026-11-28. Amends [ADR 0007](0007-parent-preview-of-kid-view.md). Generalised by
[ADR 0022](0022-view-as-kid-is-full-fidelity.md) (every kid action works in the preview). Amended by
[ADR 0014](0014-late-completion-undo-notes.md): the button reads "Mark as done", works on past
days and can carry a note.

## Context

[ADR 0007](0007-parent-preview-of-kid-view.md) made "View as kid" a read-only preview. The owner
now wants to tap "I did it" for a kid from there: occasionally, when standing next to the kid,
and to test the whole flow (send, review, approve, balance) from one device.

## Decision

- The preview shows **"I did it for <name>"** on today's chores. Everything else in the preview
  stays read only (past days, balance, shop).
- It calls a parent-only route, `POST /api/admin/kids/:id/chores/:choreId/submit` with
  `{ clientId }`. It makes the **same pending submission** a kid's own tap makes, through the same
  `submitChore` statement, so the cap (I5), the retry rule (`client_id`) and the open-chore rules
  are identical.
- **It does not pay.** The chore waits in Review and a parent approves it like any other. A
  parent who wants to pay straight away approves it right after.
- **The actor stays honest** (ADR 0003, ADR 0007). The parent is not impersonating: their own
  session makes the call, the kid id is only a URL parameter, and the new column
  `chore_submissions.submitted_by` (migration 0008) stores the parent's id. It is empty when the
  kid sent the chore. The name is stored so the family can see the difference later. Review no longer shows it (ADR 0014 amendment).
- The kid id must be an active kid and the chore must be that kid's, otherwise 404, the same as a
  made-up id.

## Why not impersonate, and why not pay in one step

Swapping the session would make a parent's action look like the kid's, which breaks the audit
trail. Submit-and-approve in one tap would skip the check that Review exists for, so one mistaken
tap would pay out. Keeping it as a pending submission is the smallest change and keeps one path
to money (approval, invariant I4).

## Consequences

- One extra parent-only write route under `/api/admin/`, covered by the authorization matrix
  prefix rule and by `tests/parentSubmit.test.ts`.
- An additive migration (0008), so no data changes and nothing to roll back.
- The kid's own list shows the chore as "Awaiting approval", as if they had tapped it.
- Editing other things as a kid (the roadmap item) is still not done. Each such action would need
  its own parent-only route and a line here.
