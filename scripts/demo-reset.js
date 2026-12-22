// Demo database reset & bootstrap script (ADR 0037). Permanent.
// Run by `npm run demo:reset` (remote demo DB in CI / manual) or `npm run demo:reset -- --local`
// (local developer trial, also aliased as `npm run seed:demo:local`).
//
// Safety guard: reads the target DB from `wrangler.toml`, queries `app_meta` for
// `env_kind = 'demo'`, and aborts immediately if it is anything else (unless `--bootstrap` is
// passed explicitly for initial provisioning of an empty database). Applies migrations, clears
// all tables (including `sessions`, `point_ledger`, and `savings_ledger` — strictly restricted
// to verified demo DBs here, never in Worker runtime code or migrations), loads the date-anchored
// baseline SQL from `scripts/demo-baseline.js`, and verifies Money Invariants I1–I7.
import { spawnSync } from 'node:child_process';
import { existsSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildDemoBaselineSql, DEMO_INVARIANTS_SQL } from './demo-baseline.js';
import { prodDatabaseConfigError, readWranglerConfig } from './wrangler-config.js';

/** Parses CLI flags for demo-reset.js. */
export function parseDemoResetArgs(argv) {
  const opts = {
    local: false,
    bootstrap: false,
    dryRun: false,
    skipMigrations: false,
    persistTo: '',
    config: 'wrangler.toml',
    anchorDate: undefined,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--local') opts.local = true;
    else if (arg === '--bootstrap') opts.bootstrap = true;
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--skip-migrations') opts.skipMigrations = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--persist-to') {
      const value = argv[++i];
      if (!value) throw new Error('--persist-to requires a directory path');
      opts.persistTo = value;
    } else if (arg === '--config') {
      const value = argv[++i];
      if (!value) throw new Error('--config requires a file path');
      opts.config = value;
    } else if (arg === '--anchor') {
      const value = argv[++i];
      if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        throw new Error('--anchor requires a YYYY-MM-DD date');
      }
      opts.anchorDate = value;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

/**
 * Extracts the first row from `wrangler d1 execute ... --json` stdout.
 * Wrangler outputs a JSON array like `[{ results: [{ ... }], success: true }]`.
 */
export function parseWranglerJsonFirstRow(stdout) {
  const trimmed = stdout.trim();
  const start = trimmed.indexOf('[');
  if (start === -1) throw new Error(`Unexpected wrangler JSON output: ${trimmed.slice(0, 200)}`);
  const parsed = JSON.parse(trimmed.slice(start));
  const first = Array.isArray(parsed) ? parsed[0] : null;
  const rows = Array.isArray(first?.results) ? first.results : [];
  return rows[0] ?? null;
}

/**
 * Validates the target database guard before wiping any table.
 * Returns an empty string when safe to proceed, or an error message explaining why it refused.
 */
export function validateDemoTargetGuard({ envKind, userCount, bootstrap, local }) {
  if (envKind === 'demo') return '';
  if (!bootstrap) {
    const shown = envKind === null ? '(unset)' : JSON.stringify(envKind);
    return `Refusing to reset database: app_meta.env_kind is ${shown}, expected "demo". Pass --bootstrap only for initial provisioning of an empty demo database.`;
  }
  if (!local && userCount > 0) {
    return `Refusing to --bootstrap a non-empty remote database (${userCount} existing user(s)) where env_kind is not "demo".`;
  }
  return '';
}

/**
 * Checks the invariant summary row returned by `DEMO_INVARIANTS_SQL`.
 * Returns an array of failing invariant names (empty means all passed).
 */
export function findInvariantFailures(row) {
  if (!row || typeof row !== 'object') return ['missing_invariant_row'];
  const keys = [
    'i1_balance_mismatch',
    'i2_reserved_mismatch',
    'i3_negative_available',
    'i4_missing_chore_ledger',
    'i5_cap_exceeded',
    'i7_savings_mismatch',
  ];
  return keys.filter((k) => Number(row[k]) !== 0);
}

/** Builds base wrangler D1 targeting args (`--local` vs `--remote --env production`). */
export function buildTargetArgs(opts, cfg) {
  if (opts.local) {
    const args = ['DB', '--local', '--config', opts.config];
    if (opts.persistTo) args.push('--persist-to', opts.persistTo);
    return { dbName: 'DB', args };
  }
  const configError = prodDatabaseConfigError(cfg);
  if (configError) throw new Error(configError);
  return {
    dbName: cfg.prodDbName,
    args: [cfg.prodDbName, '--remote', '--env', 'production', '--config', opts.config],
  };
}

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const WRANGLER_BIN = join(REPO_ROOT, 'node_modules', 'wrangler', 'bin', 'wrangler.js');

function runWrangler(args, { capture = false } = {}) {
  // Invoke wrangler's JS entrypoint directly via `process.execPath` with `shell: false` so SQL
  // strings passed to `--command` are never mangled by Windows `cmd.exe` quoting and `--remote`
  // `--command --json` returns real SELECT rows (unlike `--file`, which uses bulk import stats).
  const useNodeBin = existsSync(WRANGLER_BIN);
  const res = spawnSync(
    useNodeBin ? process.execPath : 'npx',
    useNodeBin ? [WRANGLER_BIN, ...args] : ['wrangler', ...args],
    {
      stdio: capture ? ['ignore', 'pipe', 'pipe'] : 'inherit',
      encoding: 'utf8',
      shell: !useNodeBin && process.platform === 'win32',
      env: { ...process.env, CI: 'true' },
    },
  );
  if (res.status !== 0) {
    if (capture) {
      if (res.stderr) process.stderr.write(res.stderr);
      if (res.stdout) process.stdout.write(res.stdout);
    }
    throw new Error(`wrangler ${args.slice(0, 3).join(' ')} exited with code ${res.status ?? 1}`);
  }
  return res.stdout ?? '';
}

function printHelp() {
  console.log(`Usage: npm run demo:reset -- [options]

Resets a demo D1 database to the date-anchored synthetic household baseline (ADR 0037).
Aborts unless app_meta.env_kind = 'demo' (except with --bootstrap on initial empty setup).

Options:
  --local            Target local D1 instead of the remote [env.production] database
  --bootstrap        Allow initial provisioning when env_kind is not yet 'demo'
                     (remote --bootstrap still refuses if the users table is non-empty)
  --skip-migrations  Skip applying migrations/*.sql before seeding
  --anchor YYYY-MM-DD  Override the local anchor date (for deterministic testing)
  --persist-to <dir> Local D1 persistence directory (only with --local)
  --config <path>    Wrangler config file (default: wrangler.toml)
  --dry-run          Print target info and generated SQL without modifying any database
  -h, --help         Show this help message
`);
}

// Executes a read-only SELECT query via `--command --json` (returns actual query rows on both
// local and remote D1, unlike `--remote --file` which runs the bulk importer and returns stats).
function runWranglerQueryJson(targetArgs, sql) {
  const oneLine = sql.replace(/\s+/g, ' ').trim();
  const stdout = runWrangler(['d1', 'execute', ...targetArgs, '--json', '--command', oneLine], {
    capture: true,
  });
  return parseWranglerJsonFirstRow(stdout);
}

// Executes a multi-statement SQL script via a temporary `--file` (uses D1's fast bulk importer).
function runWranglerSqlFile(targetArgs, sql) {
  const tmpFile = join(
    tmpdir(),
    `family-chores-demo-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2)}.sql`,
  );
  try {
    writeFileSync(tmpFile, sql, { encoding: 'utf8', mode: 0o600 });
    return runWrangler(['d1', 'execute', ...targetArgs, '--file', tmpFile]);
  } finally {
    rmSync(tmpFile, { force: true });
  }
}

function main() {
  const opts = parseDemoResetArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  const baseline = buildDemoBaselineSql({ anchorDate: opts.anchorDate });
  if (opts.dryRun) {
    console.log(
      `-- dry-run: target=${opts.local ? 'local' : 'remote'} bootstrap=${opts.bootstrap} baselineDate=${baseline.baselineDate}`,
    );
    process.stdout.write(baseline.sql);
    return;
  }

  const cfg = opts.local ? null : readWranglerConfig(opts.config);
  const target = buildTargetArgs(opts, cfg);

  // 1. Apply migrations first so app_meta and every table exist (including on fresh --bootstrap).
  if (!opts.skipMigrations) {
    console.log(
      `demo-reset: applying migrations to ${target.dbName} (${opts.local ? 'local' : 'remote'})...`,
    );
    runWrangler(['d1', 'migrations', 'apply', ...target.args]);
  }

  // 2. Verify env_kind = 'demo' safety guard before touching any rows.
  const guardRow = runWranglerQueryJson(
    target.args,
    `SELECT (SELECT value FROM app_meta WHERE key = 'env_kind') AS env_kind, (SELECT COUNT(*) FROM users) AS user_count;`,
  );
  const envKind = guardRow?.env_kind ?? null;
  const userCount = Number(guardRow?.user_count ?? 0);
  const guardError = validateDemoTargetGuard({
    envKind,
    userCount,
    bootstrap: opts.bootstrap,
    local: opts.local,
  });
  if (guardError) throw new Error(guardError);

  // 3. Load reset + date-anchored baseline SQL.
  console.log(
    `demo-reset: resetting ${target.dbName} to baseline ${baseline.baselineDate} (today=${baseline.todayYmd})...`,
  );
  runWranglerSqlFile(target.args, baseline.sql);

  // 4. Verify Money Invariants I1–I7 against the newly seeded database.
  const invRow = runWranglerQueryJson(target.args, DEMO_INVARIANTS_SQL);
  const failures = findInvariantFailures(invRow);
  if (failures.length > 0) {
    throw new Error(
      `Money invariant verification failed after demo reset: ${failures.join(', ')} (${JSON.stringify(invRow)})`,
    );
  }
  console.log(
    `demo-reset: ok (env_kind=demo, baseline=${baseline.baselineDate}, invariants I1-I7 verified).`,
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (err) {
    console.error(`demo-reset: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
