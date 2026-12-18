-- Additive only (ADR 0004). Monthly streak goals for weekly chores and optional per-chore streak
-- artwork themes (extends ADR 0036).
--
-- monthly_target_weeks:
--   NULL = no monthly streak goal
--   0    = "Every week" (auto-adjusts to 4 in 4-week months, 5 in 5-week months)
--   3, 4 = fixed minimum completed ISO Mon-Sun weeks in the month
-- streak_theme:
--   NULL = auto-detect from chore title/icon (falls back to flame)
--   otherwise one of 'flame', 'reading', 'piano', 'typing', 'toilet', 'sink'.

ALTER TABLE chore_templates ADD COLUMN monthly_target_weeks INTEGER
  CHECK (monthly_target_weeks IS NULL OR monthly_target_weeks IN (0, 3, 4));
ALTER TABLE chore_templates ADD COLUMN streak_theme TEXT;

-- Idempotent claims of completed monthly streak bonuses (one per kid, chore template, and
-- YYYY-MM calendar month using the ISO-week Thursday rule). Claiming writes an append-only
-- point_ledger row (ref_type = 'habit_month_bonus').
CREATE TABLE monthly_habit_claims (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kid_id INTEGER NOT NULL REFERENCES users (id),
  template_id INTEGER NOT NULL REFERENCES chore_templates (id),
  month_key TEXT NOT NULL,
  target_weeks INTEGER NOT NULL CHECK (target_weeks >= 3 AND target_weeks <= 5),
  completed_weeks INTEGER NOT NULL CHECK (completed_weeks >= target_weeks),
  bonus_cents INTEGER NOT NULL CHECK (bonus_cents > 0),
  actor_id INTEGER NOT NULL REFERENCES users (id),
  claimed_at INTEGER NOT NULL,
  UNIQUE (kid_id, template_id, month_key)
);

CREATE INDEX monthly_habit_claims_kid ON monthly_habit_claims (kid_id, claimed_at DESC);
