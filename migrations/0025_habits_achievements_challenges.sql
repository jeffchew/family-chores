-- Additive only (ADR 0004). Weekly habit streaks, per-chore achievement badges, and reusable
-- countdown challenges (ADR 0036, spec section 5.14).
-- All timestamps are UTC epoch seconds. All money is integer cents. Calendar dates are local
-- America/New_York days written as YYYY-MM-DD text.

-- Weekly habit goal configuration on chore templates: target 3..7 distinct approved days per
-- Monday-to-Sunday week, end-of-week cash bonus, and start date preventing retroactive payouts.
ALTER TABLE chore_templates ADD COLUMN weekly_target_days INTEGER
  CHECK (weekly_target_days IS NULL OR (weekly_target_days >= 3 AND weekly_target_days <= 7));
ALTER TABLE chore_templates ADD COLUMN weekly_bonus_cents INTEGER NOT NULL DEFAULT 0
  CHECK (weekly_bonus_cents >= 0);
ALTER TABLE chore_templates ADD COLUMN habit_started_on TEXT;

-- Idempotent claims of completed weekly habit bonuses (one per kid, chore template, and Monday
-- week_start). Claiming writes an append-only point_ledger row (ref_type = 'habit_week_bonus').
CREATE TABLE weekly_habit_claims (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kid_id INTEGER NOT NULL REFERENCES users (id),
  template_id INTEGER NOT NULL REFERENCES chore_templates (id),
  -- Monday YYYY-MM-DD of the completed America/New_York calendar week.
  week_start TEXT NOT NULL,
  target_days INTEGER NOT NULL CHECK (target_days >= 3 AND target_days <= 7),
  completed_days INTEGER NOT NULL CHECK (completed_days >= target_days),
  bonus_cents INTEGER NOT NULL CHECK (bonus_cents > 0),
  -- Always the signed-in actor (parent id during View as kid preview, ADR 0022).
  actor_id INTEGER NOT NULL REFERENCES users (id),
  claimed_at INTEGER NOT NULL,
  UNIQUE (kid_id, template_id, week_start)
);

CREATE INDEX weekly_habit_claims_kid ON weekly_habit_claims (kid_id, claimed_at DESC);

-- Per-chore achievement badges (e.g. "Reading Champion", "Dish Defender"). Each badge counts only
-- approved completions on or after starts_on (set to the NY creation date, no back-pay).
CREATE TABLE chore_badges (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  template_id INTEGER NOT NULL REFERENCES chore_templates (id),
  title TEXT NOT NULL CHECK (length(title) > 0),
  description TEXT NOT NULL DEFAULT '',
  -- Optional season badge tag such as '2027 Winter' or '2027 Spring'.
  season_label TEXT NOT NULL DEFAULT '',
  metric TEXT NOT NULL CHECK (metric IN ('day_streak', 'total_completions', 'weekly_streak')),
  threshold INTEGER NOT NULL CHECK (threshold >= 1),
  bonus_cents INTEGER NOT NULL DEFAULT 0 CHECK (bonus_cents >= 0),
  icon TEXT,
  -- Local NY YYYY-MM-DD date from which completions count (future dates queue upcoming seasons).
  starts_on TEXT NOT NULL,
  -- Optional inclusive local NY YYYY-MM-DD end date for seasonal badges (NULL = no end date).
  ends_on TEXT,
  archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
  created_at INTEGER NOT NULL,
  CHECK (ends_on IS NULL OR ends_on >= starts_on)
);

CREATE INDEX chore_badges_template ON chore_badges (template_id, archived);

-- Idempotent per-kid claims of chore achievement badges. Claiming writes an append-only
-- point_ledger row (ref_type = 'chore_badge') when bonus_cents > 0.
CREATE TABLE chore_badge_claims (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kid_id INTEGER NOT NULL REFERENCES users (id),
  badge_id INTEGER NOT NULL REFERENCES chore_badges (id),
  bonus_cents INTEGER NOT NULL CHECK (bonus_cents >= 0),
  actor_id INTEGER NOT NULL REFERENCES users (id),
  claimed_at INTEGER NOT NULL,
  UNIQUE (kid_id, badge_id)
);

CREATE INDEX chore_badge_claims_kid ON chore_badge_claims (kid_id, claimed_at DESC);

-- Reusable dated Countdown Challenges (e.g. "Christmas Practice Challenge", Dec 15 - Dec 25).
CREATE TABLE countdown_challenges (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL CHECK (length(title) > 0),
  description TEXT NOT NULL DEFAULT '',
  -- Inclusive local NY calendar dates. Countdown shows days left until ends_on.
  starts_on TEXT NOT NULL,
  ends_on TEXT NOT NULL,
  target_count INTEGER NOT NULL CHECK (target_count >= 1),
  bonus_cents INTEGER NOT NULL DEFAULT 0 CHECK (bonus_cents >= 0),
  icon TEXT,
  archived INTEGER NOT NULL DEFAULT 0 CHECK (archived IN (0, 1)),
  created_at INTEGER NOT NULL,
  CHECK (ends_on >= starts_on)
);

CREATE INDEX countdown_challenges_active ON countdown_challenges (archived, ends_on DESC);

-- Optional list of chore templates that count toward a challenge. When empty, any approved chore
-- completion within [starts_on, ends_on] counts.
CREATE TABLE countdown_challenge_chores (
  challenge_id INTEGER NOT NULL REFERENCES countdown_challenges (id),
  template_id INTEGER NOT NULL REFERENCES chore_templates (id),
  PRIMARY KEY (challenge_id, template_id)
);

-- Idempotent per-kid claims of completed countdown challenges. Claiming writes an append-only
-- point_ledger row (ref_type = 'countdown_challenge') when bonus_cents > 0.
CREATE TABLE countdown_challenge_claims (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kid_id INTEGER NOT NULL REFERENCES users (id),
  challenge_id INTEGER NOT NULL REFERENCES countdown_challenges (id),
  completed_count INTEGER NOT NULL CHECK (completed_count >= 1),
  bonus_cents INTEGER NOT NULL CHECK (bonus_cents >= 0),
  actor_id INTEGER NOT NULL REFERENCES users (id),
  claimed_at INTEGER NOT NULL,
  UNIQUE (kid_id, challenge_id)
);

CREATE INDEX countdown_challenge_claims_kid ON countdown_challenge_claims (kid_id, claimed_at DESC);
