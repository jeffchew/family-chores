-- Additive only (ADR 0004). Phase 5: buying rewards (ADR 0019). Money rules: ADR 0005 and
-- docs/architecture.md section 3 (invariants I1 to I3). Spec: docs/spec.md section 5.7.
-- All timestamps are UTC epoch seconds. All money is integer cents.
-- schema_phase is left at 3 on purpose (the /api/health marker is bumped once Phase 5 is whole).

-- reward_redemptions: one request by a kid (or by a parent for the kid) to buy one reward. A
-- request starts 'pending' and RESERVES its price (users.reserved_cents, I2), so the kid cannot
-- promise the same money twice. A parent then approves it (the reservation becomes a negative
-- point_ledger row) or refuses it, and the kid can cancel it while it is pending (the reservation
-- is only released). Rows are never deleted: every request stays as history (spec 5.8).
CREATE TABLE reward_redemptions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reward_id INTEGER NOT NULL REFERENCES rewards (id),
  kid_id INTEGER NOT NULL REFERENCES users (id),
  -- The price when the kid asked. A later price change never touches an existing request (spec 5.7).
  -- At least 1, like rewards.price_cents, so every approval writes a non-zero ledger row.
  cost_cents_snapshot INTEGER NOT NULL CHECK (cost_cents_snapshot >= 1),
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  requested_at INTEGER NOT NULL,
  -- The New York calendar day of the request, as YYYY-MM-DD text. It exists so the daily limit
  -- (rewards.daily_limit) is one indexed count instead of a time-zone calculation per row.
  requested_on TEXT NOT NULL,
  -- Made up by the device once per tap. A retry or double tap hits this UNIQUE key and is a
  -- no-op, so one tap can never reserve twice (same idea as chore_submissions.client_id).
  client_id TEXT NOT NULL UNIQUE,
  -- Set only when a parent bought it for the kid from "View as kid" (ADR 0013 pattern): the
  -- parent's user id, so the history says who acted. NULL for a kid's own tap.
  requested_by INTEGER REFERENCES users (id),
  -- Optional note from the kid (or the parent acting for them), plain text, capped by the route.
  kid_comment TEXT,
  reviewed_by INTEGER REFERENCES users (id),
  reviewed_at INTEGER,
  -- Optional note from the parent shown to the kid with the decision.
  review_comment TEXT,
  -- When the kid cancelled a request that was still pending. NULL otherwise.
  cancelled_at INTEGER
);

-- The parents' queue of requests waiting for a decision, oldest first (architecture section 3).
CREATE INDEX reward_redemptions_status_requested ON reward_redemptions (status, requested_at);

-- One kid's history, newest first (ADR 0003: kid-facing queries filter on kid_id).
CREATE INDEX reward_redemptions_kid_requested ON reward_redemptions (kid_id, requested_at DESC);

-- The daily-limit count: this kid, this reward, this New York day.
CREATE INDEX reward_redemptions_daily ON reward_redemptions (kid_id, reward_id, requested_on);
