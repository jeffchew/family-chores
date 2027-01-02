// Test runner config. Permanent. Run by `npm test` (and so by `npm run check`, the pre-push hook
// and CI). Not part of the deployed app.
//
// Two Vitest projects (ADR 0039):
// - `worker`: tests run inside the real Workers runtime (workerd) with a local, in-memory D1
//   database. That means SQL, the D1 API and the Hono routes behave in tests the way they do in
//   production, without touching staging or production data (ADR 0003, docs/architecture.md
//   section 9). This also covers the browser-free logic modules in `tests/web/`.
// - `ui`: React views in `tests/ui/` rendered with Testing Library in happy-dom, on Node. The
//   views need a DOM, which workerd does not have.
import { fileURLToPath } from 'node:url';
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

// Read the real migration files once, in Node, so the test database is built from exactly the
// same SQL that ships to production. A migration that does not apply cleanly fails the tests.
const migrations = await readD1Migrations(
  fileURLToPath(new URL('./migrations', import.meta.url).href),
);

export default defineConfig({
  test: {
    projects: [
      {
        plugins: [
          cloudflareTest({
            // Use the Worker's own bindings (the DB binding). The default env is staging, but the
            // plugin swaps in a local simulated D1, so no remote database is ever contacted.
            wrangler: { configPath: './wrangler.toml' },
            // Test-only binding that hands the parsed migrations to tests/setup.ts.
            // AUTH_SECRET is a throwaway key. The real one is a Worker secret that never enters git.
            miniflare: {
              bindings: { TEST_MIGRATIONS: migrations, AUTH_SECRET: 'test-only-secret' },
            },
          }),
        ],
        test: {
          name: 'worker',
          include: ['tests/**/*.test.ts'],
          // Builds the schema in the fresh test database before each test file runs.
          setupFiles: ['./tests/setup.ts'],
        },
      },
      {
        // The JSX transform comes from Vite's built-in esbuild/oxc, so no React plugin is needed.
        resolve: {
          alias: {
            // vite-plugin-pwa makes this module at build time. A stand-in lets UpdatePrompt.tsx load.
            'virtual:pwa-register/react': fileURLToPath(
              new URL('./tests/ui/pwaRegisterStub.ts', import.meta.url).href,
            ),
          },
        },
        test: {
          name: 'ui',
          environment: 'happy-dom',
          include: ['tests/ui/**/*.test.tsx'],
          setupFiles: ['./tests/ui/setup.ts'],
          // user-event typing tests can exceed the 5s default when all 100+ files saturate CPU.
          testTimeout: 15_000,
        },
      },
    ],
    // Only used by `npm run test:coverage`. A plain `npm test` does not instrument anything.
    coverage: {
      // Istanbul, not V8: the V8 provider does not run in the workerd pool (docs/test-plan.md A1).
      provider: 'istanbul',
      // Listing the source folders here makes files that no test imports show up as 0%.
      include: ['src/shared/**/*.ts', 'src/worker/**/*.ts', 'src/web/**/*.{ts,tsx}'],
      exclude: ['**/*.d.ts'],
      reporter: ['text', 'html', 'json-summary'],
      // Git-ignored.
      reportsDirectory: './coverage',
      // Phase F (raised after #43 covered all src/web views): enforce coverage floor without blocking PRs.
      thresholds: {
        lines: 88,
        statements: 85,
        branches: 78,
        functions: 83,
      },
    },
  },
});
