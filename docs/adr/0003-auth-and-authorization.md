# ADR 0003: Server-enforced authorization and sibling isolation

Status: **Accepted.**

## Context

Kids must see only their own assignments, balance, history, and redemptions. Parents see everything. Hiding screens in the UI is not a security boundary.

## Decision

Enforce isolation on the server, in layers:

1. **The actor comes only from the session.** Kid routes live under `/api/me/*`. The server injects the actor ID. Kid-facing routes never accept a `kid_id`.
2. **Typed repository layer.** Data access functions take an `Actor` and append `WHERE kid_id = actor.id` themselves. A lint rule forbids raw `db.prepare` outside the repository layer, so a new query cannot skip the filter by accident.
3. **Role middleware.** `requireRole('parent')` guards `/api/admin/*`.
4. **404, not 403,** when a kid asks for a sibling's resource, so existence is not revealed.
5. **CSRF defenses.** `SameSite=Strict` cookies, `Origin` checks on mutations, and idempotency keys on money-affecting requests.
6. **Authorization matrix test.** Routes are enumerated from the router. Each is exercised as anonymous, kid A, kid B, and parent, against own and sibling resources. A route with no matrix entry fails CI.

## Consequences

- Adding a route forces a matrix entry, which makes isolation a property of the build rather than of reviewer attention.
- Slightly more boilerplate in the data layer. Accepted for the safety.
- Sessions are opaque random tokens stored hashed, so they can be revoked from the parent device list.
- Any shared-data feature (for example kid-to-kid transfers, built in [ADR 0021](0021-kid-to-kid-transfers.md)) must expose only the minimum, such as the other kid's display name and never their balance or history.

## Amendment: Browser and API security headers

Because Cloudflare Workers Static Assets serve the HTML shell and Vite assets directly (bypassing the Worker, which only handles `/api/*`), browser security headers are enforced in two layers:

- **App shell and static assets (`public/_headers`):** Serves `Content-Security-Policy` (`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; media-src 'self'; connect-src 'self'; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'`), `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=()`, and `Strict-Transport-Security: max-age=31536000; includeSubDomains`. `style-src 'unsafe-inline'` is retained for Carbon web components and ECharts inline styles; `img-src data: blob:` supports avatar cropping and inline SVG charts.
- **API responses (`src/worker/middleware.ts` and `src/worker/index.ts`):** `setApiSecurityHeaders` (mounted ahead of all `/api/*` routes including `/api/health`) and the 500 error handler emit `Content-Security-Policy: default-src 'none'; frame-ancestors 'none'`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=()`, `Strict-Transport-Security: max-age=31536000; includeSubDomains`, and `Cache-Control: no-store` on JSON responses while preserving explicit caching on binary endpoints (avatars and APK downloads).
