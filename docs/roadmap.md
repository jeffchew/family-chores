# Roadmap

Status: **Archived v1 delivery record (2026-12-08).** All v1 phases (0–7) are complete. Active backlog, bug reports, and enhancements are now tracked in [GitHub Issues](https://github.com/jeffchew/family-chores/issues). See [spec.md](spec.md) and [architecture.md](architecture.md).

## Phases

| Phase | Deliverable | Exit checkpoint | Status |
|---|---|---|---|
| 0. Decisions and spikes | Spec, architecture, ADRs. Spikes: email delivery to 4 inboxes, Workers Builds token and migrations, preview isolation, Carbon alpha render. | Owner signs off on docs. Spike results recorded in ADRs. | Done 2026-11-23. Workers Builds spikes moved to Phase 1. |
| 1. Skeleton | Wrangler config, Worker with Static Assets, D1 production and staging, migrations, Carbon shell, PWA manifest, quality gates (commitlint, Husky hooks, ESLint, Prettier, Stylelint, markdownlint, secrets scan, migration check), light CI, Workers Builds. | Deployed to `chores.example.com`. CI green. Installable. A PR preview does not touch production data. A non-conforming commit message is rejected locally and in CI. | Done 2026-11-24, install confirmed in Chrome |
| 2. Auth and authorization harness | Users, sessions, email-code sign-in, role middleware, device list and revoke, auto-generated authorization matrix test. | Matrix green. Rate limits work. A kid cannot read the sibling's data. | Done 2026-11-26, real sign-in confirmed on production. Sibling isolation has no data to test yet, so it is covered by the role guards and re-checked in Phase 3 when kid data exists |
| 3. Chores | Templates, assignments, recurrence engine, occurrences, caps, chore builder UI. | Recurrence tests pass (DST, month end, Monday week). Generation is idempotent. Cap logic tested. | Done 2026-11-27. Sibling isolation is now tested with real kid data (`tests/meChores.test.ts`) |
| 4. Approvals and ledger | Kid submissions, parent queue, approve and reject with comments, ledger, history views. | Ledger invariant property test passes. Double-approval test passes. | Closed 2026-11-29 by owner decision: ledger, "I did it", and the Home screens (ADRs 0016 to 0018: parents approve and reject, kids get a paged 30-day history) are built. The history views, parent ledger screen and exit tests (ledger property test, double-approval test) moved to the backlog. |
| 5. Rewards and adjustments | Rewards CRUD, redemption with reservation, approval, ad-hoc adjustments with mandatory reason. | No double-spend. Adjustment without reason is rejected. Reservation released on refusal. | Done 2026-11-29: the shop (create, edit, archive, kid view, shop switch) and buying (reservation, cancel, approve or refuse on Home, daily limit, [ADR 0019](adr/0019-buying-rewards.md)) are built. Ad-hoc adjustments ([ADR 0020](adr/0020-ad-hoc-adjustments.md)) are built and released. `schema_phase` is 5 (migration 0013). |
| 6. PWA and hardening | Offline read caching, offline kid submission queue, cache wipe on sign-out, budget tests, accessibility pass. | Lighthouse and axe pass. Budget assertions in CI. Queued submission syncs exactly once. | Done 2026-11-29. Built: offline reads, the offline "I did it" queue and budget tests ([ADR 0023](adr/0023-offline-reads-and-queue.md)), and the "new version" toast ([ADR 0027](adr/0027-update-prompt.md)). Audits were run by hand: axe-core in Chrome on the local app (both themes, parent and kid screens and dialogs) and Lighthouse on the live site. Axe found two issues, both fixed: no `h1` on any page, and a profile button name that did not match its visible text. Lighthouse scored Accessibility 100, Best Practices 100 and SEO 83, and the SEO gaps (meta description, `robots.txt`) are fixed. Parent Home now reads balances from the `users.balance_cents` cache: 10 rows instead of 809. Automated Playwright + axe browser tests were added on 2026-12-07 (`e2e/`, CI `e2e` job). Moved to the backlog: the sign-out wipe of the queue (owner decision 2026-11-29). |
| 7. Launch | Seed the real household locally, export and backup script, runbook. | Both parents and both kids use it on their own devices for a week. | Done 2026-12-07: [runbook.md](runbook.md), `scripts/backup-db.js` (`npm run backup`), `scripts/check-usage.js` (`npm run usage`), and `scripts/seed-local.js` (`npm run seed:local`) built; first live production backup verified; owner signed off on the 1-week family soak. |

Rules:

- One phase at a time. Each phase ends with a demo and a review before the next begins.
- Migrations are additive only (see [ADR 0004](adr/0004-deploy-pipeline.md)).
- Any new decision gets an ADR. Any change to behavior updates the spec in the same change.

## Owner requests (v1)

Collected during v1 delivery (starting 2026-11-27). All items below were delivered in v1 except changing a person's role, which is now tracked in [#18](https://github.com/jeffchew/family-chores/issues/18).

| Request | Notes |
|---|---|
| Edit as a kid in "View as kid" | Done ([ADR 0022](adr/0022-view-as-kid-is-full-fidelity.md)): the preview shows exactly what the kid sees and every kid action has a parent-only twin route, including Send money and Cancel on a sent transfer. |
| Buy a reward for an earlier day | Done ([ADR 0022](adr/0022-view-as-kid-is-full-fidelity.md)): the Rewards tab has the Today button and date picker. A pending request can be cancelled (undo). Up to 7 days back. |
| Alphabetical chore list | Done (ADR 0017): the parent list is sorted A to Z on the screen. The API still sends newest first. The kid chores list is sorted A to Z too (2026-11-28). |
| Edit people | Manage people can add people and edit the name and email (built 2026-11-29). Changing the role is still not allowed; moved to [#18](https://github.com/jeffchew/family-chores/issues/18) (check the sign-in and device rules in [ADR 0003](adr/0003-auth-and-authorization.md) before allowing a role change). |
| Profile menu and profile images | Done ([ADR 0025](adr/0025-profile-menu-and-navigation.md), [ADR 0026](adr/0026-profile-images.md)): a profile menu in the header (theme, My settings, Sign out, View as kid), a side menu for parents only (Home, Manage chores, Manage rewards, Manage people, App settings), and a profile image each person can upload and crop to a square, shown beside the balance on Home. |
| Kid-to-kid transfers with a comment | Already in the backlog below. The optional comment is new. Owner confirmed 2026-11-28: Maya and Leo should be able to send money to each other, built as transfer requests. Done (ADR 0021, spec 5.9): a Send money button on the kid's Home. |
| Ad-hoc add or deduct money | Owner confirmed 2026-11-28: a parent can add or take money from a kid at any time. Already in Phase 5 (spec 5.6, reason required). Built in ADR 0020: two icon buttons on parent Home, a dialog with amount, reason and note, limited to available money. |
| Android app for locked-down phones | Done 2026-11-29. Family Link locks Chrome during off hours and the kids still need the chores app. The installed web app locks with Chrome (option A failed), so option B was chosen ([ADR 0024](adr/0024-android-app.md)). The APK builds on GitHub Actions and works on the kids' phones: it installs, works with the phone locked up, and works in airplane mode. See [Android app](android-app.md). |
| Reward sounds | Requested by the kids (2026-11-29). Done: a parent picks a sound for each reward in the reward panel (Coin, Treasure, Fanfare, Celebrate, Random, or none), and it plays when a kid asks to buy it. Kids do not choose. To add a sound, put the mp3 in `public/sounds`, then add a line in `src/web/sounds.ts` and in `REWARD_SOUNDS` in `src/worker/routes/adminRewards.ts`. |
| Push notifications | Done 2026-12-07 ([ADR 0028](adr/0028-push-notifications.md)). The whole family uses the Android APK, so push runs through Firebase Cloud Messaging (Spark free tier) and `@capacitor/push-notifications`, sending from the Worker via FCM HTTP v1. Built, released in Android `v1.1`, and confirmed live by the owner. |
| Automated browser tests (Playwright) | Done 2026-12-07 (`playwright.config.ts`, `e2e/`, `scripts/e2e-server.js`, `npm run test:e2e`, CI `e2e` job on `main` and PRs labelled `e2e`). Runs against the built Worker and an isolated local D1 at desktop (`1280x800`) and mobile (`390x844`) viewports: real email-code sign-in, simultaneous parent + two kid contexts with sibling isolation, offline reads and "I did it" queue sync, and `@axe-core/playwright` checks across screens and dialogs in both dark and light themes. |

### Android app spike

Goal: the kids can open the chores app when Chrome is locked in Family Link. The owner suggested packaging the site as an APK with Capacitor.

What was known when this started (checked 2026-11-29, before the phone test; the result is in the steps below):

- Capacitor shows the site in Android System WebView, a system component, not in the Chrome app. That is why it can work when Chrome is locked. A Trusted Web Activity (Bubblewrap) runs inside Chrome, so it does not help and is ruled out.
- Family Link's screen time lock stops every app except the ones the parent marks as unlimited time apps ([Google help](https://support.google.com/families/answer/7103340)). So the APK would have to be added to that list if the lock is a downtime schedule. If Chrome is blocked as one app, the APK is a different app and is not affected.
- A forum report says a supervised phone refuses to install an APK from a file ("Parent needed"). How the parent allows it is not yet known.
- Publishing on Google Play needs a paid developer account, which breaks the $0 budget. The plan is to send the APK to each phone as a file.

Options:

| Option | Notes |
|---|---|
| A. Do nothing, use the installed PWA | Free and no code. It may run through Chrome, so it may be locked with Chrome. Test this first. |
| B. Capacitor app that opens `https://chores.example.com` (`server.url`) | The site stays on its own address, so the cookie sign-in, the service worker and the offline code built in Phase 6 stay as they are. A web change reaches the phones with no new APK. Needs Android Studio, a signing key, and an install on each phone. Recommended if A fails. |
| C. Capacitor app with the site files inside the APK | Works offline from the first launch, but the app runs on another origin. The cookie sign-in becomes cross-site, so it needs CORS and a different sign-in method, which reopens [ADR 0003](adr/0003-auth-and-authorization.md). Not recommended. |
| D. Trusted Web Activity | Runs in Chrome. Ruled out. |

Steps, in order. Stop when one works:

1. Done 2026-11-29: the owner blocked Chrome in Family Link and the installed app locked up with it. Option A failed.
2. Done 2026-11-29: built option B in `android-app/`, signed by GitHub Actions. The first run passed, and the owner confirmed on Maya's phone that the app installs, still works with the phone locked up, and works in airplane mode.
3. Done: the owner confirmed the app works on the kids' phones.
4. Done: [ADR 0024](adr/0024-android-app.md) written and the `android-app/` folder added.

Things to settle when building:

- Done: `android-app/android/` is generated code and is skipped by Prettier. ESLint and Stylelint have nothing there to check.
- Done: `.gitignore` blocks key file extensions, and the gitleaks job scans history.
- Done: the Capacitor packages are pinned.
- Done: the build and send runbook is in [Android app](android-app.md).

## Backlog (migrated to GitHub Issues)

All remaining backlog items were migrated to [GitHub Issues](https://github.com/jeffchew/family-chores/issues) on 2026-12-08. Do not add new items here; open an issue instead.

| Item | GitHub Issue |
|---|---|
| Phase 4 leftovers (history views, parent ledger screen, exit tests) | [#11](https://github.com/jeffchew/family-chores/issues/11) |
| Stats page with chore and earnings charts | [#12](https://github.com/jeffchew/family-chores/issues/12) |
| Sign-out wipe of the offline submission queue (see also [#4](https://github.com/jeffchew/family-chores/issues/4)) | [#13](https://github.com/jeffchew/family-chores/issues/13) |
| Photo proof attachment on chore submissions | [#14](https://github.com/jeffchew/family-chores/issues/14) |
| Passkeys enrollment | [#15](https://github.com/jeffchew/family-chores/issues/15) |
| Allowance auto-pay | [#16](https://github.com/jeffchew/family-chores/issues/16) |
| Multiple households support | [#17](https://github.com/jeffchew/family-chores/issues/17) |
| Allow changing a person's role in Manage people | [#18](https://github.com/jeffchew/family-chores/issues/18) |
| Every-N-days recurrence cadence | [#19](https://github.com/jeffchew/family-chores/issues/19) |
| GitHub repository templates | [#20](https://github.com/jeffchew/family-chores/issues/20) |
