-- Additive only (ADR 0004). Kid-to-kid transfers (ADR 0021). Money rules: ADR 0005 and
-- docs/architecture.md section 3 (invariants I1 to I4). Spec: docs/spec.md section 5.9.
-- All timestamps are UTC epoch seconds. All money is integer cents.
-- schema_phase is left at 5 on purpose: this is a backlog feature, not a roadmap phase.

-- transfers: one request by a kid to send money to the other kid. It starts 'pending' and RESERVES
-- the amount on the sender (users.reserved_cents, I2), so the money cannot be spent twice. A parent
-- then approves it (two ledger rows are written, one debit and one credit, in one batch) or
-- rejects it, and the sender can cancel while it waits. Rows are never deleted: a decided or
-- cancelled request stays as history. Each approved row has exactly two point_ledger rows (type
-- 'adjustment', ref_type 'transfer_out' and 'transfer_in', ref_id = this id), because the ledger's
-- type list cannot be widened without recreating that table (ADR 0021).
CREATE TABLE transfers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  -- The sender, whose money is held and later debited.
  from_kid_id INTEGER NOT NULL REFERENCES users (id),
  -- The recipient, who is credited on approval.
  to_kid_id INTEGER NOT NULL REFERENCES users (id),
  -- Whole cents, at least 1. Frozen at request time.
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 1),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  -- What the sender wrote, plain text, capped by the route. Shown to both kids once approved.
  comment TEXT,
  -- The parent's note on a rejection or approval. Shown to the sender only.
  review_comment TEXT,
  -- Made up by the device once per tap. A retry or double tap hits this UNIQUE key and is a no-op
  -- (same idea as reward_redemptions.client_id).
  client_id TEXT NOT NULL UNIQUE,
  requested_at INTEGER NOT NULL,
  -- The deciding parent, set with reviewed_at when approved or rejected.
  reviewed_by INTEGER REFERENCES users (id),
  reviewed_at INTEGER,
  -- Set when the sender takes the request back.
  cancelled_at INTEGER,
  -- A kid cannot send money to themselves.
  CHECK (from_kid_id <> to_kid_id)
);

-- The parent's waiting queue, oldest first.
CREATE INDEX transfers_status_requested ON transfers (status, requested_at);

-- One kid's sent transfers (history, and the reserved sum), newest first. ADR 0003: kid-facing
-- queries always filter on the kid.
CREATE INDEX transfers_from_requested ON transfers (from_kid_id, requested_at DESC);

-- One kid's received transfers (history), by decision time.
CREATE INDEX transfers_to_reviewed ON transfers (to_kid_id, reviewed_at DESC);
