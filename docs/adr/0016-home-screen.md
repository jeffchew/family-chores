# ADR 0016: Home screen for parents and kids

Status: accepted, 2026-12-01. Partly superseded by [ADR 0017](0017-home-decisions-and-dismiss.md): parents
now decide on Home and the Review screen is gone, and kids also see approved chores. Kid Home
became a paged 30-day history in [ADR 0018](0018-home-history-pagination.md). The theme switcher
and the "Signed in as" line moved again, to the profile menu, in
[ADR 0025](0025-profile-menu-and-navigation.md).

## Context

The app opened on Chores for everyone. A kid had no place that said "this is waiting for a parent"
or "this was not approved", and a parent had to open Review to see anything pending. There is no
push notification (a backlog item), so the app itself has to show what needs attention.

## Decision

- **Home is the landing screen** for both roles, and the first item in a parent's side menu and the
  first switch in a kid's content switcher. "View as kid" opens on Home too.
- **Kid Home** lists chores waiting for approval, then any chore a parent did not approve in the
  last 14 days with the parent's note. Only the latest try of a chore and day counts, so a new try
  replaces the refusal. A kid's own Undo is stored as a refusal with `withdrawn_at` set and is left
  out. At most 50 items.
- **Parent Home** has a switcher of the active kids (A to Z), the chosen kid's balance, and that
  kid's chores waiting for approval. It is read only: approving and rejecting stay on Review, which
  remains its own screen.
- **Routes**, all read only and with no migration: `GET /api/me/home` (a parent gets an empty
  list), `GET /api/admin/kids/:id/home` (for "View as kid"), `GET /api/admin/home`. The existing
  role rules cover them, so the authorization matrix needs no change.
- **Theme switcher moves** from the header to the bottom of the side navigation, above "Signed in
  as <name>". This amends the placement in ADR 0015; everything else in it stands.

## Consequences

- A rejected chore is visible to the kid without any notification service.
- Home reads the same tables as Review and the kid's chores, so there is nothing new to keep in
  step. If push notifications are added later, Home stays as the in-app view.
