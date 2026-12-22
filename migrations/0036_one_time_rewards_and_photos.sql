-- Additive only (ADR 0004). One-time purchase rewards and reward photos (ADR 0044, Issue #55).
-- All timestamps are UTC epoch seconds.
-- schema_phase is left at 5 on purpose: this is a backlog feature, not a roadmap phase.

-- 1 = one-time purchase per assigned kid (at most one pending or approved redemption across all
-- time; cancelling or rejecting frees it back up). 0 = repeatable with daily_limit (existing default).
ALTER TABLE rewards ADD COLUMN one_time INTEGER NOT NULL DEFAULT 0 CHECK (one_time IN (0, 1));

-- One small photo per reward, stored in D1 following the ADR 0026 profile-image pattern so there
-- is no external image host, no hotlinked URLs, and $0/month cost (ADR 0002).
-- Why a separate table: reward catalog queries run on every shop and parent load, so BLOB bytes
-- must never ride along with the rewards rows.
-- updated_at doubles as imageVersion (?v=...), strictly increasing on replace so immutable caches
-- never serve a stale photo.
CREATE TABLE reward_images (
  reward_id    INTEGER PRIMARY KEY REFERENCES rewards (id),
  content_type TEXT    NOT NULL CHECK (content_type IN ('image/webp', 'image/jpeg', 'image/png')),
  bytes        BLOB    NOT NULL,
  updated_at   INTEGER NOT NULL
);

-- Exact index for per-kid lifetime one-time redemption enforcement, Goal checks, and kid image
-- authorization (avoids scanning a kid's full redemption history).
CREATE INDEX reward_redemptions_kid_reward_status
  ON reward_redemptions (kid_id, reward_id, status);

-- Exact index for parent catalog status lookup on one-time rewards (who has requested/bought each).
CREATE INDEX reward_redemptions_reward_status
  ON reward_redemptions (reward_id, status, kid_id);
