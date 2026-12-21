// Environment chooser shared by scripts/build.js and scripts/deploy.js. Permanent.
//
// Why it exists: one function decides "production or staging" so the build and the deploy can
// never disagree about it (ADR 0004, ADR 0042).

// The branch that means production. Cloudflare Workers Builds deploys it with the production
// Worker and database. Private repository: `release`, moved only by a tagged release (ADR 0042).
// The public template export rewrites this to `main` (scripts/sync-template.js, ADR 0042 section 9).
export const PRODUCTION_BRANCH = 'main';

// Whether a staging branch deploys to a staging Worker. The private repository deploys `main` to
// staging (ADR 0042). The public template export sets this to false, so only the production branch
// deploys, as in ADR 0004.
export const STAGING_DEPLOYS = false;

/**
 * Returns 'production' or 'staging'.
 *
 * Fail safe: anything that is not clearly the production branch gets staging.
 * - On Cloudflare Workers Builds, WORKERS_CI_BRANCH holds the branch name. Only
 *   PRODUCTION_BRANCH is production. Confirmed in the spikes (ADR 0004, ADR 0042).
 * - Everywhere else (local runs, GitHub Actions) it is staging, unless CLOUDFLARE_ENV is
 *   explicitly set to `production`.
 */
export function chooseEnv() {
  const branch = process.env.WORKERS_CI_BRANCH;
  if (branch !== undefined) return branch === PRODUCTION_BRANCH ? 'production' : 'staging';
  return process.env.CLOUDFLARE_ENV === 'production' ? 'production' : 'staging';
}
