-- Additive only (ADR 0004). Push notification tokens for the Capacitor Android APK (ADR 0028).
-- All timestamps are UTC epoch seconds.

-- push_tokens: one row per Firebase Cloud Messaging device registration token.
-- `token` is the primary key so if another family member signs in on the same phone, upserting
-- reassigns the device to the new person and session instead of sending the old person's alerts.
-- Joining sessions and users on lookup means revoking a device or deactivating a user stops
-- notifications immediately even if the phone is offline.
CREATE TABLE push_tokens (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users (id),
  session_hash TEXT NOT NULL REFERENCES sessions (id_hash),
  updated_at INTEGER NOT NULL
);

-- Lookup all live tokens for a kid or for active parents when dispatching a notification.
CREATE INDEX push_tokens_user_id ON push_tokens (user_id);

-- Delete tokens belonging to a session on sign-out or when notifications are switched off.
CREATE INDEX push_tokens_session_hash ON push_tokens (session_hash);
