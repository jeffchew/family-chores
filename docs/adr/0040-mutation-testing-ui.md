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
- **A threshold, not a target.** `thresholds.break` is 70. The measured score is 77.0%, so the gate sits a few points below it, the same rule the coverage thresholds follow (test plan F1). Raise it as the score rises.
- **Not part of `npm run check` or CI.** A full run took 80 minutes on a developer machine with four workers, far too long for a pull request. Run it before a release or after a large change to a view, and read the HTML report in `reports/mutation/` (git-ignored, like `.stryker-tmp/`).

## What the first run found

The first full run scored 65.7%, and three of the nine files scored 0%: `SavingsTransferModal`, `BuyInvestmentModal` and `RedeemInvestmentModal`. The cause was not the Stryker setup. `Investments.test.tsx` replaces all three with stand-ins (and `Shop.test.tsx` replaces `BuyInvestmentModal`), on the assumption that the dialogs have their own tests, and they did not. Each now has a direct test file in `tests/ui/` (65 tests: limits and presets, the Monday interest preview, the funding source and Re-invest starting choices, each error message, and one `clientId` per attempt, kept across a retry that may have gone through and replaced after a definite refusal). Their scores went to 83%, 81% and 92%, and the overall score to 77.0%.

## Consequences

- Two new dev dependencies, `@stryker-mutator/core` and `@stryker-mutator/vitest-runner`. Nothing ships to the browser or the Worker.
- **What is left.** 754 mutants survive and 116 have no coverage. `Investments.tsx` (66.7%) and `ChorePanel.tsx` (71.0%) are the weakest. In `Investments` the survivors are mostly the timer that ticks the countdown, the refresh counter, and state resets. In `ChorePanel` they are almost all the per-kid habit and weekly bonus form (`habitCustomPerKid`, `kidHabitBonusDollars`, the tier limits), which has no direct tests. That is the next place to add tests.
- Many survivors are equivalent or nearly so: a guard repeated in the handler that the disabled button already enforces, and Carbon `Tag` colours. They are not worth tests. Read the report before writing one.
- A mutation run is slow, so a test that is slow or has a real timer can time out under four workers and be counted as a kill. The timeout is 10 seconds per mutant, and a run on a busy machine can be skewed. Close other heavy work while it runs.
