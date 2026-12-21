-- Additive only (ADR 0004). Partial index for a kid's recent resolved goals ordered newest first
-- (ADR 0041), eliminating the temporary B-tree sort on `ORDER BY resolved_at DESC, id DESC`.
CREATE INDEX savings_goals_kid_resolved
  ON savings_goals (kid_id, resolved_at DESC, id DESC)
  WHERE status <> 'active';
