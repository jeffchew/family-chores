// D1 database export and backup script. Permanent. Run by `npm run backup` (or directly with
// `node scripts/backup-db.js`).
//
// Why it exists: Cloudflare D1 Time Travel keeps 7 days on the Free plan (ADR 0002). Taking an
// explicit SQL export gives an offline backup you can store outside Cloudflare (for example in a
// password manager or encrypted drive) and lets you inspect or restore data later.
//
// Safety: exported files land inside `backups/` (gitignored) because production dumps contain
// real household emails and history and must never be committed to git.
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { prodDatabaseConfigError, readWranglerConfig } from './wrangler-config.js';

const WRANGLER_CONFIG = readWranglerConfig();
const PROD_DB_NAME = WRANGLER_CONFIG.prodDbName || 'family-chores-prod';
const LOCAL_DB_NAME = 'DB';

// Formats a UTC date as a filesystem-safe ISO timestamp: YYYY-MM-DDTHH-MM-SSZ.
export function formatBackupTimestamp(date = new Date()) {
  return date
    .toISOString()
    .replace(/\.\d{3}Z$/, 'Z')
    .replaceAll(':', '-');
}

// Parses CLI flags for backup-db.js into a structured options object.
export function parseBackupArgs(argv) {
  const opts = {
    local: false,
    out: '',
    noData: false,
    noSchema: false,
    dryRun: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--local') opts.local = true;
    else if (arg === '--no-data') opts.noData = true;
    else if (arg === '--no-schema') opts.noSchema = true;
    else if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--out') {
      const value = argv[++i];
      if (!value) throw new Error('--out requires a file path');
      opts.out = value;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if (opts.noData && opts.noSchema) {
    throw new Error('Cannot pass both --no-data and --no-schema');
  }
  return opts;
}

// Builds the wrangler d1 export command arguments and resolved output path.
// Always passes `-c wrangler.toml` so a stale `.wrangler/deploy/config.json` from a prior build
// cannot redirect the export to the wrong environment.
export function buildBackupPlan(opts, now = new Date()) {
  const label = opts.local ? 'local' : PROD_DB_NAME;
  const defaultOut = resolve('backups', `${label}-${formatBackupTimestamp(now)}.sql`);
  const outPath = opts.out ? resolve(opts.out) : defaultOut;
  const dbName = opts.local ? LOCAL_DB_NAME : PROD_DB_NAME;

  const args = ['wrangler', 'd1', 'export', dbName, '--config', 'wrangler.toml'];
  if (opts.local) {
    args.push('--local');
  } else {
    args.push('--remote', '--env', 'production');
  }
  if (opts.noData) args.push('--no-data');
  if (opts.noSchema) args.push('--no-schema');
  args.push('--output', outPath);

  return { dbName, outPath, args };
}

// Formats a byte count into a short human-readable string (B, KB, or MB).
function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

// Prints CLI usage instructions.
function printHelp() {
  console.log(`Usage: npm run backup -- [options]

Exports the Cloudflare D1 database to a timestamped SQL file inside backups/ (gitignored).
Defaults to the remote production database (${PROD_DB_NAME}).

Options:
  --local        Export the local dev D1 database instead of remote production
  --out <path>   Write the SQL dump to a custom path
  --no-data      Export schema only
  --no-schema    Export table data only
  --dry-run      Print the wrangler command without running it
  -h, --help     Show this help message
`);
}

// Runs the CLI workflow when invoked directly.
function main() {
  const opts = parseBackupArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  const plan = buildBackupPlan(opts);
  if (opts.dryRun) {
    console.log(`dry-run: npx ${plan.args.join(' ')}`);
    console.log(`output:  ${plan.outPath}`);
    return;
  }

  const configError = opts.local ? '' : prodDatabaseConfigError(WRANGLER_CONFIG);
  if (configError) throw new Error(configError);

  mkdirSync(dirname(plan.outPath), { recursive: true });
  console.log(
    `backup: exporting ${opts.local ? 'local D1' : `${plan.dbName} (remote production)`} -> ${plan.outPath}`,
  );
  const res = spawnSync('npx', plan.args, {
    stdio: 'inherit',
    shell: process.platform === 'win32',
  });
  if (res.status !== 0) {
    if (!opts.local) {
      console.error(
        'backup: export failed. If Wrangler is logged out, run `npx wrangler login`, retry, then `npx wrangler logout`.',
      );
    }
    process.exit(res.status ?? 1);
  }

  if (!existsSync(plan.outPath)) {
    console.error(`backup: expected output file was not created at ${plan.outPath}`);
    process.exit(1);
  }
  const size = statSync(plan.outPath).size;
  if (size === 0) {
    console.error(`backup: exported file is empty (${plan.outPath})`);
    process.exit(1);
  }

  const sha256 = createHash('sha256').update(readFileSync(plan.outPath)).digest('hex');
  console.log(`backup: ok (${formatBytes(size)}, sha256=${sha256})`);
  console.log(
    'backup: this file contains household data. Keep it out of git and store it in an encrypted backup.',
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (err) {
    console.error(`backup: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
