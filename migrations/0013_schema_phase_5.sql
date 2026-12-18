-- Additive only (ADR 0004). Marks the schema as Phase 5 complete: rewards (0005, 0006), buying
-- with reservations (0011) and ad-hoc adjustments (0012) are all in place.
-- Why: /api/health reports this marker so a deploy can be checked at a glance. It was left at 3
-- on purpose while Phase 5 was being built (ADR 0010, 0019, 0020). The owner closed Phase 5 on
-- 2026-11-29, so it moves to 5 now. The marker follows the highest phase whose schema is
-- delivered. Phase 4's ledger and submission tables came earlier (0003, 0007); its open work is
-- history screens only, which need no schema.
UPDATE app_meta SET value = '5' WHERE key = 'schema_phase';
