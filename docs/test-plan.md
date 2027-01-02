# Test plan

Status: **Complete** (phases A to F, 2026-12-19). A staged plan to measure and close the largest test gaps. It builds on the levels in [architecture.md section 9](architecture.md#9-testing-and-verification). Each step is small enough for one pull request and ends with `npm run check` green. The follow-up work that is left is tracked as GitHub issues, not here.

## Where we are

- 62 Vitest files run inside the real Workers runtime (workerd) against a local D1 built from the real migrations (covering `src/worker` at 95.3% lines and browser-free logic modules in `tests/web/`). Four of them cover savings goals ([ADR 0041](adr/0041-savings-goals-and-forecast.md)). `tests/goals.test.ts` (29 tests) covers amount and reward goals, completing and cancelling, sibling isolation, the parent "View as kid" routes, and the no-ledger-write invariant. `tests/goalPlanner.test.ts` (53 tests) pins the forecast to the cent and checks that the Worker and web copies of the planner give the same answers and are the same code. `tests/goalNudge.test.ts` (28 tests) covers the weekly Home card states and routes. `tests/goalInsights.test.ts` (8 tests) covers the parent goal card. The goal routes are also in the generated authorization matrix, because that test reads the route table, and `tests/ledgerInvariants.test.ts` runs one goal action (set, read, edit, complete or cancel, as the kid or the parent) after every random money step and checks that no ledger row or cached balance changed.
- 51 more Vitest files render the React views, modals, app shell, and browser bridges in happy-dom as a second Vitest project (Phase E and issue #43, [ADR 0039](adr/0039-browser-ui-tests.md)), bringing the Vitest suite to 113 files and 3,845 tests (zero `it.fails`). Every file in `src/web/` (79 files) is now covered (93.5% lines, 88.7% branches, zero files at 0%). `npm run test:mutation` checks how well the UI suite catches changes to core money, savings, goals, and Home views ([ADR 0040](adr/0040-mutation-testing-ui.md)).
- 11 Playwright spec files cover sign-in, the family flow, offline queue, PWA recovery, achievements, the assistant, parent adjustments, Savings and Time Vaults, savings goals (`e2e/goals.spec.ts`), demo mode, and axe accessibility, on desktop and mobile viewports.
- Strong: ledger, rewards, redemptions, transfers, recurrence, authorization matrix, sessions, push, and all React views and dialogs.
- Measured: `npm run test:coverage` reports coverage with the Istanbul provider (overall 2026-12-24: 94.4% lines, 91.8% statements, 90.3% functions, 85.1% branches). The original baseline is recorded under Phase A.

## Principles

- Follow the pattern already used by `tests/offlineQueue.test.ts`: keep browser-type-free logic in plain functions, inject the browser parts (storage, clock, `fetch`, `AudioContext`), and test the logic in workerd. Do not add a DOM test runner until a step below needs one.
- Prefer testing through the real API and real D1 over mocks, as the existing suites do.
- Assert behavior and money values, not copy or markup. UI copy changes should not break unit tests.
- Every step names its exit check. A step is done when that check passes and `npm run check` is green.
- Follow the [feature-test-updates](../.agents/skills/feature-test-updates/SKILL.md) guardrails for any new or changed behavior.

## Phase A: Measure (do first)

| Step | Work | Exit check |
|---|---|---|
| A1 | Add a `test:coverage` script and a coverage reporter to `vitest.config.ts`. Use the Istanbul provider, because the V8 provider does not run in the workerd pool. Confirm this against the installed `@cloudflare/vitest-plugin` version before committing. Write reports to a git-ignored `coverage/` folder. | `npm run test:coverage` prints a per-file table and exits 0. |
| A2 | Record the baseline in this file (statements, branches, functions, lines for `src/worker` and for the `src/web` modules the suites import). List the 15 lowest-covered worker files. | The baseline table below is filled in. |
| A3 | Run coverage in CI as a report only (job summary or artifact). Do not fail the build yet. | CI shows the numbers on a pull request. |

A1 is done. Istanbul runs in the workerd pool with `@cloudflare/vitest-plugin` 1.10.3 and Vitest 4.1.12, and `npm run test:coverage` exits 0. A2 is done: the baseline is below. A3 is in place: the `check` job in `.github/workflows/ci.yml` runs coverage after `npm run check` as a report-only step (`continue-on-error`) and writes the per-file table to the run's Summary page. Phase F later made that step enforcing. The exit check, numbers visible in CI, is confirmed on the first run after the change reaches GitHub.

Baseline (recorded 2026-12-19, 46 files and 1,306 tests, Node 24.24.0):

| Area | Files | Statements | Branches | Functions | Lines |
|---|---|---|---|---|---|
| `src/worker` | 60 | 89.4% | 77.7% | 89.0% | 93.3% |
| `src/web` modules the suites import | 10 | 73.3% | 63.3% | 70.7% | 75.6% |
| `src/web` not imported by any test | 61 | 0% | 0% | 0% | 0% |

The 61 web files with no coverage are the 40 files in `views/` plus 21 other modules: `App.tsx`, `AppErrorBoundary.tsx`, `Avatar.tsx`, `BadgeArtwork.tsx`, `Card.ts`, `IconBadge.tsx`, `IconPicker.tsx`, `ProfileMenu.tsx`, `UpdatePrompt.tsx`, `api.ts`, `categories.ts`, `icons.ts`, `main.tsx`, `offlineStore.ts`, `offlineSync.ts`, `push.ts`, `sounds.ts`, `swRecovery.ts`, `useCalendarPendingMarks.ts`, `useStaleRefresh.ts` and `components/EChart.tsx`.

Three web modules that tests do import are still weak: `investments.ts` (19%), `format.ts` (31%) and `savings.ts` (36%). They hold money and projection logic, so they are candidates to add to Phase B.

The 15 lowest-covered worker files, by statements:

| File (under `src/worker/`) | Statements | Branches | Functions | Lines |
|---|---|---|---|---|
| `routes/adminAchievements.ts` | 69.2% | 56.7% | 76.5% | 85.2% |
| `push.ts` | 76.8% | 64.5% | 72.7% | 79.8% |
| `routes/savingsInput.ts` | 78.3% | 79.4% | 100% | 95.5% |
| `repositories/chatQueries.ts` | 80.7% | 55.0% | 77.3% | 84.6% |
| `repositories/diagnostics.ts` | 81.3% | 42.9% | 70.0% | 83.3% |
| `repositories/savings.ts` | 82.5% | 61.1% | 100% | 84.9% |
| `routes/adminChatInsights.ts` | 82.9% | 82.5% | 90.9% | 86.4% |
| `routes/auth.ts` | 84.5% | 67.1% | 68.8% | 90.6% |
| `gemini.ts` | 85.2% | 74.7% | 84.6% | 89.7% |
| `routes/investmentInput.ts` | 86.0% | 86.4% | 100% | 97.4% |
| `routes/adminInsights.ts` | 87.0% | 83.3% | 100% | 92.3% |
| `routes/achievementInput.ts` | 87.1% | 85.7% | 100% | 100% |
| `routes/adminReview.ts` | 87.5% | 84.8% | 93.5% | 91.0% |
| `notify.ts` | 88.1% | 72.8% | 95.2% | 92.8% |
| `choreTiers.ts` | 88.2% | 85.3% | 100% | 96.8% |

What this means for the later phases:

- **B5:** `middleware.ts` (93.9%) and the `avatarInput`, `bonusRequestInput`, `redemptionInput` and `transferInput` validators (93.5% to 100%) are above the 89.4% worker average, so skip them. The files that need work are `notify.ts` (88.1%), `achievementInput.ts` (87.1%), `investmentInput.ts` (86.0%) and `savingsInput.ts` (78.3%).
- **B6:** `repositories/avatars.ts`, `loginChallenges.ts` and `meta.ts` are at 100%, and `pushTokens.ts` is at 98.1%. The plan says to skip files already covered, so B6 needs at most a look at the uncovered `pushTokens.ts` lines.
- **C2:** `adminAchievements` (69.2%) and `adminChatInsights` (82.9%) are the clear gaps. `adminReview` (87.5%) and `adminInsights` (87.0%) are slightly below the average. `adminRewards` (91.5%), `adminHistory` (100%) and `adminAdjustments` (93.9%) are already above it.
- **B1 to B4:** all six named web modules have 0% coverage today, so the plan is right about them.

## Phase B: Cover untested logic modules (cheap, high value)

Each item is pure or nearly pure logic with an injected boundary, so no new tooling is needed.

| Step | Target | What to test | Exit check |
|---|---|---|---|
| B1 | `src/web/sounds.ts`, `soundCatalog.ts`, `legacySounds.ts` | Key normalization, random pick stays inside the catalog, custom MP3 discovery from the injected `__CUSTOM_SOUND_FILES__` list, legacy key mapping (empty map in the template), fallback when `AudioContext` is missing. Inject a fake `AudioContext`. | New `tests/sounds.test.ts` passes. |
| B2 | `src/web/offlineSync.ts`, `offlineStore.ts` | One replay path, refusal inbox scoped by user, listeners notified once, store wiped between users. Use the in-memory store pattern from `tests/offlineQueue.test.ts`. | New cases in `tests/offlineQueue.test.ts` or a new `tests/offlineSync.test.ts` pass. |
| B3 | `src/web/api.ts` | Error mapping (`ApiError`), session epoch and current-user tracking, timeout constant, request shaping. Inject `fetch`. | New `tests/api.test.ts` passes. |
| B4 | `src/web/swRecovery.ts`, `useStaleRefresh.ts` | Recovery decision logic only. Extract the decision into a pure function if it is tangled with browser calls. | New tests pass. |
| B5 | `src/worker/notify.ts`, `middleware.ts`, `routes/achievementInput.ts` and the other `routes/*Input.ts` validators | Invalid and boundary input rejected, valid input accepted, no change in role checks. Check coverage first: if A2 shows a file is already covered through HTTP tests, skip it. | Coverage for these files is at or above the worker average. |
| B6 | `src/worker/repositories/pushTokens.ts`, `loginChallenges.ts`, `avatars.ts`, `meta.ts` | Insert, replace, expire and delete paths against the real test D1. | New cases pass. |

Phase B is done. What was added and where it differs from the plan:

- **B1:** `tests/web/sounds.test.ts`. Browser modules are tested from `tests/web/`, which has its own `tsconfig.json` with DOM types (the Worker tests keep the strict Worker config). The tests still run in workerd, with `window`, `Audio` and `AudioContext` faked.
- **B2:** `tests/web/offlineSync.test.ts`. It runs the real `offlineStore.ts` on `fake-indexeddb` (a dev dependency) and a stubbed `fetch`, so the queue order, the per-user refusal inbox, the "tell screens once" rule, the 14-day and 100-entry limits on saved answers and the wipe on sign-out are checked end to end. `offlineQueue.test.ts` is unchanged.
- **B3:** `tests/web/api.test.ts`. Covers `ApiError`, error classification, session epoch, request shaping, error mapping, the saved-answer fallback for GET (including a sign-out while a request is in flight), avatar upload and chat. The thin endpoint wrappers in `api.ts` are only sampled, so the file stays at about 56%.
- **B4:** `tests/web/swRecovery.test.ts` and `tests/web/useStaleRefresh.test.ts`. No code needed extracting: the service worker objects are faked, and the two hooks run on a small stand-in for React's `useRef` and `useEffect`. Still no DOM test runner.
- **B5:** `tests/routeInputs.test.ts` covers the validators and handlers of `achievementInput`, `investmentInput` and `savingsInput`, and the new `notifyBatchApproved` and `runPushInBackground` cases are in `tests/push.test.ts`. `middleware.ts` and the other validators were already above the worker average and were not touched.
- **B6:** `tests/pushTokens.test.ts`. Only `pushTokens.ts` needed work, and it covers every insert, replace, cap, expire and delete path. `loginChallenges.ts`, `avatars.ts` and `meta.ts` were already at about 100%.

Coverage after Phase B (1,644 tests in 53 files):

| Area | Files | Statements | Branches | Functions | Lines |
|---|---|---|---|---|---|
| `src/worker` | 60 | 90.2% | 79.1% | 89.1% | 93.7% |
| `src/web` modules the suites import | 16 | 78.1% | 68.8% | 73.9% | 79.8% |
| `src/web` not imported by any test | 55 | 0% | 0% | 0% | 0% |

The B5 files are now `notify.ts` 94.9%, `achievementInput.ts`, `investmentInput.ts` and `savingsInput.ts` 100%, all above the 90.2% worker average.

## Phase C: Close route and role gaps

| Step | Work | Exit check |
|---|---|---|
| C1 | For every route file under `src/worker/routes/`, confirm each endpoint is in `tests/authorization-matrix.test.ts`. Add any missing ones. | The matrix lists every route registered in `src/worker/index.ts`. |
| C2 | Add happy-path and validation tests for admin routes that A2 shows as low: `adminReview`, `adminRewards`, `adminHistory`, `adminInsights`, `adminAdjustments`, `adminChatInsights`, `adminAchievements`. | Each file reaches the worker average. |
| C3 | Add a ledger invariant test that runs a random sequence of approvals, redemptions, transfers, adjustments, savings moves and Time Vault buys, then checks that `users.balance_cents` equals the sum of the ledger. Today `tests/ledgerInvariants.test.ts` has one test. | Property test runs in CI under 30 seconds. |
| C4 | Add concurrency tests for double-submit on savings and Time Vault redemption, matching the existing double-approval tests. | Tests pass repeatedly with no flake across 20 runs. |

Phase C is done. What was added and verified:

- **C1:** `tests/authorization-matrix.test.ts` dynamically audits all registered routes across anonymous, kid A, kid B, and parent callers (534 test cases). Session-invalidating endpoints (`/api/me/logout` and `/api/me/sessions/:id`) use dedicated throwaway callers so all routes run without skipping.
- **C2:** Added happy-path and validation tests for `adminAchievements` (countdown challenge update, archive, parent view-as-kid twin claim, non-existent kid 404s), `adminChatInsights` (digest rate limits & error mappings, invalid kidId, log pruning limits), `adminInsights` (invalid query params, investment insights kidId validation, twin routes 404s), and `adminReview` (batch-approval of rewards, transfers, and skip reasons). All files meet or exceed worker coverage averages (Lines: 92–95%).
- **C3:** `tests/ledgerInvariants.test.ts` exercises randomized interleaved sequences across 4 seeds including Time Vault maturity resolutions & redemptions (to Spendable and Savings), early cancellations, Auto-Save deposits, and savings interest payouts, verifying all 7 invariants against D1 in ~4.4 seconds.
- **C4:** Added concurrency tests in `tests/savings.test.ts` and `tests/investments.test.ts` for double-submit deposits/withdrawals, interest redemptions, Time Vault buys, maturity redemptions, and early cancellations. Verified across 20 consecutive runs with 0 flakes.

## Phase D: Repository scripts

The scripts decide whether a self-hoster's setup works, so they deserve tests even though they run once.

| Step | Work | Exit check |
|---|---|---|
| D1 | Export the pure helpers from `scripts/wrangler-config.js`, `configure-android.js` and `bootstrap-parent.js` (argument parsing, placeholder detection, file rewriting). Test them in a temp folder. | New `tests/scripts.test.ts` passes. |
| D2 | Test the template export helpers in `scripts/sync-template.js`: `isExcluded`, `scrubText`, `rewriteReadmeLinks`, `templateWranglerToml`, `templatePackageJson`, `findForbidden`. **Private repo only:** list the new test file in `EXCLUDED_FILES` in `sync-template.js` so the public template does not ship a test for a script it does not contain. | Test passes here, and a `sync:template --dry-run` shows the test file is not exported. |

Phase D is done.

- **D1:** `tests/scripts.test.ts` covers the `wrangler-config`, `configure-android` and `bootstrap-parent` helpers.
- **D2:** `tests/syncTemplate.test.ts` covers the `sync-template.js` export helpers. It exists only in the private repo, which is the only one that has `sync-template.js`, and `isExcluded` is asserted to exclude it from the template export.

## Phase E: Browser UI tests (larger, optional)

Only start this if contributors will change views often. It adds tooling.

| Step | Work | Exit check |
|---|---|---|
| E1 | Decide the runner. Option 1: Playwright component or page tests, which reuse the browser and axe setup already in `e2e/`. Option 2: a second Vitest project using `happy-dom` plus Testing Library. Record the choice in a short ADR. | ADR merged. |
| E2 | Cover the largest and riskiest views first: `KidHome.tsx`, `ParentHome.tsx`, `ChorePanel.tsx`, `ChallengesAndBadges.tsx`, `Shop.tsx`, `Investments.tsx`. Test role-based rendering (kid cannot see parent controls) and money formatting. | Each view has tests for its main states: loading, empty, error, offline. |
| E3 | Add one more end-to-end spec per major flow that has none: savings transfer, Time Vault buy and redeem, parent adjustment, achievements claim. | New specs pass on desktop and mobile in CI. |

Phase E is done.

- **E1:** [ADR 0039](adr/0039-browser-ui-tests.md) picks option 2. `vitest.config.ts` now has two projects, `worker` and `ui`, and `tests/ui/` has its own `tsconfig.json`, which `npm run typecheck` checks. `happy-dom`, `@testing-library/react` and `@testing-library/user-event` are the new dev dependencies.
- **E2:** `tests/ui/` has one file per view, and each fakes only `api`:
  - `KidHome.test.tsx` and `ParentHome.test.tsx` cover the two halves of `Home.tsx`. The parent half includes the add and deduct money dialog.
  - `ChorePanel.test.tsx`, `Shop.test.tsx`, `Investments.test.tsx` and `ChallengesAndBadges.test.tsx` cover the other four views, with the Time Vault and Savings dialogs inside `Investments`.
  - Each file covers the states its view can be in: loading, empty, error and offline (a rejected `TypeError`), except `ChorePanel`, a form with nothing to load. They also check the dollars-to-cents work in every request sent, and the role split (`KidHome` shows no parent control, and `Shop` and `Investments` use the parent routes only in a "View as kid" preview). Three tests first pinned a known defect with `it.fails`: a refusal message that the reload cleared, in the Shop and in the Savings and Time Vault panes. The defect is fixed (a refusal now stays on screen after the list reloads) and they are ordinary tests.
- **E3:** `e2e/money-flows.spec.ts` adds three flows: a parent adds and deducts money (including a refused deduct), a kid deposits to and withdraws from Savings, and a kid opens a Time Vault and redeems it into Savings after the test moves its dates back. Each one also checks that the parent sees the change and that the other kid sees nothing, and runs axe on its dialogs. The fourth flow, achievements claim, already has a spec in `e2e/achievements.spec.ts` (Reading Starter, claimed on Kid Home), so no new file was needed. All three pass on the desktop and mobile projects.
- **Mutation testing:** [ADR 0040](adr/0040-mutation-testing-ui.md) adds Stryker (`npm run test:mutation`, about 80 minutes, run by hand) over the nine views and dialogs above. The first run scored 65.7% and showed that `SavingsTransferModal`, `BuyInvestmentModal` and `RedeemInvestmentModal` scored 0%, because the view tests replace them with stand-ins. Each now has its own file in `tests/ui/` (65 tests), and the score is 77.0%. The break threshold is 70. `Investments.tsx` (66.7%) and `ChorePanel.tsx` (71.0%) are the weakest. The survivors in `ChorePanel` are almost all the per-kid habit and weekly bonus form, which has no direct tests yet.

## Phase F: Enforce

| Step | Work | Exit check |
|---|---|---|
| F1 | Set coverage thresholds a few points below the measured numbers after B and C, so they stop regressions without blocking work. Raise them as coverage grows. | CI fails when coverage drops below the threshold. |
| F2 | Add a coverage line to [CONTRIBUTING.md](../CONTRIBUTING.md) and mention `test:coverage` in the feature-test-updates skill. | Docs updated and `check:docs` passes. |

Phase F is in place:

- **F1:** `vitest.config.ts` enforces thresholds (originally 55% lines, 53% statements, 40% branches, 35% functions; raised on 2026-12-24 after issue #43 to 88% lines, 85% statements, 78% branches, 83% functions) and CI runs `Coverage` to enforce thresholds on pull requests and pushes.
- **F2:** `CONTRIBUTING.md` includes `npm run test:coverage` and `.agents/skills/feature-test-updates/SKILL.md` lists coverage verification in its checklist.

## Known flaky tests

None currently open.

- **Resolved (2026-12-24): `ParentHistory` pagination debounce race.** Under full-suite load, clicking "Next page" in `tests/ui/ParentHistory.test.tsx` occasionally landed back on `offset: 0`. Root cause: the search-debounce `useEffect` in `src/web/views/ParentHistory.tsx` scheduled a 250ms `setTimeout` calling `setPage(1)` even on initial mount (and after `onClear`) when `searchInput.trim()` already equalled `debouncedQuery`. Fixed by returning early when the trimmed input already matches `debouncedQuery`, with a regression assertion waiting past the 250ms window.
- **Resolved (2026-12-21): savings-goal 1-second boundary flake.** Recorded 2026-12-20 during ADR 0041 step 8 (`tests/goalNudge.test.ts`, "points to chores when there is no Spendable left to save" returning `too_big` instead of `no_spendable`, and `tests/goalInsights.test.ts`, "shows title, progress, status and projected date for a kid with a goal" returning `ahead` instead of `behind`). Root cause: `buildPlannerInputs` in `src/worker/repositories/goals.ts` bounded its 8-week history SQL queries with `created_at < opts.nowAt` instead of the start of the current household week (`nyMidnightEpoch(mondayOfWeek(opts.todayYmd))`). Whenever the Unix second ticked between a test's `fundKid`/`deposit` and its read (especially under Istanbul coverage or busy CPU), current-week rows leaked into the 8-week history. Fixed by bounding all 8-week history queries to `[eightWeeksAgo, currentWeekStart)` and bucketing weeks Mon–Sun relative to `eightWeeksAgo`, with a deterministic regression test in `tests/goals.test.ts`.

## Suggested order

1. A1 to A3, so every later step has numbers.
2. B1 to B3 (new and large untested web modules), then B5 and B6.
3. C1 and C3 (authorization and ledger safety).
4. D2, then the rest of C and D.
5. F1 once the numbers are stable.
6. Phase E (done) only matters if UI contributions begin, so it came last.

## Out of scope

- Visual regression and screenshot diffs. The screenshot capture in `e2e/screenshots.capture.ts` is for documentation, not assertions.
- Load testing. Free-tier limits are guarded by the budget tests (`tests/budget.test.ts`).
- Testing Lighthouse scores in CI. They stay a manual check, per architecture section 9.
