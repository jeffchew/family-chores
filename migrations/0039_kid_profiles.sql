-- Additive only (ADR 0004). Kid profiles and seasonal badge showcase (ADR 0046).
-- All timestamps are UTC epoch seconds.

-- Per-kid profile personalization: an optional equipped title (chosen from one of the kid's
-- claimed badges or countdown challenges) and up to 3 pinned favorite badges.
CREATE TABLE kid_profiles (
  kid_id INTEGER PRIMARY KEY REFERENCES users (id),
  -- Key of the kid's equipped title badge, e.g. 'badge:12' or 'challenge:3', or NULL when none.
  featured_badge_key TEXT,
  -- JSON array of up to 3 unique claimed badge/challenge keys, e.g. '["challenge:3","badge:12"]'.
  pinned_badges_json TEXT NOT NULL DEFAULT '[]',
  updated_at INTEGER NOT NULL
);

-- Optional season label on countdown challenges (matching chore_badges.season_label), e.g.
-- '2027 Winter' or 'Winter 2027'. Empty values fall back to the season derived from ends_on.
ALTER TABLE countdown_challenges ADD COLUMN season_label TEXT NOT NULL DEFAULT '';

-- Covering partial index for approved chore counts and overall daily streak reads on kid profiles
-- and Insights without scanning rejected or pending submissions.
CREATE INDEX IF NOT EXISTS chore_submissions_kid_approved_submitted
  ON chore_submissions (kid_id, status, submitted_at DESC)
  WHERE status = 'approved';

-- Covering partial index for completed savings goals count on kid profiles.
CREATE INDEX IF NOT EXISTS savings_goals_kid_completed
  ON savings_goals (kid_id, status)
  WHERE status = 'completed';
