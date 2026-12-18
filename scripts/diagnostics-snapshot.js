// Fetches the read-only, PII-free production diagnostics snapshot. Permanent.
// Run by `npm run diagnostics -- [--since YYYY-MM-DD] [--url <origin>] [--out <path>]`.
//
// Reads DIAGNOSTICS_TOKEN from the environment or gitignored `.dev.vars` so the token never needs
// to appear on the command line or in shell history.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { readConfiguredAppUrl } from './wrangler-config.js';

const TIMEOUT_MS = 15_000;

function readFromDevVars(targetKey) {
  const devVarsPath = resolve('.dev.vars');
  if (!existsSync(devVarsPath)) return null;
  const lines = readFileSync(devVarsPath, 'utf8').split(/\r?\n/);
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    if (key !== targetKey) continue;
    let value = trimmed.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    return value || null;
  }
  return null;
}

function defaultOrigin() {
  return process.env.APP_URL?.trim() || readFromDevVars('APP_URL') || readConfiguredAppUrl();
}

function parseArgs(argv) {
  const opts = { since: '', url: '', out: '' };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--since') opts.since = argv[++i] ?? '';
    else if (arg === '--url') opts.url = argv[++i] ?? '';
    else if (arg === '--out') opts.out = argv[++i] ?? '';
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const origin = opts.url.trim() || defaultOrigin();
  if (!origin) {
    console.error(
      'diagnostics: pass --url <https://...> or set APP_URL in environment / .dev.vars.',
    );
    process.exit(1);
  }
  const token = process.env.DIAGNOSTICS_TOKEN?.trim() || readFromDevVars('DIAGNOSTICS_TOKEN');
  if (!token) {
    console.error(
      'diagnostics: DIAGNOSTICS_TOKEN not found in environment or .dev.vars. See docs/runbook.md.',
    );
    process.exit(1);
  }

  const endpoint = new URL('/api/diagnostics/snapshot', origin);
  if (opts.since) endpoint.searchParams.set('since', opts.since);

  const res = await fetch(endpoint, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  const text = await res.text();
  if (!res.ok) {
    console.error(`diagnostics: HTTP ${res.status}: ${text}`);
    process.exit(1);
  }

  const pretty = JSON.stringify(JSON.parse(text), null, 2);
  if (opts.out) {
    const outPath = resolve(opts.out);
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, `${pretty}\n`, 'utf8');
    console.log(`diagnostics: saved snapshot to ${outPath}`);
  } else {
    console.log(pretty);
  }
}

main().catch((err) => {
  console.error(`diagnostics: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
