# ADR 0012: Kids can look back 30 days, view only

> Amended by [ADR 0014](0014-late-completion-undo-notes.md): a missed chore can now be sent late, up to 7 days back.
> The "view only" rule below holds only for days older than a week. The look-back and lazy generation still do.

Status: accepted, 2026-11-27.

## Context

The owner wants a kid to see what they had to do on earlier days, with a Today button and a date
picker under the heading. Kids cannot submit chores yet (Phase 4), and a missed chore expires at the
end of its period ([spec 5.3](../spec.md)), so a past day can only be looked at, never completed.

## Decision

- **Window:** today and the previous 30 days (`LOOKBACK_DAYS` in `src/worker/recurrence.ts`). Future
  days are never shown. The picker enforces this with `minDate` and `maxDate`, and the API enforces
  it again.
- **API:** `GET /api/me/chores` and `GET /api/admin/kids/:id/chores` accept `?date=YYYY-MM-DD`.
  A malformed, future or too-old date gives 400 `invalid_input`. Without `date` the response is
  today's open chores, as before. A parent calling `/api/me/chores` still gets an empty list, after
  the date is validated.
- **Generation stays lazy.** Reading a past day inserts the occurrences that day should have had,
  using the same idempotent `INSERT OR IGNORE` as today. A recurring row whose due date is before
  today is inserted directly as `expired`, so the existing expiry update and its tests do not
  change. There is still no cron job.
- **Past days list every status** (Open, Done, Missed) for recurring chores whose period is that day,
  its ISO week or its month. Weekly and monthly chores therefore show on every day inside their
  period. Ad-hoc chores are not generated for past days.
- **View only:** the web app shows a status tag instead of the price on past days and a "Past days are
  view only" line. Nothing on a past day can be submitted. Phase 4 keeps that rule.
- **UI:** the Carbon preview `DatePicker` (Temporal based, no flatpickr) beside a Today button. Its
  utility package imports `temporal-polyfill/global` itself, so the app adds no polyfill. The picker
  returns local-midnight `Date` objects, which the app reads with local components. "View as kid"
  uses the same navigator.

## Consequences

- Opening an old day can write rows for chores that were assigned after that day. This is harmless
  because they are created as missed and cost a few D1 writes at most once per day and chore.
- The preview `DatePicker` is pre-release. If a later Carbon version changes it, only
  `MyChores.tsx` and `format.ts` need to follow.
- Nothing here changes the schema, so there is no migration.
