-- Additive only (ADR 0004). Optional equipable profile titles on countdown challenges and
-- per-chore achievement badges (ADR 0046 amendment).

-- Optional profile title unlocked when a kid earns a countdown challenge (e.g. "Holiday Practice
-- Champ"). Empty string means the challenge awards its badge only and does not appear as a title.
ALTER TABLE countdown_challenges ADD COLUMN profile_title TEXT NOT NULL DEFAULT '';

-- Optional profile title override for a per-chore badge (e.g. "Reading Legend" when the badge
-- name itself is milestone-style). Empty string falls back to chore_badges.title.
ALTER TABLE chore_badges ADD COLUMN profile_title TEXT NOT NULL DEFAULT '';
