# ADR 0040: Mutation testing for the UI views with Stryker

Status: **Accepted.** Implemented on the `phase-e-ui-tests` branch, after step E2 of the [test plan](../test-plan.md).

## Context

[ADR 0039](0039-browser-ui-tests.md) added 436 tests for five views. Counting tests and covered lines does not say whether those tests would catch a mistake. A line can run in a test without any assertion depending on it. For views that show and send money, a wrong comparison (`>` for `>=`), a flipped condition or a dropped guard is exactly the change a test must catch.

Mutation testing answers that. A tool makes a small change to the source (a mutant), runs the tests, and counts the mutant as killed if a test fails or as survived if every test still passes.

## Decision

Use [Stryker](https://stryker-mutator.io) with its Vitest runner, and run it by hand with `npm run test:mutation`.

- **Scope.** The nine views and dialogs that [ADR 0039](0039-browser-ui-tests.md) covers: `Home`, `ChorePanel`, `ChallengesAndBadges`, `Shop`, `Investments`, and the four dialogs `AdjustMoneyModal`, `SavingsTransferModal`, `BuyInvestmentModal` and `RedeemInvestmentModal`. The Worker is not mutated: its tests run in workerd with a D1 database, which is too slow to repeat once per mutant, and the ledger has its own invariant tests.
- **Runner.** [`vitest.mutation.config.ts`](../../vitest.mutation.config.ts) is the `ui` project on its own, with `coverageAnalysis: "perTest"` so each mutant only runs the tests that touch it. Keep it in step with the `ui` project in `vitest.config.ts`.
- **String literals are not mutated.** `mutator.excludedMutations` lists `StringLiteral`. In these views almost all string literals are class names and copy, and the test plan says to assert behavior and money values, not copy or markup. Mutating them produced 251 of the first 770 survivors, all noise. The cost is that a wrong literal such as `'savings'` for `'spendable'` is not caught here. Tests for those values still exist, and a review should still look for them.
- **A threshold, not a target.** `thresholds.break` is 70 (`low` 70, `high` 80). The last full 9-file run scored 77.0%. After the second pass below, `ChorePanel.tsx` and `Investments.tsx` were re-run on their own (92.5% and 90.4%), while `stryker.config.json` now includes 13 files (adding `GoalPane`, `GoalSetDialog`, `KidHomeGoalCard` and `KidHomeInterestTile`). Keep `break` at 70 until a full 13-file run measures the new overall score, then raise it a few points below that measured number (the same rule the coverage thresholds follow in test plan F1).
- **Not part of `npm run check` or CI.** A full run took 80 minutes on a developer machine with four workers, far too long for a pull request. Run it before a release or after a large change to a view, and read the HTML report in `reports/mutation/` (git-ignored, like `.stryker-tmp/`).

## What the first run found

The first full run scored 65.7%, and three of the nine files scored 0%: `SavingsTransferModal`, `BuyInvestmentModal` and `RedeemInvestmentModal`. The cause was not the Stryker setup. `Investments.test.tsx` replaces all three with stand-ins (and `Shop.test.tsx` replaces `BuyInvestmentModal`), on the assumption that the dialogs have their own tests, and they did not. Each now has a direct test file in `tests/ui/` (65 tests: limits and presets, the Monday interest preview, the funding source and Re-invest starting choices, each error message, and one `clientId` per attempt, kept across a retry that may have gone through and replaced after a definite refusal). Their scores went to 83%, 81% and 92%, and the overall score to 77.0%.

## What the second pass found

After the first run, `ChorePanel.tsx` (71.0%) and `Investments.tsx` (66.7%) were the weakest files. Run on their own, before any new test, they scored 71.0% and 59.7% (`npx stryker run --mutate src/web/views/<File>.tsx`, about 12 and 4 minutes). The earlier note that the per-kid habit form "has no direct tests" was already out of date: it had some. The survivors were in the corners around it.

- **`ChorePanel`.** The new tests cover the per-kid habit and weekly bonus form and the rest of the chore form: seeding and collapsing the per-kid boxes as kids are added and removed, the pressed state of the kid chips and presets, the $1,000.00 and $1,000.01 edges of every dollar box, the 30 and 31 character labels, five and six tiers, the cap of 50, a second Enter while a save is under way, and the starting state when an existing chore is opened.
- **`Investments`.** The new tests cover the countdown timer (the pace chosen at each edge of the one hour window, `some` versus `every`, exactly one timer after a reload, and ticks that follow the server clock), overlapping reloads, retrying a redeem after a failure, the pending state and refusals of an early cancel, the goal pane with its set, complete and cancel flows, closing each banner and dialog, and the Re-invest limit on each side.
- **Scores.** `ChorePanel.tsx` went from 71.0% to 92.5% (60 survived, 3 without coverage) and `Investments.tsx` from 59.7% to 90.4% (54 survived).
- **What still survives** is the kind of mutant the Consequences below call equivalent: the `setLocalReload((n) => n + 1)` counters (any change in value runs the reload again), cleanups that are overwritten a moment later (`setKidDollars({})`, `setCancelPhrase('')`), guards that a disabled button or the load already enforces, optional chaining on items that are always there, and the return value of a Carbon banner's `onClose`, which closes itself either way.

## Consequences

- Two new dev dependencies, `@stryker-mutator/core` and `@stryker-mutator/vitest-runner`. Nothing ships to the browser or the Worker.
- **What is left.** The full 9-file run before the second pass had 754 surviving mutants and 116 without coverage. Roughly 315 of those, in `ChorePanel.tsx` and `Investments.tsx`, are now killed. The remaining files in `stryker.config.json` (the other 7 original files plus the 4 newer goal/interest views) were not re-run, so read the report of the next full run before raising `thresholds.break` or picking the next view.
- Many survivors are equivalent or nearly so: a guard repeated in the handler that the disabled button already enforces, and Carbon `Tag` colours. They are not worth tests. Read the report before writing one.
- A mutation run is slow, so a test that is slow or has a real timer can time out under four workers and be counted as a kill. The timeout is 10 seconds per mutant, and a run on a busy machine can be skewed. Close other heavy work while it runs.
