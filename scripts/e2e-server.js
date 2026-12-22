// Local E2E server runner. Permanent. Run by Playwright's webServer in playwright.config.ts
// (invoked via `npm run test:e2e`).
//
// Why it exists: Playwright tests must run against the real built Worker + static assets and an
// isolated local D1 database so E2E runs never touch production or clobber the developer's own
// `.wrangler/state` database. It wipes `.wrangler/e2e-state`, applies every SQL migration cleanly,
// and launches `wrangler dev` bound to the staging config with a deterministic test AUTH_SECRET.
// Wrangler's stdout/stderr is mirrored to `.wrangler/e2e-state/server.log` so auth tests can read
// the local `.eml` path emitted by Wrangler's `send_email` stub.
import { spawn, spawnSync } from 'node:child_process';
import { createWriteStream, existsSync, mkdirSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';

export const E2E_STATE_DIR = resolve(process.env.E2E_STATE_DIR ?? '.wrangler/e2e-state');
export const E2E_LOG_FILE = join(E2E_STATE_DIR, 'server.log');
const BUILT_WRANGLER_CONFIG = resolve('dist/family_chores_staging/wrangler.json');
const PORT = process.env.E2E_PORT ?? '4173';
const DEMO_MODE = process.env.E2E_DEMO_MODE === 'true';
// Synthetic secret used only by the local E2E Worker; never used outside localhost tests.
const E2E_AUTH_SECRET = 'e2e-local-test-auth-secret-not-for-production';

// Fails loudly if `npm run build` has not generated the staging Worker bundle yet.
function assertBuildExists() {
  if (!existsSync(BUILT_WRANGLER_CONFIG)) {
    console.error(
      `e2e-server: missing ${BUILT_WRANGLER_CONFIG}. Run \`npm run build\` before Playwright.`,
    );
    process.exit(1);
  }
}

// Recreates the isolated local persistence folder and applies all D1 migrations non-interactively.
function prepareDatabase() {
  rmSync(E2E_STATE_DIR, { recursive: true, force: true });
  mkdirSync(E2E_STATE_DIR, { recursive: true });

  const res = spawnSync(
    'npx',
    [
      'wrangler',
      'd1',
      'migrations',
      'apply',
      'DB',
      '--local',
      '--persist-to',
      E2E_STATE_DIR,
      '--config',
      BUILT_WRANGLER_CONFIG,
    ],
    {
      stdio: 'inherit',
      shell: process.platform === 'win32',
      // CI=true disables Wrangler's interactive (Y/n) migration prompt on local terminals too.
      env: { ...process.env, CI: 'true' },
    },
  );
  if (res.status !== 0) process.exit(res.status ?? 1);
}

// Starts Wrangler locally against the built bundle and mirrors output to server.log for email code lookup.
function startServer() {
  const logStream = createWriteStream(E2E_LOG_FILE, { flags: 'a' });
  const child = spawn(
    'npx',
    [
      'wrangler',
      'dev',
      '--config',
      BUILT_WRANGLER_CONFIG,
      '--local',
      '--persist-to',
      E2E_STATE_DIR,
      '--ip',
      'localhost',
      '--port',
      PORT,
      '--var',
      `AUTH_SECRET:${E2E_AUTH_SECRET}`,
      ...(DEMO_MODE ? ['--var', 'DEMO_MODE:true'] : []),
      '--show-interactive-dev-session=false',
    ],
    {
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: process.platform === 'win32',
      env: { ...process.env, CI: 'true' },
    },
  );

  // Forward output both to the terminal (for debugging) and to server.log (for send_email path lookup).
  child.stdout.on('data', (chunk) => {
    process.stdout.write(chunk);
    logStream.write(chunk);
  });
  child.stderr.on('data', (chunk) => {
    process.stderr.write(chunk);
    logStream.write(chunk);
  });

  // Cleanly stop Wrangler when Playwright shuts down the webServer.
  const shutdown = (signal) => {
    child.kill(signal);
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  child.on('exit', (code) => {
    logStream.end();
    process.exit(code ?? 0);
  });
}

assertBuildExists();
prepareDatabase();
startServer();
