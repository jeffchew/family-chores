// Dedicated Playwright config for regenerating synthetic README screenshots (ADR 0038). Permanent.
// Run by `npm run screenshots`.
//
// Why a separate config: normal E2E runs (`npm run test:e2e`) should never regenerate committed
// docs/screenshots assets or spend CI time capturing them. Reuses the same isolated local Wrangler
// server (`scripts/e2e-server.js`) so screenshots always come from a fresh synthetic database with
// zero real household data.
import { defineConfig, devices } from '@playwright/test';

const PORT = process.env.E2E_PORT ?? '4173';
const BASE_URL = `http://localhost:${PORT}`;

export default defineConfig({
  testDir: './e2e',
  testMatch: /.*\.capture\.ts/,
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 120_000,
  expect: {
    timeout: 15_000,
  },
  reporter: [['list']],
  use: {
    baseURL: BASE_URL,
    ...devices['Desktop Chrome'],
  },
  webServer: {
    command: 'node scripts/e2e-server.js',
    url: `${BASE_URL}/api/health`,
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
