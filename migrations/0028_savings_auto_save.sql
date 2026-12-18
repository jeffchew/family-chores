-- Additive only (ADR 0004). Per-kid Auto-Save / Auto-Sweep rules for Kid Savings Accounts (#28).
--
-- Kids can opt into automatically sweeping newly approved chore and bonus earnings from Spendable
-- into Savings in the same atomic approval batch:
-- - 'off': manual transfers only (default for all existing and new users).
-- - 'percent': auto_save_value is 1..100 (% of each approved chore/bonus payout moved to Savings).
-- - 'keep_spendable': auto_save_value is integer cents (>= 0); excess available Spendable above
--   this cushion is automatically swept into Savings when chore/bonus earnings are approved.

ALTER TABLE users ADD COLUMN auto_save_mode TEXT NOT NULL DEFAULT 'off'
  CHECK (auto_save_mode IN ('off', 'percent', 'keep_spendable'));

ALTER TABLE users ADD COLUMN auto_save_value INTEGER NOT NULL DEFAULT 0
  CHECK (auto_save_value >= 0);
