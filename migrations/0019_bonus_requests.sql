-- Additive only (ADR 0004). Kid ad-hoc bonus requests. Money rules: ADR 0005 and
-- docs/architecture.md section 3 (invariants I1 and I4).
-- All timestamps are UTC epoch seconds. All money is integer cents.
-- schema_phase is left at 5 on purpose: this is a backlog feature, not a roadmap phase.

-- bonus_requests: one request by a kid for an ad-hoc bonus amount (for example cashing in real
-- coins they found). It starts 'pending' and holds no money (it adds money on approval, rather
-- than spending it). A parent approves it (one positive point_ledger row is written and the kid's
-- balance is recomputed in the same batch) or rejects it, and the kid can cancel while it waits.
-- Rows are never deleted: a decided or cancelled request stays as history. Each approved row has
-- exactly one point_ledger row (type 'adjustment', ref_type 'bonus_request', ref_id = this id),
-- because the ledger's type list cannot be widened without recreating that table (ADR 0021).
CREATE TABLE bonus_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kid_id INTEGER NOT NULL REFERENCES users (id),
  -- Whole cents, at least 1. Frozen at request time.
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 1),
  -- What the bonus is for, in the kid's words. Mandatory (1 to 500 characters, enforced by route).
  comment TEXT NOT NULL CHECK (length(comment) > 0),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  -- The parent's note on a rejection or approval.
  review_comment TEXT,
  -- Made up by the device once per tap. A retry or double tap hits this UNIQUE key and is a no-op.
  client_id TEXT NOT NULL UNIQUE,
  requested_at INTEGER NOT NULL,
  -- The parent who requested this for the kid from "View as kid" (ADR 0022), or NULL when the kid
  -- requested it themselves.
  requested_by INTEGER REFERENCES users (id),
  -- The deciding parent, set with reviewed_at when approved or rejected.
  reviewed_by INTEGER REFERENCES users (id),
  reviewed_at INTEGER,
  -- Set when the kid takes the request back while waiting.
  cancelled_at INTEGER
);

-- The parent's waiting queue, oldest first.
CREATE INDEX bonus_requests_status_requested ON bonus_requests (status, requested_at);

-- One kid's bonus requests (Home history), newest first. ADR 0003: kid-facing queries always
-- filter on the kid.
CREATE INDEX bonus_requests_kid_requested ON bonus_requests (kid_id, requested_at DESC);
