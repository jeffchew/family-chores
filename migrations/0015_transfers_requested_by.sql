-- Additive only (ADR 0004). A parent can send money for a kid from "View as kid" (ADR 0022, which
-- makes the preview full-fidelity). All timestamps are UTC epoch seconds.
-- schema_phase is left at 5 on purpose: this is a backlog feature, not a roadmap phase.

-- transfers.requested_by: who pressed "Send money". NULL means the sending kid did, on their own
-- device. A user id means that parent sent it for the kid from "View as kid", so the history stays
-- honest about who acted (ADR 0003: the actor comes from the session). The row still belongs to the
-- kid (from_kid_id) and still waits for a parent's approval like any other. Same pattern as
-- chore_submissions.submitted_by (0008) and reward_redemptions.requested_by (0011).
ALTER TABLE transfers ADD COLUMN requested_by INTEGER REFERENCES users (id);
