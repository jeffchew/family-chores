-- Additive performance indexes for hot polling endpoints, reservation sums, and covering ledger
-- totals (ADR 0002, ADR 0004). Eliminates lifetime per-kid scans on chore_occurrences,
-- chore_submissions, reward_redemptions, transfers, bonus_requests, and investments, and makes
-- balance/savings SUM(delta_cents) recomputations index-only covering scans.

-- chore_occurrences: open expiration, current-list queries, day lookback, and expired pruning.
CREATE INDEX IF NOT EXISTS chore_occurrences_kid_status_due
  ON chore_occurrences (kid_id, status, due_on);
CREATE INDEX IF NOT EXISTS chore_occurrences_kid_period
  ON chore_occurrences (kid_id, period_key);
CREATE INDEX IF NOT EXISTS chore_occurrences_expired_due
  ON chore_occurrences (due_on)
  WHERE status = 'expired';

-- chore_assignments: template lookups in updateChore / archiveChore.
CREATE INDEX IF NOT EXISTS chore_assignments_template
  ON chore_assignments (template_id, kid_id, archived);

-- chore_submissions: pending calendar marks and 30-day Home decisions.
-- Including `status` in the index key guarantees SQLite prefers the 2-column match over 1-column
-- `(kid_id, ...)` indexes without needing ANALYZE statistics.
CREATE INDEX IF NOT EXISTS chore_submissions_kid_pending
  ON chore_submissions (kid_id, status, occurrence_id)
  WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS chore_submissions_kid_reviewed
  ON chore_submissions (kid_id, reviewed_at DESC);

-- reward_redemptions: reserved balance sums, daily shop state, and 30-day Home decisions.
CREATE INDEX IF NOT EXISTS reward_redemptions_kid_pending
  ON reward_redemptions (kid_id, status, cost_cents_snapshot, requested_on)
  WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS reward_redemptions_kid_reviewed
  ON reward_redemptions (kid_id, reviewed_at DESC);
CREATE INDEX IF NOT EXISTS reward_redemptions_kid_day_status
  ON reward_redemptions (kid_id, requested_on, status);

-- transfers: reserved balance sums and 30-day Home decisions (sent & received).
CREATE INDEX IF NOT EXISTS transfers_from_pending
  ON transfers (from_kid_id, status, amount_cents)
  WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS transfers_from_reviewed
  ON transfers (from_kid_id, reviewed_at DESC);
CREATE INDEX IF NOT EXISTS transfers_to_reviewed
  ON transfers (to_kid_id, reviewed_at DESC);

-- bonus_requests: pending lookups and 30-day Home decisions.
CREATE INDEX IF NOT EXISTS bonus_requests_kid_pending
  ON bonus_requests (kid_id, status)
  WHERE status = 'pending';
CREATE INDEX IF NOT EXISTS bonus_requests_kid_reviewed
  ON bonus_requests (kid_id, reviewed_at DESC);

-- investments: active principal totals across kids on Parent Home and Chat context.
CREATE INDEX IF NOT EXISTS investments_active_kid
  ON investments (kid_id, principal_cents)
  WHERE status = 'active';

-- Covering indexes for atomic SUM(delta_cents) balance recomputations on every money write.
CREATE INDEX IF NOT EXISTS point_ledger_kid_delta
  ON point_ledger (kid_id, delta_cents);
CREATE INDEX IF NOT EXISTS savings_ledger_kid_delta
  ON savings_ledger (kid_id, delta_cents);
