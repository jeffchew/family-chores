# ADR 0009: Carbon icons for chores and rewards

Status: accepted, 2026-11-27.

## Context

Icons were on the list of dropped ideas. The owner reversed that: chores, and later rewards, should
each carry a Carbon icon picked when the item is created. Icons help young kids who read slowly to
spot a chore at a glance.

## Decision

- The database stores a short **key** such as `trash-can`, in a nullable `icon TEXT` column on
  `chore_templates` (migration `0004_icons.sql`). `NULL` means no icon. Existing chores stay `NULL`.
- The web app owns the list of icons and the key-to-component map in `src/web/icons.ts`. Adding
  or removing an icon there needs no migration. An unknown key draws nothing.
- The Worker checks only the shape of a key (lower-case words joined by hyphens, at most 40
  characters). It does not know the icon list, so the two sides cannot drift into a failed save.
- `@carbon/icons-react` is pinned to an exact version, the one `@carbon/react` already depends on.
  Named imports tree-shake, so only the listed icons reach the bundle.
- `PUT /api/admin/chores/:id` replaces the whole chore, so a body without `icon` clears it. The form
  always sends the current icon.
- Rewards get their own `icon` column in the migration that creates them and reuse `icons.ts`.

## Consequences

- The picker offers a fixed set of about 35 everyday icons, not all of Carbon's several hundred.
- Icons are decoration beside the title, so they are hidden from screen readers. The picker buttons
  carry text labels.
