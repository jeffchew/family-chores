# ADR 0028: Push notifications via Firebase Cloud Messaging in the Android APK

Status: accepted, 2026-12-04.

## Context

The whole household uses the Capacitor Android APK ([ADR 0024](0024-android-app.md)) rather than a
browser-installed PWA. Android System WebView does not support the browser `PushManager` / Web Push
API, so standard Web Push would not reach any family member's phone.

Both parents and kids want timely notifications: parents want to know when a chore, reward request
or transfer is waiting (or when an instant transfer happens), and kids want to know when a parent
approves or refuses a request, adjusts their balance or when a sibling sends them money.

The budget remains $0/month ([ADR 0002](0002-hosting-and-budget.md)), and the Worker must stay
inside the Cloudflare Workers Free limits (10 ms CPU per request, 50 D1 queries per invocation).

## Decision

- **Native FCM in the Capacitor APK only.** Add `@capacitor/push-notifications` (pinned to the
  Capacitor 8 line, `8.1.3`) to `android-app/package.json`. Web Push is not built because nobody in
  the household uses a browser PWA. In a regular browser, push registration quietly no-ops.
- **Keep Capacitor out of the root `package.json`.** Consistent with [ADR 0024](0024-android-app.md),
  `src/web/push.ts` reads the native bridge injected into the WebView
  (`window.Capacitor.Plugins.PushNotifications`) instead of adding Capacitor packages to the root
  web build.
- **Firebase Spark (no-cost) plan + FCM HTTP v1.** Firebase Cloud Messaging is free with no billing
  account. The Worker sends directly to the FCM HTTP v1 endpoint using Web Crypto (`RS256` JWT
  exchanged for a 1-hour Google OAuth2 access token cached in Worker memory), with zero new npm
  dependencies.
- **Secrets stay out of git.**
  - `google-services.json` is stored as a base64 GitHub Actions secret
    (`GOOGLE_SERVICES_JSON_BASE64`) and decoded into `android-app/android/app/google-services.json`
    during the manual `.github/workflows/android-apk.yml` build, matching the keystore pattern in
    [ADR 0024](0024-android-app.md).
  - The Firebase service account JSON is stored as one Cloudflare Worker secret
    (`FCM_SERVICE_ACCOUNT_JSON`). When unset (local dev or tests), the Worker uses a no-op sender.
- **Token table tied to sessions (`migrations/0018_push_tokens.sql`).** `push_tokens` stores
  `(token PRIMARY KEY, user_id, session_hash, updated_at)`.
  - Upserting on `token` reassigns the device to whoever just signed in, so a shared phone never
    delivers the previous person's notifications.
  - Looking up tokens joins `sessions` and `users` (`revoked_at IS NULL`, unexpired, `active = 1`),
    so revoking a device or deactivating a user stops pushes at once.
  - `PUT /api/me/push-token` saves the device's token for the current session;
    `DELETE /api/me/push-token` removes it. `POST /api/me/logout` also deletes tokens for that
    session.
  - If FCM answers HTTP 404 / `UNREGISTERED` (or `INVALID_ARGUMENT` for a dead registration token),
    the Worker deletes that token automatically.
- **Best-effort background delivery.** All pushes run inside `executionCtx.waitUntil(...)` after
  the primary database write succeeds, so a push error never delays or fails an API call.
  Idempotent replays (`replay: true`) never send duplicate notifications.
- **Events and recipients:**
  - **To active parents** (excluding the acting parent when using "View as kid"):
    - Kid submits a chore.
    - Kid requests a reward.
    - Kid requests a transfer (pending approval), or completes an auto-approved transfer.
  - **To the kid:**
    - Parent approves or refuses a chore submission.
    - Parent approves or refuses a reward request.
    - Parent approves or refuses a transfer (approval notifies both sender and recipient; refusal
      notifies the sender only, preserving sibling privacy).
    - Parent adds or deducts money (ad-hoc adjustment).
    - Sibling sends money and it is auto-approved (notifies the recipient).
- **Permission and settings UX.** When the APK opens after sign-in, the app requests Android
  notification permission right away, creates a high-importance default channel
  (`family_chores_default`), and registers the FCM token unless the user switched notifications off
  in **My settings**. Tapping a notification opens Home and refreshes the screen.

## Consequences

- Adding `@capacitor/push-notifications` is a native change, so all four phones need a one-time APK
  update (`versionCode` raised from 1 to 2). Future changes to notification wording, events or
  settings UI still ship through the web deploy with no new APK.
- Browser-only sessions (desktop or phone browser) do not receive push notifications; they continue
  to poll on Home and refresh when reopened.
- A parent who revokes a kid's device stops pushes to that phone immediately without needing the
  phone to call `DELETE /api/me/push-token`.
- One extra D1 query (or batch) runs in `waitUntil` on mutating actions to fetch tokens and event
  details, staying well inside the free-tier 50-query and 10 ms CPU limits.
