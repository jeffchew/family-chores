// Production deploy. Permanent. Run by `npm run deploy`, which Cloudflare Workers Builds calls
// after `npm run build` on every push to `main`.
//
// What it does: applies pending D1 migrations to the production database, then deploys the
// Worker that scripts/build.js built. Migrations go first so new code never runs against an
// old schema (ADR 0004).
//
// Why it is so strict: a deploy that hits the wrong database is the worst failure this project
// can have, so it refuses to continue unless every check below passes.
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { chooseEnv } from './cf-env.js';
import { isPlaceholderValue, readWranglerConfig } from './wrangler-config.js';

const cfg = readWranglerConfig();
if (
  isPlaceholderValue(cfg.prodWorkerName) ||
  isPlaceholderValue(cfg.prodDbName) ||
  isPlaceholderValue(cfg.prodDbId)
) {
  console.error(
    'deploy: wrangler.toml [env.production] is still using placeholder values. Configure your Worker name and D1 database ID first.',
  );
  process.exit(1);
}

// Check 1: only the production branch may deploy.
if (chooseEnv() !== 'production') {
  console.error('deploy: refusing to deploy, not the production branch.');
  process.exit(1);
}
// Check 2: the build must really be the production one. Read the config that was built, not
// wrangler.toml, because that is what `wrangler deploy` will use.
// The build output folder is named after the top-level worker, so follow the same redirect
// file wrangler uses instead of hard-coding the path.
const redirect = JSON.parse(readFileSync('.wrangler/deploy/config.json', 'utf8'));
const built = JSON.parse(readFileSync(resolve('.wrangler/deploy', redirect.configPath), 'utf8'));
const prodDb = built.d1_databases?.[0]?.database_name;
if (built.name !== cfg.prodWorkerName || prodDb !== cfg.prodDbName) {
  console.error(
    `deploy: built config is "${built.name}" / "${prodDb}", expected ${cfg.prodWorkerName} / ${cfg.prodDbName}. Rebuild first.`,
  );
  process.exit(1);
}
// Runs a wrangler command and returns its exit code (1 if it could not start).
const run = (args) =>
  spawnSync('npx', ['wrangler', ...args], {
    stdio: 'inherit',
    shell: process.platform === 'win32',
  }).status ?? 1;
// d1 commands read wrangler.toml, not the built config, so the top-level (staging) database
// would be used without --env. Naming the production database as well means a wrong
// resolution fails loudly instead of migrating staging.
console.log(`deploy: applying migrations to ${prodDb} (remote)`);
const migrated = run(['d1', 'migrations', 'apply', prodDb, '--remote', '--env', 'production']);
if (migrated !== 0) process.exit(migrated);
// Only deploy the Worker if migrations succeeded. process.exit passes wrangler's exit code on.
process.exit(run(['deploy']));
