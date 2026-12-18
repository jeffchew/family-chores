// Environment chooser shared by scripts/build.js and scripts/deploy.js. Permanent.
//
// Why it exists: one function decides "production or staging" so the build and the deploy can
// never disagree about it (ADR 0004).

/**
 * Returns 'production' or 'staging'.
 *
 * Fail safe: anything that is not clearly the production branch gets staging.
 * - On Cloudflare Workers Builds, WORKERS_CI_BRANCH holds the branch name. Only `main` is
 *   production. Confirmed in the Phase 1 spike (ADR 0004).
 * - Everywhere else (local runs, GitHub Actions) it is staging, unless CLOUDFLARE_ENV is
 *   explicitly set to `production`.
 */
export function chooseEnv() {
  const branch = process.env.WORKERS_CI_BRANCH;
  if (branch !== undefined) return branch === 'main' ? 'production' : 'staging';
  return process.env.CLOUDFLARE_ENV === 'production' ? 'production' : 'staging';
}
