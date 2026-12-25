-- Additive only (ADR 0004). Parent-gifted Time Vaults (ADR 0045, Issue #36).
-- All timestamps are UTC epoch seconds. All money is integer cents (ADR 0005).
-- schema_phase is left at 5 on purpose: this is a backlog feature, not a roadmap phase.
--
-- Why two plain columns instead of a new funding_source value: funding_source already has a CHECK
-- constraint (migration 0024) and SQLite cannot alter one in place. A gifted vault is paid for by
-- the parent, not by the kid, so it never debits point_ledger or savings_ledger when it is created.
-- Existing rows default to is_gift = 0 and keep their history unchanged.
ALTER TABLE investments ADD COLUMN is_gift INTEGER NOT NULL DEFAULT 0 CHECK (is_gift IN (0, 1));

-- Optional short message from the parent ("Happy birthday!"), shown on the kid's Time Vault card.
ALTER TABLE investments ADD COLUMN gift_note TEXT;

-- Partial index for Overview Insights gift-earnings queries (ADR 0045, ADR 0002).
-- Including `is_gift` in the index key guarantees SQLite scores a 2-column equality match over
-- `investments_kid_status_matures` without needing ANALYZE statistics, and avoids a TEMP B-TREE.
CREATE INDEX IF NOT EXISTS investments_kid_gift_created
  ON investments (kid_id, is_gift, created_at DESC)
  WHERE is_gift = 1;
