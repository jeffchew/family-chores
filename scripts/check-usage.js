// D1 free-tier usage and query analytics checker. Permanent. Run by `npm run usage` (or directly
// with `node scripts/check-usage.js`).
//
// Why it exists: docs/architecture.md section 6 and ADR 0002 commit the app to a $0/month free
// tier (500 MB D1 size, 5M rows read/day, 100k rows written/day). This script pulls live size and
// query insights from Cloudflare via Wrangler and prints a compact budget report so regressions
// are easy to spot.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { prodDatabaseConfigError, readWranglerConfig } from './wrangler-config.js';

const WRANGLER_CONFIG = readWranglerConfig();
const PROD_DB_NAME = WRANGLER_CONFIG.prodDbName || 'family-chores-prod';
const VALID_SORT_BY = new Set(['time', 'reads', 'writes', 'count']);

// Cloudflare D1 Free plan limits recorded in ADR 0002.
export const FREE_LIMITS = {
  dbSizeBytes: 500 * 1024 * 1024,
  rowsReadPerDay: 5_000_000,
  rowsWrittenPerDay: 100_000,
};

// Parses CLI flags for check-usage.js.
export function parseUsageArgs(argv) {
  const opts = {
    timePeriod: '1d',
    sortBy: 'reads',
    limit: 10,
    dryRun: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--dry-run') opts.dryRun = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--time-period') {
      const value = argv[++i];
      if (!value || !/^\d+[mhd]$/.test(value)) {
        throw new Error('--time-period must look like 1d, 7d, 30d, or 24h');
      }
      opts.timePeriod = value;
    } else if (arg === '--sort-by') {
      const value = argv[++i];
      if (!value || !VALID_SORT_BY.has(value)) {
        throw new Error(`--sort-by must be one of: ${[...VALID_SORT_BY].join(', ')}`);
      }
      opts.sortBy = value;
    } else if (arg === '--limit') {
      const value = Number(argv[++i]);
      if (!Number.isInteger(value) || value < 1 || value > 100) {
        throw new Error('--limit must be an integer between 1 and 100');
      }
      opts.limit = value;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

// Builds the two wrangler commands used to inspect D1 size and query analytics.
// Passes `--config wrangler.toml` so any built `.wrangler/deploy/config.json` cannot interfere.
export function buildUsageCommands(opts) {
  return {
    info: [
      'wrangler',
      'd1',
      'info',
      PROD_DB_NAME,
      '--config',
      'wrangler.toml',
      '--env',
      'production',
      '--json',
    ],
    insights: [
      'wrangler',
      'd1',
      'insights',
      PROD_DB_NAME,
      '--config',
      'wrangler.toml',
      '--env',
      'production',
      '--time-period',
      opts.timePeriod,
      '--sort-by',
      opts.sortBy,
      '--limit',
      String(opts.limit),
      '--json',
    ],
  };
}

// Formats a ratio as a percentage string with two decimal places.
function formatPct(value, limit) {
  if (!Number.isFinite(value) || !Number.isFinite(limit) || limit <= 0) return 'n/a';
  return `${((value / limit) * 100).toFixed(2)}%`;
}

// Formats a byte count in MB with two decimal places.
function formatMb(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

// Normalizes the query insights array across Wrangler JSON output shapes.
function extractInsightRows(payload) {
  if (Array.isArray(payload)) return payload;
  if (payload && Array.isArray(payload.queries)) return payload.queries;
  if (payload && Array.isArray(payload.result)) return payload.result;
  return [];
}

// Truncates and flattens a SQL string so each insight prints on a single tidy line.
function summarizeSql(sql, maxLen = 76) {
  const compact = String(sql ?? '')
    .replace(/\s+/g, ' ')
    .trim();
  if (compact.length <= maxLen) return compact;
  return `${compact.slice(0, maxLen - 1)}…`;
}

// Renders a human-readable budget report from parsed `d1 info` and `d1 insights` JSON payloads.
export function formatUsageReport(info, insightsPayload, opts) {
  const lines = [`D1 usage report: ${PROD_DB_NAME} (period: ${opts.timePeriod})`, ''];

  const sizeBytes = Number(info?.database_size ?? info?.file_size ?? NaN);
  if (Number.isFinite(sizeBytes)) {
    lines.push(
      `Database size:   ${formatMb(sizeBytes)} / ${formatMb(FREE_LIMITS.dbSizeBytes)} (${formatPct(sizeBytes, FREE_LIMITS.dbSizeBytes)})`,
    );
  }
  if (info?.num_tables !== undefined) {
    lines.push(`Tables:          ${info.num_tables}`);
  }
  if (Number.isFinite(Number(info?.rows_read_24h))) {
    const read24h = Number(info.rows_read_24h);
    lines.push(
      `Rows read (24h): ${read24h.toLocaleString('en-US')} / ${FREE_LIMITS.rowsReadPerDay.toLocaleString('en-US')} (${formatPct(read24h, FREE_LIMITS.rowsReadPerDay)})`,
    );
  }
  if (Number.isFinite(Number(info?.rows_written_24h))) {
    const written24h = Number(info.rows_written_24h);
    lines.push(
      `Rows writ (24h): ${written24h.toLocaleString('en-US')} / ${FREE_LIMITS.rowsWrittenPerDay.toLocaleString('en-US')} (${formatPct(written24h, FREE_LIMITS.rowsWrittenPerDay)})`,
    );
  }

  const rows = extractInsightRows(insightsPayload);
  lines.push('', `Top ${opts.limit} queries by ${opts.sortBy}:`);
  if (rows.length === 0) {
    lines.push('  (no query analytics returned for this period)');
  } else {
    let totalRead = 0;
    let totalWritten = 0;
    let totalCount = 0;
    for (const row of rows) {
      const count = Number(row?.count ?? 0);
      const reads = Number(row?.total?.rowsRead ?? row?.rows_read ?? 0);
      const writes = Number(row?.total?.rowsWritten ?? row?.rows_written ?? 0);
      const avgMs = Number(row?.avg?.timeMs ?? row?.avg_time_ms ?? NaN);
      totalCount += count;
      totalRead += reads;
      totalWritten += writes;
      const msLabel = Number.isFinite(avgMs) ? `${avgMs.toFixed(1)}ms` : 'n/a';
      lines.push(
        `  - count=${count} read=${reads} write=${writes} avg=${msLabel} | ${summarizeSql(row?.query)}`,
      );
    }
    lines.push(
      '',
      `Shown query totals (${opts.timePeriod}): count=${totalCount.toLocaleString('en-US')}, rows_read=${totalRead.toLocaleString('en-US')} (${formatPct(totalRead, FREE_LIMITS.rowsReadPerDay)} of 1-day cap), rows_written=${totalWritten.toLocaleString('en-US')} (${formatPct(totalWritten, FREE_LIMITS.rowsWrittenPerDay)} of 1-day cap)`,
    );
  }

  lines.push(
    '',
    'Also check the Cloudflare dashboard for Worker requests (100k/day) and Workers Builds minutes (3,000/month).',
  );
  return lines.join('\n');
}

// Runs a wrangler JSON command and returns the parsed object, throwing a clear error on failure.
function runWranglerJson(args) {
  const res = spawnSync('npx', args, {
    encoding: 'utf8',
    shell: process.platform === 'win32',
  });
  if (res.status !== 0) {
    const detail = (res.stderr || res.stdout || '').trim();
    throw new Error(
      `wrangler exited ${res.status ?? 1}. If logged out, run \`npx wrangler login\`, retry, then \`npx wrangler logout\`.\n${detail}`,
    );
  }
  const text = (res.stdout || '').trim();
  // Wrangler occasionally prints a warning line before JSON; parse from the first { or [.
  const jsonStart = text.search(/[{[]/);
  if (jsonStart === -1) {
    throw new Error(`Unexpected non-JSON output from wrangler: ${text.slice(0, 200)}`);
  }
  return JSON.parse(text.slice(jsonStart));
}

// Prints CLI usage instructions.
function printHelp() {
  console.log(`Usage: npm run usage -- [options]

Checks production D1 size and query analytics against Cloudflare Free plan limits (ADR 0002).

Options:
  --time-period <p>  Look-back window for insights (default: 1d; e.g. 1d, 7d, 30d)
  --sort-by <field>  Sort top queries by: reads (default), writes, time, count
  --limit <n>        Number of top queries to show (1-100, default: 10)
  --dry-run          Print the wrangler commands without contacting Cloudflare
  -h, --help         Show this help message
`);
}

// Runs the CLI workflow when invoked directly.
function main() {
  const opts = parseUsageArgs(process.argv.slice(2));
  if (opts.help) {
    printHelp();
    return;
  }

  const cmds = buildUsageCommands(opts);
  if (opts.dryRun) {
    console.log(`dry-run info:     npx ${cmds.info.join(' ')}`);
    console.log(`dry-run insights: npx ${cmds.insights.join(' ')}`);
    return;
  }

  const configError = prodDatabaseConfigError(WRANGLER_CONFIG);
  if (configError) throw new Error(configError);

  const info = runWranglerJson(cmds.info);
  let insights = [];
  try {
    insights = runWranglerJson(cmds.insights);
  } catch (err) {
    console.error(
      `usage: warning: d1 insights failed (experimental command): ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  console.log(formatUsageReport(info, insights, opts));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (err) {
    console.error(`usage: ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}
