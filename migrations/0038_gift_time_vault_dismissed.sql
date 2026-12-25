-- Additive only (ADR 0004). Kid Home notification for parent-gifted Time Vaults (ADR 0045, Issue #36).
-- All timestamps are UTC epoch seconds. schema_phase is left at 5 on purpose.
--
-- investments.gift_dismissed_at: when the kid (or a parent previewing the kid) dismissed the
-- "You got a Time Vault!" notification banner on Kid Home, or when the gift was redeemed. NULL
-- means the active gift still shows on Kid Home until dismissed. Dismissing only hides the Home
-- notification; the Time Vault itself, its status, and all ledgers are untouched.
ALTER TABLE investments ADD COLUMN gift_dismissed_at INTEGER;

-- Partial index for GET /api/me/home undismissed gifted-vault banner lookups (ADR 0002).
-- Including `is_gift` guarantees a 2-column equality match without ANALYZE statistics and avoids
-- a TEMP B-TREE while keeping the index near-empty (only undismissed gifts).
CREATE INDEX IF NOT EXISTS investments_kid_gift_undismissed
  ON investments (kid_id, is_gift, created_at DESC, id DESC)
  WHERE is_gift = 1 AND gift_dismissed_at IS NULL;
