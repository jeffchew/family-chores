// Build entry point. Permanent. Run by `npm run build`, by CI, and by Cloudflare Workers Builds.
//
// Why it exists: the same code builds for staging and production, and the only difference is
// which Cloudflare environment (and so which D1 database) gets bound. This wrapper chooses the
// environment with chooseEnv() and then runs the normal Vite build, so a build can never bind
// production data by accident (ADR 0004).
import { spawnSync } from 'node:child_process';
import { chooseEnv } from './cf-env.js';

const env = chooseEnv();
console.log(`build: Cloudflare environment = ${env}`);

// CLOUDFLARE_ENV is read by the Cloudflare Vite plugin. An empty value means the top-level
// config in wrangler.toml, which is staging.
const result = spawnSync('npx', ['vite', 'build'], {
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env: { ...process.env, CLOUDFLARE_ENV: env === 'production' ? 'production' : '' },
});

// Pass the build's exit code through so CI and Workers Builds fail when the build fails.
process.exit(result.status ?? 1);
