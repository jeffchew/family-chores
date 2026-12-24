---
name: d1-worker-performance
description: >-
  D1 SQLite indexing, query batching, row-read budgets, Worker CPU performance, and cross-platform
  Wrangler D1 CLI guardrails. Use when editing migrations/*.sql, src/worker/repositories/**,
  src/worker/routes/**, src/worker/middleware.ts, src/worker/recurrence.ts, src/worker/savings.ts,
  or D1 scripts under scripts/*.js.
---

# D1 & Worker Performance Guardrails

Apply these rules whenever adding migrations, writing SQL queries, or editing hot Worker request paths so D1 query counts, row reads, and Worker CPU stay flat as household history grows.

## 1. D1 Query Batching & Budget Discipline

- **Eliminate N+1 loops:** Never run per-kid or per-item `await db.prepare(...).all()` inside a loop. Consolidate independent reads into a single `db.batch([...])` so query round-trips stay constant regardless of kid or chore count.
- **Avoid redundant work on mutations:** Do not call `refreshKidOccurrences` on mutation endpoints (such as chore submission) that act on an already-known occurrence ID.
- **Avoid redundant session writes:** In `requireSession`, only call `touchSession` when `lastSeenAt` is older than `TOUCH_GAP_SECONDS`; repeated reads within the window must write `0` rows.
- **Bound table growth:** Prune old ephemeral/expired rows (such as unsubmitted expired occurrences older than 60 days) in hourly `waitUntil` maintenance—never touch append-only ledgers.

## 2. SQLite Index & Query Plan Rules

- **Avoid `OR` index-scan traps:** Never write `WHERE kid_id = ? AND (status = 'pending' OR reviewed_at >= ?)` on growing tables. SQLite falls back to scanning every row for that kid. Split into direct `UNION ALL` branches (selecting columns directly without an extra CTE self-join) so each branch uses its own index.
- **Partial index column ordering:** D1 does not rely on `ANALYZE` statistics. When adding a partial index alongside another `(kid_id, ...)` index, include the equality column in the key—e.g., `(kid_id, status, ...) WHERE status = 'pending'`—so SQLite scores a 2-column match instead of tying on `(kid_id)` and picking the wrong index.
- **Covering indexes for aggregates:** Prefer covering indexes such as `(kid_id, delta_cents)` for `SUM(delta_cents)` queries on ledger tables.
- **Additive migrations only:** Never `DROP` or `RENAME` tables/columns, and never `UPDATE`/`DELETE` `point_ledger` or `savings_ledger`. Avoid adding `CREATE UNIQUE INDEX` to legacy tables that may already contain duplicate rows in production; use a regular index plus a SQL `NOT EXISTS` guard on writes.

## 3. Worker CPU & Concurrency

- **Cache `Intl.DateTimeFormat`:** Never instantiate `new Intl.DateTimeFormat(...)` inside request handlers or per-row loops. Cache instances at module scope (singleton for `America/New_York`, or a `Map<string, Intl.DateTimeFormat>` keyed by timezone).
- **Parallel independent async work:** Execute independent tool calls (such as multi-tool Gemini turns) and independent I/O with `Promise.all` instead of sequential `await`.

## 4. Cross-Platform Wrangler & D1 CLI Scripts

- **Direct Node entrypoint invocation:** In `scripts/*.js` and CI workflows, avoid invoking `npx wrangler` with `shell: true` (Windows `cmd.exe` mangles SQL quoting). Resolve `node_modules/wrangler/bin/wrangler.js` and run it with `process.execPath` and `shell: false`.
- **D1 `--command` vs `--file`:** Use `--command "<SQL>" --json` for read-only `SELECT` verification queries so both local and remote D1 return JSON result rows; use `--file <tmpFile.sql>` for multi-statement bulk imports or resets.

## Verification

1. For any new or changed hot-path query, add or update query-count, row-read, and `EXPLAIN QUERY PLAN` assertions in `tests/budget.test.ts` to prove SQLite uses the expected index (`SEARCH ... USING ... INDEX ...`, no unexpected full-table or unbounded kid scans).
2. Run `npm run check` (verifies `check:migrations` and all Vitest suites including `tests/budget.test.ts`).
