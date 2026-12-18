# Test plan

Status: **Proposed.** A staged plan to measure and close the largest test gaps. It builds on the levels in [architecture.md section 9](architecture.md#9-testing-and-verification). Each step is small enough for one pull request and ends with `npm run check` green.

## Where we are

- 45 Vitest files (1,302 tests) run inside the real Workers runtime (workerd) against a local D1 built from the real migrations.
- 8 Playwright files cover sign-in, the family flow, offline queue, PWA recovery, achievements, the assistant and axe accessibility, on desktop and mobile viewports.
- Strong: ledger, rewards, redemptions, transfers, recurrence, authorization matrix, sessions and push.
- Not measured: there is no coverage tool, so every claim about gaps below comes from reading the tests, not from numbers.
- Thin: browser-only code. `src/web/views/*.tsx` is about 12,000 lines covered by a few end-to-end flows. Several web modules have no direct test (`api.ts`, `offlineSync.ts`, `offlineStore.ts`, `sounds.ts`, `swRecovery.ts`, `useStaleRefresh.ts`).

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

Baseline (fill in at A2):

| Area | Statements | Branches | Functions | Lines |
|---|---|---|---|---|
| `src/worker` | TBD | TBD | TBD | TBD |
| `src/web` (imported modules) | TBD | TBD | TBD | TBD |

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

## Phase C: Close route and role gaps

| Step | Work | Exit check |
|---|---|---|
| C1 | For every route file under `src/worker/routes/`, confirm each endpoint is in `tests/authorization-matrix.test.ts`. Add any missing ones. | The matrix lists every route registered in `src/worker/index.ts`. |
| C2 | Add happy-path and validation tests for admin routes that A2 shows as low: `adminReview`, `adminRewards`, `adminHistory`, `adminInsights`, `adminAdjustments`, `adminChatInsights`, `adminAchievements`. | Each file reaches the worker average. |
| C3 | Add a ledger invariant test that runs a random sequence of approvals, redemptions, transfers, adjustments, savings moves and Time Vault buys, then checks that `users.balance_cents` equals the sum of the ledger. Today `tests/ledgerInvariants.test.ts` has one test. | Property test runs in CI under 30 seconds. |
| C4 | Add concurrency tests for double-submit on savings and Time Vault redemption, matching the existing double-approval tests. | Tests pass repeatedly with no flake across 20 runs. |

## Phase D: Repository scripts

The scripts decide whether a self-hoster's setup works, so they deserve tests even though they run once.

| Step | Work | Exit check |
|---|---|---|
| D1 | Export the pure helpers from `scripts/wrangler-config.js`, `configure-android.js` and `bootstrap-parent.js` (argument parsing, placeholder detection, file rewriting). Test them in a temp folder. | New `tests/scripts.test.ts` passes. |
| D2 | Test the template export helpers in `scripts/sync-template.js`: `isExcluded`, `scrubText`, `rewriteReadmeLinks`, `templateWranglerToml`, `templatePackageJson`, `findForbidden`. **Private repo only:** list the new test file in `EXCLUDED_FILES` in `sync-template.js` so the public template does not ship a test for a script it does not contain. | Test passes here, and a `sync:template --dry-run` shows the test file is not exported. |

## Phase E: Browser UI tests (larger, optional)

Only start this if contributors will change views often. It adds tooling.

| Step | Work | Exit check |
|---|---|---|
| E1 | Decide the runner. Option 1: Playwright component or page tests, which reuse the browser and axe setup already in `e2e/`. Option 2: a second Vitest project using `happy-dom` plus Testing Library. Record the choice in a short ADR. | ADR merged. |
| E2 | Cover the largest and riskiest views first: `Home.tsx`, `ChorePanel.tsx`, `ChallengesAndBadges.tsx`, `Shop.tsx`, `Investments.tsx`. Test role-based rendering (kid cannot see parent controls) and money formatting. | Each view has tests for its main states: loading, empty, error, offline. |
| E3 | Add one more end-to-end spec per major flow that has none: savings transfer, Time Vault buy and redeem, parent adjustment, achievements claim. | New specs pass on desktop and mobile in CI. |

## Phase F: Enforce

| Step | Work | Exit check |
|---|---|---|
| F1 | Set coverage thresholds a few points below the measured numbers after B and C, so they stop regressions without blocking work. Raise them as coverage grows. | CI fails when coverage drops below the threshold. |
| F2 | Add a coverage line to [CONTRIBUTING.md](../CONTRIBUTING.md) and mention `test:coverage` in the feature-test-updates skill. | Docs updated and `check:docs` passes. |

## Suggested order

1. A1 to A3, so every later step has numbers.
2. B1 to B3 (new and large untested web modules), then B5 and B6.
3. C1 and C3 (authorization and ledger safety).
4. D2, then the rest of C and D.
5. F1 once the numbers are stable.
6. Phase E only if UI contributions begin.

## Out of scope

- Visual regression and screenshot diffs. The screenshot capture in `e2e/screenshots.capture.ts` is for documentation, not assertions.
- Load testing. Free-tier limits are guarded by the budget tests (`tests/budget.test.ts`).
- Testing Lighthouse scores in CI. They stay a manual check, per architecture section 9.
