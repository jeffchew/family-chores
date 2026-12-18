## What and why

<!-- What does this change do, and what problem does it solve? Link the issue if there is one. -->

## How it was tested

<!-- Which checks you ran and what you tried by hand (role, screen, desktop or phone). -->

- [ ] `npm run check` passes (typecheck, lint, format, migrations, docs, Vitest)
- [ ] Playwright specs pass for UI or accessibility changes (`npm run build && npx playwright test <spec>`)
- [ ] Light and dark themes checked for UI changes

## Checklist

- [ ] Commits follow [Conventional Commits](https://www.conventionalcommits.org/) (enforced by commitlint)
- [ ] `docs/spec.md` is updated for behavior changes, and a new ADR is added for new decisions
- [ ] New D1 migrations are additive only (no destructive changes to existing columns or tables)
- [ ] Money and points stay in integer cents, and ledger rows stay append-only
- [ ] Kid-facing routes keep server-side sibling isolation
- [ ] Still fits the free tier (no paid Cloudflare, Firebase, or Google AI features)
- [ ] No real household data, personal domains, or secrets in code, tests, docs, or screenshots
