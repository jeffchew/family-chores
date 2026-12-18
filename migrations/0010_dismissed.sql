-- Additive only (ADR 0004). Phase 4: a kid can clear an approved or turned-down chore off their
-- Home screen (ADR 0017). All timestamps are UTC epoch seconds. schema_phase is left at 3 on purpose.

-- chore_submissions.dismissed_at: when the kid (or a parent previewing the kid) tapped Dismiss on
-- the card for this decided submission. NULL means it was never dismissed and still shows on Home.
-- It only hides the card: the submission, its status and any points it paid are not touched, so the
-- ledger and history stay exactly as they were. Pending submissions cannot be dismissed.
ALTER TABLE chore_submissions ADD COLUMN dismissed_at INTEGER;
