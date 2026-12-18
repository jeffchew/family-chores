# ADR 0002: Cloudflare Workers + D1 on free tiers

Status: **Accepted** (limits to be re-checked before launch).

## Context

The app must cost $0 per month with no surprise overages. The owner already has a free Cloudflare account, and `example.com` DNS is hosted on Cloudflare.

## Decision

Run everything on Cloudflare free tiers: one Worker with Static Assets for the SPA and the Hono API, one D1 database for production, and one D1 database for staging and previews. Serve at `chores.example.com`. No external services unless a spike proves a gap.

## Verified limits (Cloudflare docs)

| Resource | Free limit |
|---|---|
| Worker requests | 100,000/day |
| Worker CPU | 10 ms per request |
| Subrequests | 50 per request |
| Cron triggers | 5 per account |
| Static asset files | 20,000 per Worker |
| D1 rows read | 5M/day |
| D1 rows written | 100k/day |
| D1 size | 500 MB per database, 5 GB per account |
| D1 databases | 10 |
| D1 queries per invocation | 50 (a `batch()` counts as 1) |
| D1 Time Travel | 7 days |
| Workers Builds | 3,000 build minutes/month, 1 concurrent build |

Over the daily D1 limits on the free plan, queries return errors until 00:00 UTC. There is no overage billing unless the account is upgraded.

D1 counts rows **scanned**, not returned, and each index adds a written row. Queries must be index-driven.

## Why this

- Expected load is about 4 users and a few hundred requests a day, well under 1% of each cap.
- A single Worker gives one origin, so no CORS and simple cookies.
- No second vendor means fewer accounts, fewer free-tier terms to track, and no extra data processors holding children's data.

## Consequences

- Hashing must be cheap (HMAC), not slow password hashing.
- Writes use `db.batch()` and a budget of about 6 queries per request.
- CI asserts `rows_read` and `rows_written` per endpoint and rejects table scans on large tables.
- Never upgrade the plan to fix a limit. Fix the query or the design.
- Backups: Time Travel for 7 days, plus a manual `wrangler d1 export` in the runbook.
