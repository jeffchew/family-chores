export interface DemoResetArgs {
  local: boolean;
  bootstrap: boolean;
  dryRun: boolean;
  skipMigrations: boolean;
  persistTo: string;
  config: string;
  anchorDate: string | undefined;
  help: boolean;
}

export declare function parseDemoResetArgs(argv: string[]): DemoResetArgs;
export declare function parseWranglerJsonFirstRow(stdout: string): Record<string, unknown> | null;
export declare function validateDemoTargetGuard(opts: {
  envKind: string | null;
  userCount: number;
  bootstrap: boolean;
  local: boolean;
}): string;
export declare function findInvariantFailures(row: Record<string, unknown> | null): string[];
export declare function buildTargetArgs(
  opts: Pick<DemoResetArgs, 'local' | 'config' | 'persistTo'>,
  cfg: { prodDbName: string; prodDbId: string } | null,
): { dbName: string; args: string[] };
