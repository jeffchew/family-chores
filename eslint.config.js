// Lint rules. Permanent. Run by lint-staged (pre-commit), `npm run check` (pre-push, CI).
// Rationale: ADR 0006 and docs/architecture.md section 9.1.
import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import jsxA11y from 'eslint-plugin-jsx-a11y';

// Shared pattern so Worker sub-layer rules inherit the cross-runtime restriction (flat config
// replaces same-named rule options rather than merging pattern arrays).
const NO_WEB_IMPORT_PATTERN = {
  group: ['../web', '../web/*', '../../web', '../../web/*', '../../../web', '../../../web/*'],
  message: 'Worker code must not import from src/web; move shared pure logic to src/shared.',
};

export default tseslint.config(
  // Generated or built files that should never be linted.
  {
    ignores: [
      'dist/',
      'node_modules/',
      '.wrangler/',
      'playwright-report/',
      'test-results/',
      'reports/',
      '.stryker-tmp/',
      'worker-configuration.d.ts',
    ],
  },
  // Baseline rules for all code.
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    // Browser code: React hook rules and static accessibility checks (jsx-a11y).
    files: ['src/web/**/*.{ts,tsx}'],
    languageOptions: { globals: globals.browser },
    plugins: { 'react-hooks': reactHooks, 'jsx-a11y': jsxA11y },
    rules: {
      ...reactHooks.configs.recommended.rules,
      ...jsxA11y.flatConfigs.recommended.rules,
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: [
                '../worker',
                '../worker/*',
                '../../worker',
                '../../worker/*',
                '../../../worker',
                '../../../worker/*',
              ],
              message:
                'Browser code must not import from src/worker; move shared pure logic to src/shared.',
            },
          ],
        },
      ],
    },
  },
  {
    // Shared code must stay runtime-agnostic: no DOM or Worker globals and no imports from web or worker.
    files: ['src/shared/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['../web', '../web/*', '../worker', '../worker/*'],
              message:
                'src/shared must stay runtime-agnostic and never import from src/web or src/worker.',
            },
          ],
        },
      ],
    },
  },
  {
    // Worker code runs in a service-worker-like runtime, not Node, and must never import browser code.
    files: ['src/worker/**/*.ts'],
    languageOptions: { globals: globals.serviceworker },
    rules: {
      'no-restricted-imports': ['error', { patterns: [NO_WEB_IMPORT_PATTERN] }],
    },
  },
  {
    // Pure Worker domain logic must stay leaf-only (no repositories, routes, services, or middleware).
    files: ['src/worker/domain/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            NO_WEB_IMPORT_PATTERN,
            {
              group: [
                '../repositories',
                '../repositories/*',
                '../routes',
                '../routes/*',
                '../services',
                '../services/*',
                '../middleware',
                '../index',
              ],
              message:
                'src/worker/domain must stay pure and leaf-only (no imports from repositories, routes, services, or middleware).',
            },
          ],
        },
      ],
    },
  },
  {
    // Repositories and external services must not depend on HTTP routes or middleware.
    files: ['src/worker/repositories/**/*.ts', 'src/worker/services/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            NO_WEB_IMPORT_PATTERN,
            {
              group: ['../routes', '../routes/*', '../middleware', '../index'],
              message:
                'Worker repositories and services must not import from routes or middleware.',
            },
          ],
        },
      ],
    },
  },
  {
    // ADR 0003: all SQL goes through the repository layer.
    files: ['src/**/*.{ts,tsx}'],
    ignores: ['src/worker/repositories/**'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: 'CallExpression[callee.property.name=/^(prepare|batch)$/]',
          message: 'Database access belongs in src/worker/repositories (ADR 0003).',
        },
      ],
    },
  },
  {
    // Build scripts, Playwright tests and config files run in Node (E2E also evaluates browser code).
    files: [
      'scripts/**/*.js',
      '*.config.js',
      'playwright.config.ts',
      'playwright.screenshots.config.ts',
      'e2e/**/*.ts',
    ],
    languageOptions: { globals: { ...globals.node, ...globals.browser } },
  },
);
