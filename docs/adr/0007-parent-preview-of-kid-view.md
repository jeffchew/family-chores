# ADR 0007: Parent preview of a kid's view

Status: accepted, 2026-11-27. Amended by [ADR 0013](0013-parent-sends-chore-for-kid.md) and, as a
standing rule, by [ADR 0022](0022-view-as-kid-is-full-fidelity.md): the preview shows exactly what the kid sees and allows every action the
kid can take, so "read-only" below no longer holds. "View as <kid>" is now started from the profile
menu, not the side navigation ([ADR 0025](0025-profile-menu-and-navigation.md)).

## Context

Parents want to see what Leo and Maya see. The family's current chores app does this with a
"switch account" sheet. Here, [ADR 0003](0003-auth-and-authorization.md) says the actor comes
only from the session, so a kid route never takes a kid id.

## Decision

"View as kid" is a **read-only preview**, not impersonation.

- The parent stays signed in as themselves. No token, cookie or session is swapped.
- The preview reads parent-only routes under `/api/admin/` (today `GET /api/admin/kids/:id/chores`).
  They return the same shapes as the kid's own `/api/me/*` routes. The kid id is a URL parameter
  only because the caller is a parent, and `requireRole('parent')` guards the route.
- An id that is not an active kid (a parent, unknown or deactivated) gives 404.
- The preview has no write routes. (Amended by [ADR 0013](0013-parent-sends-chore-for-kid.md): a parent may send a chore for the kid, as a pending submission, through one parent-only route.)
- As each kid view lands (balance, history, rewards), its preview is another read-only
  `/api/admin/kids/:id/...` route.

## Why not impersonate

Swapping the session would make every kid action (submit, redeem) a parent action recorded as
the kid. That breaks the audit trail, the "actor comes only from the session" rule, and the
ledger's record of who did what.

## Consequences

- One extra read route per kid view, covered by the authorization matrix prefix rule for
  `/api/admin/`.
- A parent who wants to act for a kid uses the normal admin tools (approve, adjust), which record
  the parent as the actor.
