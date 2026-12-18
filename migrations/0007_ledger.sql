-- Additive only (ADR 0004). Phase 4: the points ledger. Money rules: ADR 0005 and
-- docs/architecture.md section 3 (invariants I1 to I6). Spec: docs/spec.md section 5.5.
-- All timestamps are UTC epoch seconds. All money is integer cents.
-- schema_phase is left at 3 on purpose (the /api/health marker is bumped once Phase 4 is whole).

-- point_ledger: the source of truth for every kid's money (ADR 0005). One row per movement:
-- an approved chore, a purchase, a parent adjustment or a refund. It is append-only (I6): rows are
-- never updated or deleted, and a correction is a new row. users.balance_cents is only a cached
-- total of this table (I1), written in the same batch as each row. scripts/check-migrations.js
-- rejects any later migration that updates or deletes from this table.
CREATE TABLE point_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kid_id INTEGER NOT NULL REFERENCES users (id),
  -- Positive adds money (a chore, a refund), negative takes it away (a purchase). Never zero, so
  -- every row means something.
  delta_cents INTEGER NOT NULL CHECK (delta_cents <> 0),
  type TEXT NOT NULL CHECK (type IN ('chore', 'redemption', 'adjustment', 'refund')),
  -- What caused the row, for example ref_type 'chore_submission' and the submission id. Together
  -- with type it is unique, which is what makes approval idempotent (I4): approving the same
  -- submission twice cannot pay twice.
  ref_type TEXT NOT NULL,
  ref_id INTEGER NOT NULL,
  -- Required for an adjustment (ADR 0005) so a parent always says why.
  reason TEXT,
  note TEXT,
  -- Who caused it: the approving parent, or the kid for a purchase.
  actor_id INTEGER NOT NULL REFERENCES users (id),
  created_at INTEGER NOT NULL,
  CHECK (type <> 'adjustment' OR (reason IS NOT NULL AND length(reason) > 0)),
  UNIQUE (type, ref_type, ref_id)
);

-- Ledger and history for one kid, newest first, paginated.
CREATE INDEX point_ledger_kid_created ON point_ledger (kid_id, created_at DESC);
