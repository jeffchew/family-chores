# Contributing to Family Chores

Thanks for your interest! Family Chores is a small, best-effort project maintained in spare time. Bug reports, docs fixes, and focused improvements are very welcome.

## Project scope

Family Chores is a **self-hosted app for a single family**. Each household deploys its own copy (one Cloudflare Worker and one D1 database) from the template, and nothing is shared between families. The goal is to stay simple, private, and free to run.

**Intentional non-goals** (see [ADR 0033](docs/adr/0033-not-monetizing.md) and [ADR 0038](docs/adr/0038-open-source-template.md)):

- Multi-household or multi-tenant hosting (one deployment serving many families).
- Accounts, billing, subscriptions, or any other monetization.
- Publishing to the Apple App Store or Google Play.
- Features that need a paid plan (Cloudflare Workers Paid, Firebase Blaze, paid Gemini tiers). The target cost is $0/month.

If you are unsure whether an idea fits, open a feature request first and we can talk it through before you write code.

## Development setup

Requirements: Node 24.18 or newer 24.x (see `.nvmrc`) and npm 11 (the repo pins `11.16.0` in `packageManager`). No Cloudflare account is needed for local development.

```sh
npm ci
npx playwright install chromium   # once, for browser tests
```

Create a gitignored `.dev.vars` with a throwaway signing key:

```text
AUTH_SECRET=local-dev-secret-change-me
# Optional: enables the read-only Gemini assistant locally
# GEMINI_API_KEY=your-google-ai-studio-key
```

Create a gitignored `seed.local.json` with made-up people, then seed and run:

```json
{
  "users": [
    { "role": "parent", "displayName": "Alex", "email": "alex@example.com" },
    { "role": "kid", "displayName": "Maya", "email": "maya@example.com" }
  ]
}
```

```sh
npm run seed:local   # applies migrations to the local D1 database and adds the users
npm run dev          # local Vite + Worker dev server
```

Sign-in codes are printed in the terminal instead of being emailed.

## Before you open a pull request

```sh
npm run check        # typecheck, lint (JS/CSS/Markdown), format, migrations, docs links, Vitest
npm run test:coverage # verify Istanbul coverage meets baseline thresholds
npm run test:e2e     # Playwright browser tests + axe-core accessibility checks
npm run test:mutation # Stryker mutation testing of the UI views (about 80 minutes, run by hand, ADR 0040)
```

For UI or accessibility changes, at least run the affected Playwright specs (`npm run build && npx playwright test <spec>`) and check both light and dark themes at desktop and phone widths.

## Conventions

- **Commits:** [Conventional Commits](https://www.conventionalcommits.org/), enforced by commitlint ([ADR 0006](docs/adr/0006-commit-conventions-and-code-quality.md)). Lower-case subject, no trailing period, header up to 72 characters. Allowed scopes: `web`, `worker`, `db`, `auth`, `ledger`, `chores`, `rewards`, `pwa`, `deps`, `ci`, `docs`. Example: `feat(rewards): add per-kid daily limit`.
- **Spec first:** Behavior changes update [docs/spec.md](docs/spec.md) in the same change. New decisions get an ADR in [docs/adr/](docs/adr/).
- **Code explains itself:** Every file starts with a short comment saying what it is for and why it exists. Functions and non-obvious blocks say why, not just how.
- **Money:** Points are integer cents in an append-only ledger ([ADR 0005](docs/adr/0005-money-and-ledger.md)). Never use floating point for money, and never update or delete ledger rows.
- **Authorization:** Kids may only ever see their own data. Enforce it on the server ([ADR 0003](docs/adr/0003-auth-and-authorization.md)) and add a case to `tests/authorization-matrix.test.ts` for new routes.
- **Migrations:** Additive only, so older Worker code keeps working against a newer schema ([ADR 0004](docs/adr/0004-deploy-pipeline.md)). `npm run check:migrations` enforces this.
- **UI:** Use [Carbon Design System](https://carbondesignsystem.com/) components and tokens rather than hardcoded colors, sizes, or inline styles.
- **Free tier:** Keep D1 reads and Worker CPU within the free limits. Fix queries rather than suggesting a paid plan.
- **Privacy:** Never commit real household data, personal domains, Cloudflare IDs, or secrets, including in tests, docs, and screenshots.

## License

By contributing, you agree that your contributions are licensed under the [GNU AGPL-3.0](LICENSE), the same license as the project.
