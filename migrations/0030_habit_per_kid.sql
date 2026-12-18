-- Additive only (ADR 0004). Per-kid weekly habit enrollment, per-kid weekly bonus override,
-- and per-kid habit start date on chore_assignments (extends ADR 0036).
-- Existing rows default to habit_enabled = 1, weekly_bonus_cents = NULL (inherit
-- chore_templates.weekly_bonus_cents), and habit_started_on = NULL (inherit
-- chore_templates.habit_started_on), preserving full backwards compatibility.

ALTER TABLE chore_assignments ADD COLUMN habit_enabled INTEGER NOT NULL DEFAULT 1
  CHECK (habit_enabled IN (0, 1));
ALTER TABLE chore_assignments ADD COLUMN weekly_bonus_cents INTEGER
  CHECK (weekly_bonus_cents IS NULL OR weekly_bonus_cents >= 0);
ALTER TABLE chore_assignments ADD COLUMN habit_started_on TEXT;
