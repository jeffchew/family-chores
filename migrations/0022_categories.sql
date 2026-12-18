-- Additive only (ADR 0004). Chore, bonus request, and adjustment categories (ADR 0031).
-- Why nullable TEXT: existing rows keep NULL (shown as Uncategorized in Insights until optionally
-- backfilled), and the Worker validates every new write against fixed preset keys so category data
-- stays clean without extra lookup tables. `point_ledger` is never modified (ADR 0005).
ALTER TABLE chore_templates ADD COLUMN category TEXT;
ALTER TABLE bonus_requests ADD COLUMN category TEXT;
ALTER TABLE adjustments ADD COLUMN category TEXT;
