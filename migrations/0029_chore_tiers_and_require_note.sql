-- Additive migration for Issue #31:
-- 1. Optional require_note flag on chore_templates so a chore can require a non-empty kid note.
-- 2. Optional tiers_json on chore_templates so multi-size chores (e.g., Small / Medium / Large)
--    consolidate into a single tile while preserving unified caps, badges, and habits.
-- 3. tier_label and server-authoritative requested_value_cents on chore_submissions so pending
--    and approved rows freeze the chosen tier label and payout at submission time.

ALTER TABLE chore_templates
  ADD COLUMN require_note INTEGER NOT NULL DEFAULT 0 CHECK (require_note IN (0, 1));

ALTER TABLE chore_templates
  ADD COLUMN tiers_json TEXT;

ALTER TABLE chore_submissions
  ADD COLUMN tier_label TEXT;

ALTER TABLE chore_submissions
  ADD COLUMN requested_value_cents INTEGER CHECK (requested_value_cents IS NULL OR requested_value_cents >= 0);
