-- Additive only (ADR 0004). Proves the migration pipeline and the DB binding.
--
-- app_meta is a small key/value table for app-level facts that are not user data.
-- Today it holds one row, schema_phase, which /api/health reads to show that the Worker can
-- reach the database and that migrations ran.
CREATE TABLE app_meta (
  -- Name of the fact, for example 'schema_phase'.
  key TEXT PRIMARY KEY,
  -- The fact's value. Always stored as text.
  value TEXT NOT NULL
);

-- Seed row. Later phases may update this value as the schema grows.
INSERT INTO app_meta (key, value) VALUES ('schema_phase', '1');
