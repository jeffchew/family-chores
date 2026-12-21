-- Additive only (ADR 0004). Kid savings goals (ADR 0041, spec section 5.15).
-- All timestamps are UTC epoch seconds. All money is integer cents (ADR 0005).
--
-- Why a plain mutable table: a goal is a plan, not money. It never moves cents and never writes
-- point_ledger or savings_ledger, so invariants I1 to I7 are untouched and the table is edited in
-- place like a chore template. Progress is read from users.savings_cents plus active Time Vaults.

-- savings_goals: what a kid is saving for. Kinds: 'amount' ("$200 in savings") and 'reward' (a
-- reward from the shop, whose live price is the target).
CREATE TABLE savings_goals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kid_id INTEGER NOT NULL REFERENCES users (id),
  kind TEXT NOT NULL DEFAULT 'amount' CHECK (kind IN ('amount', 'reward')),
  -- Set for a reward goal. A reward is archived, never deleted, so this stays valid.
  reward_id INTEGER REFERENCES rewards (id),
  -- Amount goal: what the kid typed, or "Savings goal". Reward goal: the reward title when set.
  title TEXT NOT NULL CHECK (length(title) BETWEEN 1 AND 40),
  -- Amount goal: the target. Reward goal: the price when the goal was set, used only if the
  -- reward later leaves the shop (otherwise the live reward price is the target).
  target_cents INTEGER NOT NULL CHECK (target_cents BETWEEN 1 AND 1000000),
  -- America/New_York calendar date, YYYY-MM-DD.
  target_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'cancelled')),
  created_at INTEGER NOT NULL,
  resolved_at INTEGER,
  -- The signed-in actor: the kid, or a parent acting through View as kid (ADR 0022).
  created_by INTEGER NOT NULL REFERENCES users (id),
  resolved_by INTEGER REFERENCES users (id),
  -- Made up by the device once per tap. A retry or double tap hits this UNIQUE key and is a no-op.
  client_id TEXT NOT NULL UNIQUE,
  -- A reward goal has a reward, an amount goal does not, and an amount goal is at least $1.00.
  CHECK ((kind = 'reward') = (reward_id IS NOT NULL)),
  CHECK (kind = 'reward' OR target_cents >= 100)
);

-- At most one active goal per kid, enforced by the database.
CREATE UNIQUE INDEX savings_goals_one_active ON savings_goals (kid_id) WHERE status = 'active';

-- A kid's recent goals, newest first (ADR 0003: kid-facing queries filter on kid_id).
CREATE INDEX savings_goals_kid_created ON savings_goals (kid_id, created_at DESC);
