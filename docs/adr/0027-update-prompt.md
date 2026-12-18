# ADR 0027: A new version waits for the person to tap Update

Status: accepted, 2026-11-29. Carries out the "Updates" line of section 7 of the
[architecture](../architecture.md) and the slice that [ADR 0023](0023-offline-reads-and-queue.md)
left out.

## Context

The app is a PWA, so a service worker keeps the files of one build on the device. The build used
`registerType: 'autoUpdate'`, which downloads a new build in the background but only switches to it
when every tab of the app is closed. On a phone with the installed app that can take days. After a
deploy the owner saw the old screen, with no sign that a new one existed, and had to clear the
browser cache by hand.

## Decision

- **`registerType` is `prompt`** in `vite.config.ts`. The new build still downloads in the
  background, but it waits.
- **`src/web/UpdatePrompt.tsx` shows a toast** ("A new version is ready", with an Update button)
  when a new build is waiting. Update tells the waiting service worker to take over
  (`skipWaiting`) and reloads the page. The toast sits at the bottom of the screen on every page,
  including sign-in. Closing it hides it until the next visit.
- **The app asks for a newer build every hour while visible, and whenever it returns to the
  foreground or comes back online** (throttled to at most once a minute), so an app left open for
  days or frozen in the background on a phone still hears about a deploy. A fresh page load also
  checks.
- **Nothing is lost by updating.** Saved answers and the "I did it" queue live in IndexedDB, not in
  the service worker's cache ([ADR 0023](0023-offline-reads-and-queue.md)), so a reload keeps them.
- **The Android app needs nothing extra.** It is a WebView on the live site
  ([ADR 0024](0024-android-app.md)), so it gets the same toast.

## Consequences

- A person who ignores the toast stays on the old build. Old and new builds talk to the same
  Worker, and migrations are additive ([ADR 0004](0004-deploy-pipeline.md)), so an old build keeps
  working until it is updated.
- The toast cannot show until the new build has fully downloaded, so it never offers a half-ready
  update.
- It is not covered by an automated test. A service worker update needs a real browser and two
  builds. The browser tests planned for Phase 6 (Playwright) are the place for it.
