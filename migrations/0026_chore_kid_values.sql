-- Additive only (ADR 0004). Optional per-kid chore value override on chore_assignments so
-- siblings sharing one chore can earn different amounts while defaulting to the template's
-- value_cents (NULL = use chore_templates.value_cents). All money is integer cents.

ALTER TABLE chore_assignments ADD COLUMN value_cents INTEGER
  CHECK (value_cents IS NULL OR value_cents >= 0);
