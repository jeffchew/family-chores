// Playwright end-to-end test configuration. Permanent. Run by `npm run test:e2e` and by CI
// (`.github/workflows/ci.yml` on pushes to main and PRs labelled `e2e`, ADR 0004).
//
// Why these settings:
// - Chromium only keeps CI fast and within the $0 Actions budget (ADR 0002).
// - Two viewport projects (desktop and mobile phone width) match the manual Phase 6 checks
//   (docs/architecture.md section 9).
// - A single worker shares one isolated local D1 database (`.wrangler/e2e-state`) that each test
//   resets cleanly in beforeEach, avoiding SQLite contention and flakiness.
import { defineConfig, devices } from '@playwright/test';

const PORT = process.env.E2E_PORT ?? '4173';
const BASE_URL = `http://localhost:${PORT}`;
const DEMO_PORT = process.env.E2E_DEMO_PORT ?? '4174';
const DEMO_BASE_URL = `http://localhost:${DEMO_PORT}`;

export default defineConfig({
  testDir: './e2e',
  // Tests share one isolated local D1 instance and reset it per test, so run serially.
  fullyParallel: false,
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  timeout: 45_000,
  expect: {
    timeout: 10_000,
  },
  reporter: process.env.CI ? [['list'], ['html', { open: 'never' }]] : [['list']],
  use: {
    baseURL: BASE_URL,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'desktop',
      use: {
        ...devices['Desktop Chrome'],
        viewport: { width: 1280, height: 800 },
      },
    },
    {
      name: 'mobile',
      use: {
        // Phone viewport matching the 390 px checks in Phase 6 (Chromium engine to avoid extra browser installs).
        ...devices['Pixel 7'],
        viewport: { width: 390, height: 844 },
      },
    },
  ],
  webServer: [
    {
      command: 'node scripts/e2e-server.js',
      url: `${BASE_URL}/api/health`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
    {
      command: 'node scripts/e2e-server.js',
      env: {
        E2E_PORT: DEMO_PORT,
        E2E_STATE_DIR: '.wrangler/e2e-demo-state',
        E2E_DEMO_MODE: 'true',
      },
      url: `${DEMO_BASE_URL}/api/health`,
      reuseExistingServer: false,
      timeout: 60_000,
    },
  ],
});
