// Minimal reader for wrangler.toml worker and D1 database names. Permanent.
//
// Why it exists: operational scripts (`deploy.js`, `backup-db.js`, `check-usage.js`,
// `bootstrap-parent.js`) previously hardcoded `family-chores` and `family-chores-prod`. Reading
// the configured names from `wrangler.toml` lets any self-hosted household name their own Worker
// and D1 databases while preserving the same strict deploy safety checks (ADR 0004, ADR 0038).
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const PLACEHOLDER_RE = /replace_with|your[-_]|changeme|<[^>]+>/i;

/**
 * Parses the relevant top-level and `[env.production]` Worker and D1 database names/IDs from a
 * `wrangler.toml` file without adding a third-party TOML dependency.
 */
export function parseWranglerConfig(tomlText) {
  let section = '';
  const result = {
    stagingWorkerName: '',
    stagingDbName: '',
    stagingDbId: '',
    prodWorkerName: '',
    prodDbName: '',
    prodDbId: '',
  };

  for (const rawLine of tomlText.split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    if (!line) continue;

    const sectionMatch = line.match(/^\[+([^\]]+)\]+$/);
    if (sectionMatch) {
      section = sectionMatch[1].trim();
      continue;
    }

    const kvMatch = line.match(/^([A-Za-z0-9_]+)\s*=\s*"([^"]*)"$/);
    if (!kvMatch) continue;
    const [, key, value] = kvMatch;

    if (section === '' && key === 'name') {
      result.stagingWorkerName = value;
    } else if (section === 'd1_databases') {
      if (key === 'database_name' && !result.stagingDbName) result.stagingDbName = value;
      if (key === 'database_id' && !result.stagingDbId) result.stagingDbId = value;
    } else if (section === 'env.production' && key === 'name') {
      result.prodWorkerName = value;
    } else if (section === 'env.production.d1_databases') {
      if (key === 'database_name' && !result.prodDbName) result.prodDbName = value;
      if (key === 'database_id' && !result.prodDbId) result.prodDbId = value;
    }
  }

  return result;
}

/** Reads and validates `wrangler.toml` (defaults to repo root). */
export function readWranglerConfig(path = 'wrangler.toml') {
  const abs = resolve(path);
  const text = readFileSync(abs, 'utf8');
  return parseWranglerConfig(text);
}

/** Returns true if a wrangler.toml value still looks like an unconfigured template placeholder. */
export function isPlaceholderValue(value) {
  return !value || PLACEHOLDER_RE.test(value);
}

/**
 * Returns an error message when the `[env.production]` D1 database in a parsed wrangler config is
 * still an unconfigured template placeholder, or an empty string when it is ready to use. Lets
 * scripts that talk to the remote production database stop with a clear message instead of asking
 * Cloudflare about a database that does not exist.
 */
export function prodDatabaseConfigError(cfg) {
  if (isPlaceholderValue(cfg.prodDbName) || isPlaceholderValue(cfg.prodDbId)) {
    return 'wrangler.toml [env.production] D1 database is not configured yet. Set database_name and database_id first (see docs/self-hosting.md).';
  }
  return '';
}

/**
 * Compares the built Worker config (the one `wrangler deploy` will use) with the Worker and D1
 * database names expected for the chosen environment. Returns an error message on a mismatch, or
 * an empty string when they agree. Used by `deploy.js` on both the staging and production paths
 * (ADR 0042).
 */
export function builtConfigError(built, expectedWorkerName, expectedDbName) {
  const builtDb = built?.d1_databases?.[0]?.database_name;
  if (built?.name === expectedWorkerName && builtDb === expectedDbName) return '';
  return `built config is "${built?.name}" / "${builtDb}", expected ${expectedWorkerName} / ${expectedDbName}. Rebuild first.`;
}

/**
 * Reads `server.url` from `android-app/capacitor.config.json` when present, giving operational
 * scripts (`notify-android-release.js`, `diagnostics-snapshot.js`) a household default without
 * hardcoding a personal domain in source code.
 */
export function readConfiguredAppUrl(configPath = 'android-app/capacitor.config.json') {
  const abs = resolve(configPath);
  if (!existsSync(abs)) return '';
  try {
    const parsed = JSON.parse(readFileSync(abs, 'utf8'));
    const url = typeof parsed?.server?.url === 'string' ? parsed.server.url.trim() : '';
    return url.replace(/\/+$/, '');
  } catch {
    return '';
  }
}
