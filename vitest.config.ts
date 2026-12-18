// Test runner config. Permanent. Run by `npm test` (and so by `npm run check`, the pre-push hook
// and CI). Not part of the deployed app.
//
// Why this plugin: tests run inside the real Workers runtime (workerd) with a local, in-memory
// D1 database. That means SQL, the D1 API and the Hono routes behave in tests the way they do in
// production, without touching staging or production data (ADR 0003, docs/architecture.md section 9).
import { fileURLToPath } from 'node:url';
import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

// Read the real migration files once, in Node, so the test database is built from exactly the
// same SQL that ships to production. A migration that does not apply cleanly fails the tests.
const migrations = await readD1Migrations(
  fileURLToPath(new URL('./migrations', import.meta.url).href),
);

export default defineConfig({
  plugins: [
    cloudflareTest({
      // Use the Worker's own bindings (the DB binding). The default env is staging, but the
      // plugin swaps in a local simulated D1, so no remote database is ever contacted.
      wrangler: { configPath: './wrangler.toml' },
      // Test-only binding that hands the parsed migrations to tests/setup.ts.
      // AUTH_SECRET is a throwaway key. The real one is a Worker secret that never enters git.
      miniflare: { bindings: { TEST_MIGRATIONS: migrations, AUTH_SECRET: 'test-only-secret' } },
    }),
  ],
  test: {
    include: ['tests/**/*.test.ts'],
    // Builds the schema in the fresh test database before each test file runs.
    setupFiles: ['./tests/setup.ts'],
  },
});
