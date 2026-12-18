// Test setup. Permanent. Vitest runs this before every test file (see vitest.config.ts).
//
// Why: each test file gets a fresh, empty local D1 database. This applies every migration in
// migrations/ to it, so tests see the same schema as production and a broken migration is caught
// here before it can reach a deploy.
import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';

await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
