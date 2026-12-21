// Deploy script. Permanent. Run by `npm run deploy`, which Cloudflare Workers Builds calls
// after `npm run build` on every push to `main` (staging) or `release` (production).
//
// What it does: applies pending D1 migrations to the target database, then deploys the
// Worker that scripts/build.js built. Migrations go first so new code never runs against an
// old schema (ADR 0004, ADR 0042).
//
// Staging path: used on every `main` push. Migrates the staging D1, deploys the staging Worker.
// Production path: used only on `release` pushes. Migrates production D1, deploys the production
// Worker. It also refuses placeholder production values.
//
// Why it is so strict: a deploy that hits the wrong database is the worst failure this project
// can have, so on both paths it refuses to continue unless the built config names the Worker and
// database that belong to the chosen environment.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { STAGING_DEPLOYS, chooseEnv } from './cf-env.js';
import { builtConfigError, isPlaceholderValue, readWranglerConfig } from './wrangler-config.js';

const cfg = readWranglerConfig();
const env = chooseEnv();
const isProduction = env === 'production';

// The public template has no staging Worker (ADR 0042 section 9): only the production branch deploys.
if (!isProduction && !STAGING_DEPLOYS) {
  console.error('deploy: refusing to deploy, not the production branch.');
  process.exit(1);
}

const workerName = isProduction ? cfg.prodWorkerName : cfg.stagingWorkerName;
const dbName = isProduction ? cfg.prodDbName : cfg.stagingDbName;

if (
  isProduction &&
  (isPlaceholderValue(workerName) || isPlaceholderValue(dbName) || isPlaceholderValue(cfg.prodDbId))
) {
  console.error(
    'deploy: wrangler.toml [env.production] is still using placeholder values. Configure your Worker name and D1 database ID first.',
  );
  process.exit(1);
}

// The build must really be the chosen environment's. Read the config that was built, not
// wrangler.toml, because that is what `wrangler deploy` will use.
// The build output folder is named after the top-level worker, so follow the same redirect
// file wrangler uses instead of hard-coding the path.
const redirect = JSON.parse(readFileSync('.wrangler/deploy/config.json', 'utf8'));
const built = JSON.parse(readFileSync(resolve('.wrangler/deploy', redirect.configPath), 'utf8'));
const mismatch = builtConfigError(built, workerName, dbName);
if (mismatch) {
  console.error(`deploy: ${mismatch}`);
  process.exit(1);
}

// Runs a wrangler command and returns its exit code (1 if it could not start).
const run = (args) =>
  spawnSync('npx', ['wrangler', ...args], {
    stdio: 'inherit',
    shell: process.platform === 'win32',
  }).status ?? 1;

// d1 commands read wrangler.toml, not the built config. Staging is the top-level database, so no
// --env is needed. Production names its database and --env, so a wrong resolution fails loudly
// instead of migrating staging.
console.log(`deploy: applying migrations to ${dbName} (${env}, remote)`);
const migrated = run(
  isProduction
    ? ['d1', 'migrations', 'apply', dbName, '--remote', '--env', 'production']
    : ['d1', 'migrations', 'apply', dbName, '--remote'],
);
if (migrated !== 0) process.exit(migrated);
// Only deploy the Worker if migrations succeeded. process.exit passes wrangler's exit code on.
process.exit(run(['deploy']));
