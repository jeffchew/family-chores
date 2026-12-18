-- Additive only (ADR 0004). Phase 2: people, sign-in codes and signed-in devices.
-- Design: docs/architecture.md section 3 and 4, ADR 0001 (email codes), ADR 0003 (authorization).
-- All timestamps are UTC epoch seconds. All money is integer cents.

-- users: every person who can sign in (parents and kids). Chores and the ledger point at this
-- table, so it is created first. A person is deactivated (active = 0), never deleted, so their
-- history stays intact.
CREATE TABLE users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  -- Decides what the person may do. The server checks this on every request (ADR 0003).
  role TEXT NOT NULL CHECK (role IN ('parent', 'kid')),
  display_name TEXT NOT NULL,
  -- Sign-in identity. Stored lower-case so lookups are exact. The CHECK stops a mixed-case row
  -- from ever being written, which would make that person impossible to find at sign-in.
  email TEXT NOT NULL UNIQUE CHECK (email = lower(email)),
  -- 0 blocks sign-in and rejects existing sessions, without losing the person's history.
  active INTEGER NOT NULL DEFAULT 1 CHECK (active IN (0, 1)),
  -- Cached sum of the kid's point_ledger rows (invariant I1). Unused until the ledger exists in
  -- a later phase. Included now so that phase needs no ALTER on a live table.
  balance_cents INTEGER NOT NULL DEFAULT 0,
  -- Cached sum of the kid's pending redemptions (invariant I2). Same reason as above.
  reserved_cents INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

-- sessions: one row per signed-in device. The browser holds a random token and only its hash is
-- stored here, so a leaked database cannot be used to sign in. Revocable by a parent (spec: people
-- and devices).
CREATE TABLE sessions (
  -- Hash of the cookie token. Looked up on every authenticated request, hence the primary key.
  id_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users (id),
  -- Human-readable name shown in the device list, for example "Android Chrome".
  device_label TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  -- Sessions roll forward (about 90 days from last use), so this moves when the device is used.
  expires_at INTEGER NOT NULL,
  -- Set when a parent or the user revokes the device. NULL means still valid.
  revoked_at INTEGER,
  -- When the device last made a request. Shown in the device list.
  last_seen_at INTEGER NOT NULL
);

-- Device list for one person, and "revoke all sessions for this user".
CREATE INDEX sessions_user_id ON sessions (user_id);

-- login_challenges: one row per sign-in code that was requested. Doubles as the rate-limit
-- counter, so no extra table or paid service is needed (ADR 0001).
-- A row is written for every request, including emails that are not registered, so counting
-- requests per email and per IP also limits probing for registered addresses. Only the email
-- sending is skipped for unregistered addresses.
CREATE TABLE login_challenges (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  -- The address that was typed in, lower-case. Not a foreign key, because it may not be a user.
  email TEXT NOT NULL,
  -- HMAC of the 6-digit code. The code itself is never stored (ADR 0001).
  code_hmac TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  -- Codes stop working after 10 minutes.
  expires_at INTEGER NOT NULL,
  -- Wrong guesses so far. The code is dead after 5.
  attempts INTEGER NOT NULL DEFAULT 0,
  -- Set when the code is used. A used code can never be used again.
  consumed_at INTEGER,
  -- Hash of the caller's IP address, for the per-IP limit. Never the raw address.
  ip_hash TEXT NOT NULL
);

-- Rate limit: how many codes were requested for this email recently, and find the newest one
-- to verify against.
CREATE INDEX login_challenges_email_created ON login_challenges (email, created_at);

-- Rate limit: how many codes were requested from this IP recently.
CREATE INDEX login_challenges_ip_created ON login_challenges (ip_hash, created_at);

-- Phase marker for /api/health.
UPDATE app_meta SET value = '2' WHERE key = 'schema_phase';
