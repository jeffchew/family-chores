# ADR 0039: Browser UI tests with Testing Library in a second Vitest project

Status: **Accepted.** Implemented on the `phase-e-ui-tests` branch (step E1 of the [test plan](../test-plan.md)).

## Context

The Worker, the ledger and the web logic modules are tested directly (test plan phases A to D). The React views are not. `src/web/views/*.tsx` is about 12,000 lines, and until now only a few Playwright flows in `e2e/` touched it. The views decide what a kid can see and press, what a parent is about to pay out, and what a screen says when a request fails. A change to a view can break any of these without failing a single test.

The test plan offered two runners:

1. **Playwright component or page tests.** They reuse the browser and axe setup in `e2e/`.
2. **A second Vitest project** that renders views with Testing Library in `happy-dom`.

## Decision

Use option 2. Add a `ui` Vitest project next to the existing `worker` project in [`vitest.config.ts`](../../vitest.config.ts).

- **Where.** Tests live in `tests/ui/*.test.tsx`. They run on Node with `happy-dom`, with `@testing-library/react` and `@testing-library/user-event`. `npm test`, `npm run check`, the pre-push hook and CI run both projects. `vitest run --project ui` runs only the views.
- **What is faked.** Only the network. Each test replaces `api` from `src/web/api.ts` with a mock that answers by URL, and everything else (the view, Carbon, the money formatting, the validation) runs for real. A few tests also replace the sound player or a heavy child dialog the test is not about.
- **What is asserted.** What the user can see and do, and the requests sent: prices as dollars, dollars typed as whole cents in the request, a disabled button when a kid cannot afford something, one `clientId` per attempt, a message on every failure, and no parent control in a kid's view. These are the same priorities as the Worker tests.
- **Why not Playwright for this.** A browser test needs a built Worker, a seeded database and a sign-in for each state. The states that matter most (an API error, being offline, a rejected save, an empty list) are the hardest to reach that way and the cheapest to reach with a mocked `api`. The `ui` suite runs several hundred cases in about a minute. Playwright stays the right tool for real layout, the service worker, sign-in and the axe checks, and E3 adds specs there for the money flows that have none.
- **Why not the `worker` project.** The views need a DOM, which workerd does not have. Running them in the same pool would force fake DOM globals into every Worker test, and the Cloudflare plugin would apply to files it has no use for. So the two projects each have their own environment and setup file, and `tests/ui/` has its own `tsconfig.json`, checked by `npm run typecheck`.
- **Known defects.** When a test shows a real bug that is not part of the current work, it is written as `it.fails` with a comment that says what should happen. CI stays green and the test starts failing on the day the bug is fixed, which is the reminder to turn it into a normal test. There are none today. The first three, a refusal message that disappeared when the list reloaded in the Shop and in the Savings and Time Vault panes, are fixed and are ordinary tests now.

## Consequences

- Three new dev dependencies, all test-only: `happy-dom`, `@testing-library/react` (with its peer `@testing-library/dom`) and `@testing-library/user-event`. Nothing ships to the browser or the Worker.
- `happy-dom` does not do layout or CSS. A test cannot tell whether something is visible on a real screen, so tests do not assert on size, position or colour. Carbon keeps every closed Modal in the page, so `tests/ui/helpers.ts` finds the open dialog by its `is-visible` class and finds page buttons outside any Modal.
- View tests are slower than Worker tests because each case types through `user-event`. They are kept in their own project so a Worker-only run is unaffected.
- A new view should get a `tests/ui` file with its main states (loading, empty, error, offline) in the same change. The [feature-test-updates](../../.agents/skills/feature-test-updates/SKILL.md) skill carries that rule.
