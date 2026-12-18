# ADR 0023: Offline reads and the "I did it" queue live in the app

Status: accepted, 2026-11-29. Carries out section 6 of the [spec](../spec.md) and section 7 of
the [architecture](../architecture.md), which planned a service-worker cache and a wipe of every
cache on sign-out.

## Context

Phase 6 makes the app usable with no signal: open it, see what was last seen, and tap "I did it"
without losing the tap. Two questions had more than one answer.

1. **Where do saved answers live?** The architecture planned a Workbox runtime cache for API GETs.
   The session cookie is HttpOnly, so a service worker cannot tell whose response it is holding. On
   a shared family phone, a cache it cannot key by person could show one kid's money to another.
2. **What happens to a saved tap when the person signs out?**

## Decision

- **Saved answers are kept by the app, not the service worker.** `src/web/offlineReads.ts` wraps
  every API GET: ask the Worker, save the answer, and when the Worker cannot be reached (a failed
  fetch, or a 5xx) hand back the last saved answer. Copies are filed under the signed-in user's id,
  so another person never gets them. `/api/me` has one key of its own, because the app has to open
  before it knows who is signed in. A 403, 404 or other real refusal is never replaced by a copy.
- **The app shell is still precached by the existing VitePWA `autoUpdate` setup.** No
  `runtimeCaching` is added, and `/api/*` stays out of the navigate fallback.
- **The queue is IndexedDB, only for a kid's own "I did it".** `src/web/offlineQueue.ts` holds the
  replay rules and `offlineStore.ts` the IndexedDB store. Each tap has a `clientId` made on the
  device. Taps are sent in order when the connection returns. The Worker already applies a
  `clientId` once ([spec 5.5](../spec.md)), so a resend after a lost answer is harmless. A 409
  (`cap_reached`, `not_open`) or 404 is a real answer: the entry is dropped and the kid sees "not
  recorded: limit reached". No answer or a 5xx keeps the entry and stops, so order holds.
- **Never queued:** anything that moves points (approvals, buying, transfers, adjustments), and the
  parent preview's submit route. These stay online only.
- **Sign-out wipes the saved answers, not the queue.** `clearReads()` runs on sign-out and when
  `/api/me` answers 401. An unsent tap stays with its user id and is sent after that same kid signs
  in again, so signing out never loses a tap. It is never sent as anyone else.
  This is a smaller wipe than the spec's "all caches and the queue". The spec is updated to match.
- **API JSON responses carry `Cache-Control: no-store` (updated in issue #5).** Originally no
  `Cache-Control` header was set because the app's own IndexedDB store holds offline reads under
  the user id. As defense-in-depth against browser/proxy HTTP caching of signed-in JSON, the Worker
  now sets `Cache-Control: no-store` and `X-Content-Type-Options: nosniff` on API JSON responses
  while keeping explicit `private, max-age=31536000, immutable` caching on versioned avatar images.

## What was not done

- A sign-out wipe of the queue and a service-worker-level wipe (planned slice 2).
- A "new version ready" toast (planned slice 4). Built later: see [ADR 0027](0027-update-prompt.md).
- Axe, Lighthouse and Playwright runs in CI (planned slice 6).

## Consequences

- Screens opened offline show the last saved answer with an "offline" notice. Their numbers can be
  stale, and the notice says so.
- A kid's balance on a stale screen does not include the queued tap. The tap shows as "Waiting to
  send".
- The tests in `tests/offlineQueue.test.ts` run the real replay code against the real API: a tap
  syncs exactly once, order is kept, and an over-cap tap is reported.
- `tests/budget.test.ts` adds the Phase 6 budget checks (rows read and written, and
  `EXPLAIN QUERY PLAN`).
