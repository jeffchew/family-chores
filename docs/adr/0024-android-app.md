# ADR 0024: An Android app is a Capacitor WebView that loads the live site

Status: accepted, 2026-11-29. Follows the owner's test that the installed web app locks up with
Chrome in Family Link (option A of the roadmap's Android app spike failed).

## Context

Family Link blocks Chrome during off hours, and the installed web app runs through Chrome, so the
kids lose the chores app too. The app needs to run outside Chrome. Budget is $0, so Google Play
(paid developer account) is out and the APK goes to each phone as a file.

Three ways to get an app outside Chrome were weighed.

1. **Trusted Web Activity** runs inside Chrome. Ruled out.
2. **Capacitor with the site files inside the APK** works offline from first launch, but the app
   would run on another origin. The `__Host-session` cookie sign-in would become cross-site and
   [ADR 0003](0003-auth-and-authorization.md) would have to be reopened.
3. **Capacitor with `server.url`** opens `https://chores.example.com` in Android System WebView, a
   system component and not the Chrome app. The origin does not change.

## Decision

- **Option 3.** `android-app/` holds a Capacitor 8.6.3 project whose WebView loads the live site.
  Sign-in, the service worker and the Phase 6 offline code ([ADR 0023](0023-offline-reads-and-queue.md))
  stay as they are. A web change reaches the phones with no new APK. A new APK is needed only for
  a native change: icon, name or version.
- **`android-app/` has its own `package.json` and lockfile.** Capacitor is not a root dependency,
  so the root `npm audit`, lint and typecheck do not see it. Versions are pinned exactly.
- **The generated `android/` folder is committed**, so the icon, colours and `versionCode` can be
  edited. Capacitor's own `.gitignore` inside it skips build output. ESLint has nothing to lint
  there, and Prettier skips the folder through `.prettierignore`.
- **`server.errorPath` shows `www/error.html`** when the first launch has no signal. After one good
  load the site's service worker covers offline use.
- **The APK is built and signed by GitHub Actions**, by hand (`workflow_dispatch`), because the
  owner's Mac has no JDK or Android SDK. The signed APK is a downloadable artifact.
- **The signing key is a PKCS12 keystore made with `openssl` and stored only in GitHub secrets**
  (`ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS`). `.gitignore`
  blocks key file extensions, and the gitleaks job scans history. The key must stay the same for
  every build, because Android only installs an update over an app signed with the same key. A
  copy is kept by the owner outside the repo.
- **Commit scope:** changes use `ci` for the workflow and `pwa` for the app, so
  `commitlint.config.js` is unchanged.

## Consequences

- Each phone gets the APK as a file. This worked on Maya's supervised phone on 2026-11-29: the
  app installed, still worked with the phone locked up, and worked in airplane mode. Leo's phone,
  and how the parent allowed the install, are not recorded. See [Android app](../android-app.md).
- The APK is not on Google Play, so there are no automatic updates. Only native changes need a new
  file.
