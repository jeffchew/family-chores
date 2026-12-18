-- Additive only (ADR 0004). Kid Investments: fixed-term Time Vault (CD) locks (ADR 0034).
-- All timestamps are UTC epoch seconds. All money is integer cents (ADR 0005).
--
-- Why a dedicated table: active CDs lock spendable money out of users.balance_cents via
-- point_ledger (ref_type 'investment_buy') while preserving exact principal, bonus, and maturity
-- snapshots so future preset changes never alter already-active CDs. Cancelling returns only the
-- principal ('investment_cancel'); redeeming after maturity returns principal ('investment_principal')
-- and credits the guaranteed bonus ('investment_bonus').
CREATE TABLE investments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kid_id INTEGER NOT NULL REFERENCES users (id),
  principal_cents INTEGER NOT NULL CHECK (principal_cents > 0),
  duration_days INTEGER NOT NULL CHECK (duration_days > 0),
  -- Basis points (e.g. 400 = 4%, 1000 = 10%, 3500 = 35%), snapshotted at purchase.
  bonus_bps INTEGER NOT NULL CHECK (bonus_bps > 0),
  bonus_cents INTEGER NOT NULL CHECK (bonus_cents > 0),
  maturity_cents INTEGER NOT NULL CHECK (maturity_cents = principal_cents + bonus_cents),
  status TEXT NOT NULL CHECK (status IN ('active', 'redeemed', 'cancelled')),
  -- Device-generated idempotency key so a double tap or retry creates at most one Time Vault.
  client_id TEXT UNIQUE,
  -- Always the signed-in actor (the parent's id during View as kid preview, ADR 0022).
  created_by INTEGER NOT NULL REFERENCES users (id),
  created_at INTEGER NOT NULL,
  -- Exact UTC epoch second when the CD matures (created_at + duration_days * 86400).
  matures_at INTEGER NOT NULL CHECK (matures_at > created_at),
  resolved_at INTEGER,
  resolved_by INTEGER REFERENCES users (id)
);

-- Fast per-kid lookups of active CDs (soonest maturity first) and Insights summaries (ADR 0002).
CREATE INDEX investments_kid_status_matures
  ON investments (kid_id, status, matures_at ASC);
