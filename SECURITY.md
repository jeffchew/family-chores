# Security policy

## Reporting a vulnerability

Please **do not** report security problems in public issues, discussions, or pull requests.

Report them privately through GitHub's [private vulnerability reporting](https://github.com/jeffchew/family-chores/security/advisories/new) (the **Security** tab, then **Report a vulnerability**). Include:

- What the problem is and what an attacker could do with it (for example, a kid reading a sibling's data, signing in as someone else, or changing a balance).
- Steps to reproduce, ideally against a local dev setup (`npm run dev`).
- The commit your copy is based on.

This is a best-effort, spare-time project with no formal response time. You can expect an acknowledgement within a couple of weeks, and fixes for confirmed problems as soon as practical. Please give a reasonable amount of time for a fix before disclosing publicly.

## Supported versions

Only the latest commit on `main` of the template is supported. If you deployed from an older copy, pull in the fix from the template (or re-sync your repository) when one is released.

## What is in scope

- Authentication and sessions (email codes, session cookies, device sign-out).
- Authorization, especially sibling isolation (a kid must only see and change their own data) and parent-only routes.
- The points ledger, rewards, transfers, savings, and Time Vault money logic.
- The Worker API, security headers, and the optional Gemini assistant (for example, prompt injection that reveals another kid's data).
- Setup scripts and GitHub Actions workflows shipped in the template.

Out of scope: problems in your own Cloudflare, GitHub, Google, or Firebase account configuration, denial-of-service against free-tier limits, and issues in third-party dependencies that are already publicly tracked upstream.

## Advice for self-hosters

- **Keep your own deployment repository private.** When you click **Use this template**, choose **Private**. Your repository holds your `wrangler.toml` (database IDs, email sender), and, if you enable them, weekly database backups and signed Android APKs. GitHub Actions artifacts and Releases on a public repository can be downloaded by anyone.
- **Never commit secrets.** Store them with `npx wrangler secret put` (Cloudflare) or in GitHub Actions secrets. `.dev.vars` and `seed.local.*` are gitignored for local use only.
- **Use a strong, unique `AUTH_SECRET`** in production (for example, `openssl rand -hex 32`). Rotating it signs every device out.
- **Encrypt backups.** The backup workflow refuses to upload a dump unless an `age` public key is configured. Keep the private key in a password manager, never in the repository.
- **Stay up to date** with fixes from the template, and sign out lost devices from **Manage people** right away.
