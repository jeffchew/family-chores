-- Additive only (ADR 0004). Phase 4: a kid can undo a chore they sent by mistake (ADR 0014).
-- All timestamps are UTC epoch seconds. schema_phase is left at 3 on purpose.

-- chore_submissions.withdrawn_at: when the kid (or a parent previewing the kid) took back a
-- submission that was still pending. NULL means it was never withdrawn. A withdrawn row also has
-- status 'rejected', so it frees its cap slot and every existing rule keeps working without a
-- change (the status CHECK cannot be widened without rebuilding the table, which ADR 0004 forbids).
-- The row is kept as history, like any other attempt (spec 5.5). Screens skip withdrawn rows when
-- they show "the latest attempt", so a take-back does not show up as "Not approved".
ALTER TABLE chore_submissions ADD COLUMN withdrawn_at INTEGER;
