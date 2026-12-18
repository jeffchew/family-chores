# ADR 0014: Late completion, undo, repeat counts and a note

Status: accepted, 2026-11-29. Amends [ADR 0012](0012-past-day-chores.md) (past days are no longer
view only) and [ADR 0013](0013-parent-sends-chore-for-kid.md) (the preview can send for any day
and carries a note).

## Context

After trying Phase 4 the owner gave feedback on the "I did it" flow:

1. A kid who forgot to tick a chore should be able to go back and complete it.
2. "I did it for Maya Lee" reads oddly.
3. A chore that is "Awaiting approval" needs an undo for a mistaken tap.
4. A chore that can be done more than once a day should stay doable until its limit, and show
   how many sends are waiting.
5. Completing a chore should offer an optional comment, which Review then shows.

## Decision

**Late completion (reverses ADR 0012's "view only").** A kid can send a chore from an earlier
day up to **7 days back** (`LATE_SEND_DAYS`). Days 8 to 30 can still be looked at (ADR 0012) but are
view only. `submitChore` no longer requires the occurrence to be
`open`. It requires that the assignment is not archived and that the occurrence is not older than
the week (`due_on >= today - 7 days`; ad-hoc chores have no day and are always allowed).

- A missed chore stays **Missed** while its late send is only pending. It is not done until a
  parent approves it.
- Approving a late send turns the occurrence from `expired` into `done`, and the kid is paid
  like any other approval. The amount is the value frozen on the submission (I4).
- The cap still holds (I5): the same statement counts pending and approved slots.
- The spec's "missed chores are ignored" now means no carryover and no penalty. A kid may still
  send one late, and a parent still decides.

**Undo.** A kid can withdraw a submission that is still pending.

- Migration 0009 adds a nullable `chore_submissions.withdrawn_at`. A withdrawn send is stored as
  `status = 'rejected'` with `withdrawn_at` set. The status CHECK cannot be widened without a
  table rebuild, which ADR 0004 forbids, and a rejected row already frees its cap slot.
- The screens skip withdrawn rows when they show the latest attempt, so a kid never sees "Not
  approved" after an undo. Review lists only pending rows, so it never sees them.
- `withdrawSubmission` guards on `id`, `kid_id` and `status = 'pending'`. Another kid's or a
  parent's id answers 404, and a submission a parent already decided answers 409 `not_pending`.
  A paid submission can never be undone, which keeps the ledger append-only (I6).
- Routes: `POST /api/me/submissions/:id/withdraw` (a kid) and
  `POST /api/admin/kids/:id/submissions/:submissionId/withdraw` (a parent, from the preview).

**Repeat counts.** `KidChore` gains `pending`, `approved` and `undoSubmissionId` (the newest
pending send). For a chore with a limit above one, the tags read "Awaiting approval x2" and
"Approved x1". The send button stays while `remaining > 0` and goes at the limit. A chore with a
limit of one shows no count.

**Note.** Sending opens a Carbon `Modal` with an optional text area (500 characters, with a
counter). Both submit routes accept an optional `comment`, trimmed, 400 above 500 characters.
The existing `kid_comment` column holds it and Review already shows it.

**Labels.** A kid sees **I did it**. A parent previewing a kid sees **Mark as done**, which
avoids "I did it for <full name>". Undo is a ghost button next to the tag.

## Why not other options

- A new `withdrawn` status needs a table rebuild, which the additive-only rule forbids.
- Deleting the row would break the `seq` numbering and the audit trail.
- Letting a kid undo after approval would need a ledger reversal. That is an adjustment a
  parent makes on purpose (spec 5.6), not a kid action.

## Consequences

- One additive migration (0009), nothing to roll back.
- Two new write routes, covered by the authorization matrix prefix rules and by
  `tests/lateAndUndo.test.ts`.
- A past day is no longer read only for kids or for the parent preview.
- The offline queue is unchanged: it queues sends, not undo.

## Amendment: Review shows the day the chore is for

A late send is sent today for a day in the past, so the old "sent at" time on a Review card read as
the chore's day and misled the parent (a chore entered for Nov 26 showed Nov 27). Review now shows
the day or period the chore is for, with the weekday: "Thu, Nov 26" for a daily chore, "Week ending
Sun, Nov 29" for a weekly one, "November 2026" for a monthly one and "One-time chore" for an ad-hoc
one. The send time and the "sent by" parent are still stored and returned by
`GET /api/admin/submissions` (`submittedAt`, `submittedByName`), but Review no longer shows them.
The new fields are `periodKey` and `dueOn`, read from the occurrence, so there is no migration.

## Amendment: History shows both dates and can group by chore day

History & ledger has the same problem Review had. A late send is sent and approved today for a day
in the past, so it appears under today, which read as the chore's day.

- **Both tabs stay a log of when things happened.** The Ledger has to: its running balance and
  "Money in / out" totals follow `point_ledger.created_at`, and filtering by chore day would break
  them. Activity keeps the same basis by default so every kind of entry shares one timeline.
- **Chore cards label both dates.** The subtitle reads "For Sun, Dec 13 · Approved Dec 14, 4:05 PM"
  (Activity uses Approved, Reviewed or Sent, Ledger uses Paid). A dated chore whose day is before
  the day it was recorded also gets a "For an earlier day" tag. One-time chores have no day and are
  never flagged.
- **Activity can group chores by the day they are for.** A toggle sends `basis=chore_day` to
  `GET /api/admin/activity`. The range then matches `chore_occurrences.due_on` (the end of the day,
  week or month the chore is for) and only chores are returned, newest chore day first. Ad-hoc
  chores have no day, so they still match on when they were sent or approved. The Ledger has no
  such toggle. No migration.
