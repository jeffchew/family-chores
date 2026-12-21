// Type declarations for scripts/wrangler-config.js so tests can import it. Permanent. Keep in
// sync with the exports of wrangler-config.js; checked by `npm run typecheck` through tests/.
export interface WranglerConfig {
  stagingWorkerName: string;
  stagingDbName: string;
  stagingDbId: string;
  prodWorkerName: string;
  prodDbName: string;
  prodDbId: string;
}

export function parseWranglerConfig(tomlText: string): WranglerConfig;
export function readWranglerConfig(path?: string): WranglerConfig;
export function isPlaceholderValue(value: string | undefined | null): boolean;
export function prodDatabaseConfigError(cfg: WranglerConfig): string;
export function builtConfigError(
  built: { name?: string; d1_databases?: { database_name?: string }[] } | null | undefined,
  expectedWorkerName: string,
  expectedDbName: string,
): string;
export function readConfiguredAppUrl(configPath?: string): string;
