-- Additive only (ADR 0004). Kid Savings Account and Time Vault Interoperability (ADR 0035).
-- All timestamps are UTC epoch seconds. All money is integer cents (ADR 0005).
--
-- Why a dedicated append-only savings_ledger: Savings holds flexible money earning 1%/week on the
-- lowest balance held all week (Mon–Sun America/New_York, capped at $500 interest-bearing). Keeping
-- savings_ledger separate from point_ledger preserves I1 (users.balance_cents = SUM(point_ledger))
-- with zero synthetic wash rows while introducing I7 (users.savings_cents = SUM(savings_ledger)).
-- Time Vaults gain funding_source and payout_destination so kids can fund CDs from Spendable or
-- Savings and choose where matured payouts land.

-- Cached projection of SUM(savings_ledger.delta_cents) per kid (ADR 0005, invariant I7).
ALTER TABLE users ADD COLUMN savings_cents INTEGER NOT NULL DEFAULT 0 CHECK (savings_cents >= 0);

-- Records whether a Time Vault was funded from Spendable or Savings (existing rows default to
-- 'spendable', preserving ADR 0034 history).
ALTER TABLE investments ADD COLUMN funding_source TEXT NOT NULL DEFAULT 'spendable'
  CHECK (funding_source IN ('spendable', 'savings'));

-- Records where a matured Time Vault paid out on Redeem ('spendable' or 'savings'); NULL while
-- active or when cancelled early.
ALTER TABLE investments ADD COLUMN payout_destination TEXT
  CHECK (payout_destination IN ('spendable', 'savings'));

-- Append-only ledger of all Savings balance movements (ADR 0035, invariant I7). Rows are never
-- updated or deleted (enforced by scripts/check-migrations.js).
CREATE TABLE savings_ledger (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kid_id INTEGER NOT NULL REFERENCES users (id),
  -- Positive adds to Savings (deposit, interest, cd_redeem); negative removes (withdraw, cd_buy).
  delta_cents INTEGER NOT NULL CHECK (delta_cents <> 0),
  type TEXT NOT NULL CHECK (type IN ('deposit', 'withdraw', 'interest', 'cd_buy', 'cd_redeem')),
  -- What caused the row: 'savings_transfer', 'savings_interest_week', 'investment_buy', or
  -- 'investment_redeem'. Combined with kid_id, type, and ref_id for strict idempotency.
  ref_type TEXT NOT NULL,
  -- Device UUID (transfers), Monday YYYY-MM-DD week key (interest), or investment id string (CDs).
  ref_id TEXT NOT NULL,
  -- Always the signed-in actor (parent id during View as kid preview, ADR 0022).
  actor_id INTEGER NOT NULL REFERENCES users (id),
  created_at INTEGER NOT NULL,
  UNIQUE (kid_id, type, ref_type, ref_id)
);

-- Ordered per-kid scan for lazy weekly minimum-balance evaluation and recent Savings history.
CREATE INDEX savings_ledger_kid_created
  ON savings_ledger (kid_id, created_at ASC, id ASC);
