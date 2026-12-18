-- Additive only (ADR 0004). Phase 4: a parent can send a chore on a kid's behalf (ADR 0013).
-- All timestamps are UTC epoch seconds. schema_phase is left at 3 on purpose.

-- chore_submissions.submitted_by: who pressed "I did it". NULL means the kid did, on their own
-- device. A user id means that parent sent the chore for the kid from "View as kid", so the
-- history stays honest about who acted (ADR 0003: the actor comes from the session). The row
-- still belongs to the kid (kid_id) and still waits for a parent's approval like any other.
ALTER TABLE chore_submissions ADD COLUMN submitted_by INTEGER REFERENCES users (id);
