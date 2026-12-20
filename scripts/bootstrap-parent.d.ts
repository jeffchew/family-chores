// Type declarations for scripts/bootstrap-parent.js so tests can import it. Permanent.
export interface BootstrapOptions {
  name: string;
  email: string;
  local: boolean;
  dryRun: boolean;
  help: boolean;
}

export function parseBootstrapArgs(argv: string[]): BootstrapOptions;
export function buildBootstrapSql(
  opts: { name?: string | null; email?: string | null },
  nowSec?: number,
): string;
