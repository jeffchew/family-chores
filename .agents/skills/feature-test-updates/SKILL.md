---
name: feature-test-updates
description: >-
  Checklist for auditing, updating, and adding Vitest and Playwright E2E tests whenever
  adding, renaming, or changing features, UI copy/layout, API payloads, or D1 schemas.
  Use on every feature, copy, schema, or behavior change across src/** or migrations/**.
---

# Feature & Test Synchronization Guardrails

Apply this checklist whenever you add, modify, or rename user-facing behavior, UI copy/controls, API request/response shapes, or D1 schema columns.

## 1. Audit Existing Tests Before Finishing

Search `tests/` and `e2e/` for anything affected by your change:

- **UI copy, labels, headings, and tag text:** Grep `e2e/*.spec.ts` for renamed labels, buttons, tabs, headings, and formatted tag/chip strings. Watch for Carbon `<Tag>` truncation (`max-inline-size: 208px`), which injects a `DefinitionTooltip` popover duplicating the label text and triggering Playwright strict-mode violations on `getByText(...)`.
- **Schema & API response fields:** Grep `tests/*.test.ts` for exact-equality assertions (`.toEqual(...)`, `toMatchObject(...)`) on rows or JSON payloads whenever you add or change D1 columns, repository return types, or Worker route responses (for example, `tests/templates.test.ts`, `tests/chores-schema.test.ts`, `tests/achievements.test.ts`, `tests/authorization-matrix.test.ts`).
- **Role, route, and query-budget changes:** Update `tests/authorization-matrix.test.ts` for any new or changed endpoint, and `tests/budget.test.ts` for any new or changed hot-path D1 query.

## 2. Add Coverage for New or Changed Behavior

- **Worker / domain logic (`tests/`):** Add or expand Vitest unit/integration tests covering the happy path, validation errors, edge cases, and role/kid isolation.
- **View states (`tests/ui/`):** A new or changed React view gets a `tests/ui/<View>.test.tsx` case for each state it can be in (loading, empty, error, offline), for each role that can see it, and for the cents it sends (ADR 0039). Fake only `api`.
- **UI & user flows (`e2e/`):** When adding a new user-facing control, modal, or parent-to-kid flow—or changing an existing one—add or extend the matching Playwright spec under `e2e/` (including axe-core checks on new views/panels where applicable).

## 3. Verification

1. Run `npm run check` (`typecheck`, `lint`, `format:check`, `check:migrations`, `check:docs`, and full Vitest suite).
2. Run `npm run test:coverage` to confirm coverage satisfies the project thresholds in `vitest.config.ts`.
3. When modifying UI, copy, layout, or client/server contracts covered by E2E, run the affected Playwright spec(s) (`npm run build && npx playwright test <spec>`) and confirm both `desktop` and `mobile` projects pass. If Playwright cannot run locally in the current environment, state that explicitly and list the exact specs that must pass in CI.
