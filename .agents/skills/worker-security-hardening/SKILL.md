---
name: worker-security-hardening
description: >-
  Security and correctness guardrails for the Cloudflare Worker API, auth/sessions,
  money/ledger routes, static security headers, external fetches, and Gemini tool calling.
  Use when modifying src/worker/**, public/_headers, wrangler.toml, or auth/chat/money logic.
---

# Worker Security & Correctness Hardening

Apply these guardrails whenever adding or modifying Worker endpoints, headers, auth flows, ledger/savings writes, chat tooling, or outbound fetches.

## 1. Security & Cache Headers

- **Dual enforcement:** Because `run_worker_first` only routes `/api/*` to the Worker, keep security headers (`Content-Security-Policy`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy`, `Permissions-Policy`, `Strict-Transport-Security`) synchronized in both `src/worker/middleware.ts` and `public/_headers`.
- **Cache discipline:**
  - Never send `immutable` on unversioned or user-mutable resources. Unversioned avatar/user responses must use `private, no-store`; only `?v=<version>` URLs may use `private, max-age=..., immutable`.
  - Keep `/assets/*` hashed Vite files `public, max-age=31536000, immutable` and `/sw.js` `public, max-age=0, must-revalidate` in `public/_headers`.
- **Auth & cookie hygiene:** Preserve `__Host-session` cookie attributes (`HttpOnly`, `Secure`, `SameSite=Strict`, `Path=/`) and fail closed on 401 by wiping client caches (`clearLocalSessionData`).

## 2. Role & Tenant Isolation

- **Kid scoping (ADR 0003):** Every kid-facing query and mutation must filter by `actor.id` from the verified session (`requireKid`), never from a request parameter or body field.
- **Parent preview:** Preview routes live strictly under `/api/admin/kids/:id/...` behind `requireParent` and record the parent's `actor_id` for auditability.
- **Input bounds:** Validate lengths, numeric integer ranges (money in whole cents, never floats), enums, and date formats before hitting D1.

## 3. Atomic Money, Ledger & State Transitions

- **Append-only ledgers:** Never `UPDATE` or `DELETE` rows in `point_ledger` or `savings_ledger`.
- **Atomic SQL guards:** Enforce balance sufficiency, status transitions, and idempotency inside the SQL `WHERE` clause and `db.batch([...])` (for example `WHERE id = ? AND balance_cents >= ?`, `WHERE id = ? AND status = 'pending'`, or `NOT EXISTS (...)`) rather than reading in JS and writing in a second query.
- **Idempotency keys:** Preserve unique constraints (`client_id` on submissions, `(type, ref_type, ref_id)` on `point_ledger`) so retried requests cannot double-pay or double-charge.

## 4. Outbound Fetches & LLM Tool Calls

- **Timeouts & redirect validation:** Every outbound `fetch` (GitHub releases, FCM, Gemini) must set an explicit timeout (`AbortSignal.timeout(...)`). When following redirects (e.g., Android APK downloads), disable automatic redirects (`redirect: 'manual'`), cap redirect hops, and validate every redirect host against a strict allowlist.
- **Chat / Gemini safety:** Bound conversation history size, cap tool-calling rounds and total tool calls per turn, keep the assistant strictly read-only, and never trust LLM-supplied arguments without server-side validation and kid/parent scoping.

## Verification

1. Add or update unit/integration tests covering unauthorized access, cross-kid isolation, invalid inputs, and failure/timeout paths.
2. Run `npm run check` (`typecheck`, `lint`, `format:check`, `check:migrations`, `check:docs`, and Vitest).
