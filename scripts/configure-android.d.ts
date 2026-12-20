// Type declarations for scripts/configure-android.js so tests can import it. Permanent.
export interface AndroidConfigArgs {
  appId: string;
  url: string;
  name: string;
  dryRun: boolean;
  help: boolean;
}

export interface AndroidConfig {
  appId: string;
  url: string;
  name: string;
}

export function parseAndroidConfigArgs(argv: string[], env?: NodeJS.ProcessEnv): AndroidConfigArgs;
export function validateAndroidConfig(opts: {
  appId?: string;
  url?: string;
  name?: string;
}): AndroidConfig;
export function updateAndroidShell(rootDir: string, cfg: AndroidConfig): void;
