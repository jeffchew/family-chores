# ADR 0008: One form to build a chore

Status: accepted, 2026-11-27.

## Context

The Phase 3 builder had two steps: create a template, then assign it to kids. The owner found this
overcomplicated and could not find how to edit a chore. The family's current app uses one form
(name, repeat, times per day, value, kids) and a searchable list with Edit and Delete.

## Decision

A **chore** is one template plus one assignment per kid, created and edited together.

- `POST /api/admin/chores` creates the template and its assignments in one D1 batch.
- `PUT /api/admin/chores/:id` replaces the chore: name, value, schedule, per-period limit and kids.
  It is one D1 batch, so a failure changes nothing.
- `POST /api/admin/chores/:id/archive` archives the template and all its assignments.
- There is no schema change. The data model in the architecture doc stays as it is.
- The older `/templates` and `/assignments` routes remain. The web app no longer uses them.

### Edit rules

- Name, value, schedule and limit change **for all kids at once**.
- A kid left out of the edit has only their own assignment archived. Their history stays and the
  other kids are untouched. Ticking them again restores the same row.
- A schedule change deletes that assignment's **open** occurrences that have no submission, so the
  kid sees the new schedule. Done, expired and submitted occurrences are never deleted.
- Archive replaces delete. Nothing is removed, so history is kept.
- Archived assignments are hidden from kids, including occurrences already generated.

## Consequences

- One request per save keeps well under the Workers Free limit of 50 D1 queries per invocation.
- Different schedules for different kids are not possible in one chore. Make two chores.
- The UI is a side panel on the chore list (see the spec, views section).
