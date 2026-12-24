# Agent Instructions

## Domain Skills

Before implementing or reviewing changes in these areas, load the matching workspace skill under `.agents/skills/`:

- **Worker security, headers, auth, ledger, or chat:** [worker-security-hardening](.agents/skills/worker-security-hardening/SKILL.md)
- **D1 migrations, repositories, query plans, Worker CPU, or D1 CLI scripts:** [d1-worker-performance](.agents/skills/d1-worker-performance/SKILL.md)
- **Frontend UI, styles, assets, Web Vitals, PWA, or Android shell:** [frontend-pwa-web-vitals](.agents/skills/frontend-pwa-web-vitals/SKILL.md)
- **Feature, UI copy, API, or schema changes (test updates):** [feature-test-updates](.agents/skills/feature-test-updates/SKILL.md)

## Post-Task Verification

1. **Carbon Design System audit (`carbon-mcp`):** After completing any frontend or styling task touching `src/web/**`, run `carbon-mcp`'s `code_audit` tool on the modified `.tsx`, `.ts`, and `.scss` files.
   - Prefer Carbon design tokens (`$spacing-*`, `var(--cds-*)`, `@include type-style(...)`, `@include breakpoint-down(...)`), Carbon layout components (`Grid`, `Column`, `Stack`), or intrinsic CSS sizing over hardcoded numeric lengths, colors, or inline styles.
   - Address valid findings before finishing, and briefly note any known static-analyzer false positives (for example, `Switch` inside Carbon `ContentSwitcher`).
2. **Test audit & updates:** For any feature, UI copy/layout, API payload, or schema change, follow [feature-test-updates](.agents/skills/feature-test-updates/SKILL.md) to check whether existing Vitest (`tests/**`) or Playwright (`e2e/**`) tests need updating and whether new coverage should be added.
3. **Project checks:** Run `npm run check` (`typecheck`, `lint`, `format:check`, `check:migrations`, `check:docs`, and Vitest). When changing UI or accessibility behavior, also run the relevant Playwright E2E specs (`npm run build && npx playwright test <spec>`).
