-- Additive only (ADR 0004). Allows per-chore achievement badges on tiered chores to count only
-- selected size/effort tiers (for example, Medium and Large dishes while excluding Small loads).
-- NULL means all tiers count (preserves existing and non-tiered badges).

ALTER TABLE chore_badges
  ADD COLUMN qualifying_tiers_json TEXT;
