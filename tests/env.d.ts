// Type declarations for the test environment. Permanent. Type checking only, no runtime code.
//
// Why: `TEST_MIGRATIONS` is a binding that exists only under Vitest (vitest.config.ts adds it).
// It is not in wrangler.toml, so the generated `Env` type does not know about it. Declaring it
// here keeps tests type-safe without adding a fake binding to the real Worker config.
import type { D1Migration } from 'cloudflare:test';

declare global {
  namespace Cloudflare {
    interface Env {
      // Parsed contents of migrations/*.sql, supplied by vitest.config.ts.
      TEST_MIGRATIONS: D1Migration[];
      // Throwaway signing key for tests (the real AUTH_SECRET is a Worker secret, bindings.ts).
      AUTH_SECRET: string;
    }
  }
}
