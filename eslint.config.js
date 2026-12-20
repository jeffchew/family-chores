// Lint rules. Permanent. Run by lint-staged (pre-commit), `npm run check` (pre-push, CI).
// Rationale: ADR 0006 and docs/architecture.md section 9.1.
import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';
import jsxA11y from 'eslint-plugin-jsx-a11y';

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
    },
  },
  {
    // Worker code runs in a service-worker-like runtime, not Node.
    files: ['src/worker/**/*.ts'],
    languageOptions: { globals: globals.serviceworker },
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
