-- Additive only (ADR 0004). Phase 5: ad-hoc add or deduct money (ADR 0020). Money rules: ADR 0005
-- and docs/architecture.md section 3 (invariants I1 and I3). Spec: docs/spec.md section 5.6.
-- All timestamps are UTC epoch seconds. All money is integer cents.
-- schema_phase is left at 3 on purpose (the /api/health marker is bumped once Phase 5 is whole).

-- adjustments: one parent action that adds money to a kid or takes money away, outside any chore or
-- purchase (a bonus, a fine, a fix). It exists because the ledger needs an integer ref_id to make
-- its UNIQUE (type, ref_type, ref_id) key work as a double-write guard, and because the device's
-- client_id needs a home so a retry or double tap writes only once. Each row has exactly one
-- matching point_ledger row (type 'adjustment', ref_type 'adjustment', ref_id = this id), written
-- in the same batch. Rows are never changed or deleted: a mistake is fixed by a new adjustment.
CREATE TABLE adjustments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kid_id INTEGER NOT NULL REFERENCES users (id),
  -- Positive adds money, negative takes it away. Never zero, like point_ledger.delta_cents.
  delta_cents INTEGER NOT NULL CHECK (delta_cents <> 0),
  -- Why, in the parent's words. Mandatory (spec 5.6): the same rule the ledger enforces.
  reason TEXT NOT NULL CHECK (length(reason) > 0),
  -- Optional extra detail, plain text, capped by the route.
  note TEXT,
  -- Made up by the device once per tap. A retry or double tap hits this UNIQUE key and is a
  -- no-op, so one tap can never adjust twice (same idea as reward_redemptions.client_id).
  client_id TEXT NOT NULL UNIQUE,
  -- The parent who made it. Always set: only a parent can adjust.
  actor_id INTEGER NOT NULL REFERENCES users (id),
  created_at INTEGER NOT NULL
);

-- One kid's adjustments, newest first (ADR 0003: kid-facing queries filter on kid_id). Serves the
-- Home history list.
CREATE INDEX adjustments_kid_created ON adjustments (kid_id, created_at DESC);
