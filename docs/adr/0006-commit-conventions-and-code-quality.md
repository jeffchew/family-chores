# ADR 0006: Commit conventions and code quality gates

Status: **Accepted.** Tool versions are pinned in Phase 1. Workers Builds honors the pinned Node version and runs the Husky `prepare` script without failing (see [ADR 0004](0004-deploy-pipeline.md)). ESLint stays on 9 because `eslint-plugin-jsx-a11y` does not support ESLint 10 yet.

## Context

Spec-driven work in small verifiable steps needs a readable history and cheap, automatic checks. Several rules in this project are easy to break silently and are worth enforcing mechanically: no raw `db.prepare` outside the repository layer (see [ADR 0003](0003-auth-and-authorization.md)), additive-only migrations ([ADR 0004](0004-deploy-pipeline.md)), no secrets or real household data in git, and accessibility in every view. CI minutes are scarce ([ADR 0004](0004-deploy-pipeline.md)), so most checks must run locally first, with CI as a light backstop.

## Decision

1. **Conventional Commits, enforced by commitlint** with `@commitlint/config-conventional`.
   - Types: `feat`, `fix`, `docs`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `revert`.
   - Scope is optional. When present it must be one of `web`, `worker`, `db`, `auth`, `ledger`, `chores`, `rewards`, `pwa`, `deps`, `ci`, `docs`.
   - Header is at most 72 characters, subject is lower case with no trailing period. Breaking changes use `!` or a `BREAKING CHANGE:` footer.
   - Behavior changes mention the spec section they update in the body.
2. **Git hooks via Husky**, so they are versioned and installed by `npm install`.
   - `pre-commit`: lint-staged runs formatters and fixers on staged files only, then a staged-secrets scan.
   - `commit-msg`: commitlint.
   - `pre-push`: `npm run check` (typecheck, lint, unit and integration tests). End-to-end tests are not part of the hook.
3. **CI repeats the gates** as a backstop for `--no-verify` and for pushes from other machines: `npm run check`, commitlint over the pushed commit range, and a dependency audit. It runs on every push to `main` and on pull requests if any are opened. End-to-end stays on `main` or the `e2e` label, as in ADR 0004.
4. **Quality gates and tools** are listed in [architecture.md §9.1](../architecture.md#91-code-quality-gates). They cover TypeScript strict, ESLint, Prettier, Stylelint, markdownlint, the secrets scan, and two small custom checks for the migration and repository-layer rules.
5. **Workflow:** the owner is the only developer and commits directly to `main`. Every commit on `main` therefore has to follow the convention individually, and history stays linear. If pull requests are ever used, squash merge them with the pull request title as the commit message.
6. **No automated releases or changelog generation.** This is an app, not a published package. Git history and ADRs are the record.
7. **Comments are required.** A reader who has not seen the spec should be able to tell what each piece is for.
   - Every source file (`src`, `scripts`, `migrations`, config files with non-obvious settings) starts with a short comment: what the file does, why it exists, and whether it is permanent or temporary.
   - Every function, React component, exported type and SQL table gets a comment on its purpose. Say why, not only what. Mention the spec section or ADR when a rule comes from one.
   - Comment non-obvious decisions inline: workarounds, ordering that matters, safety checks, and limits from the free tier.
   - Do not narrate obvious code (`// increment i`). Names and types carry the obvious parts.
   - Temporary code does not belong in the repo (see the docs hygiene rule). Anything in `scripts/` is permanent and must say what runs it, for example an npm script, a hook, CI or Workers Builds.
   - This is a review rule, not a lint rule. A change that adds code without comments is not done.

## Alternatives considered

| Option | Why not |
|---|---|
| lefthook instead of Husky | Faster, but a separate binary to install. Husky is the common pairing with commitlint and needs only npm. |
| Biome instead of ESLint + Prettier | One fast tool, but the custom repository-layer rule and `jsx-a11y` coverage are better supported in ESLint today. Revisit if that changes. |
| semantic-release or release-please | No versioned artifact to release. Adds CI minutes and tokens for no benefit. |
| CI-only enforcement | Burns the free Actions allowance and gives feedback late. |
| GitHub secret scanning | Not available on private repos without a paid add-on. A local scanner costs nothing. |

## Consequences

- First commit before the hooks exist (Phase 0 docs) is checked by hand against the same rules.
- `--no-verify` remains possible. With direct commits to `main` there is no pull request gate, so CI catches a bad commit only after it lands, and a push to `main` also deploys. The local `pre-push` hook is the real protection. Never skip it for a push to `main`.
- More dev dependencies to keep current. Mitigated by pinning and by running `npm audit` in CI. [`.github/dependabot.yml`](../../.github/dependabot.yml) adds weekly grouped updates that skip major versions and the pinned Carbon alpha and Capacitor packages. Dependabot writes its own commit titles, so commitlint ignores commits signed off by `dependabot[bot]`.
- The secrets scanner needs a local binary (`gitleaks`). The hook warns and skips if it is missing locally. CI always runs it.
