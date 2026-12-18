-- Additive only (ADR 0004). Auth rate-limiting and pruning indexes (issue #5).
-- All timestamps are UTC epoch seconds. schema_phase stays at 5.

-- Fixed-window per-IP throttle for POST /api/auth/verify so flooding arbitrary emails from one IP
-- cannot cause unbounded D1 UPDATE write load against login_challenges.
CREATE TABLE auth_verify_limits (
  ip_hash TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 1,
  PRIMARY KEY (ip_hash, window_start)
);

-- Prune expired rate-limit windows without scanning the table.
CREATE INDEX auth_verify_limits_window ON auth_verify_limits (window_start);

-- Prune expired login_challenges once outside the rate-limit window without scanning the table.
CREATE INDEX login_challenges_created_at ON login_challenges (created_at);

-- Prune expired and revoked sessions without scanning the table.
CREATE INDEX sessions_expires_at ON sessions (expires_at);
CREATE INDEX sessions_revoked_at ON sessions (revoked_at) WHERE revoked_at IS NOT NULL;
