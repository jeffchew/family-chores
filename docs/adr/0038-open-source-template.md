# ADR 0038: Open-source as a self-hostable single-family template

Status: **Implemented.**

This is the public edition of the decision. `scripts/sync-template.js` publishes it as
`docs/adr/0038-open-source-template.md` in the public template repository. The maintainer's private
household repository keeps a longer internal record.

## Context

[ADR 0033](../adr/0033-not-monetizing.md) decided against monetizing Family Chores or publishing it to the Apple App Store and Google Play because of multi-tenancy complexity, COPPA/GDPR-K compliance, store fees, and ongoing support burden. It listed open-sourcing as a self-hostable template as a reasonable future option.

The app is feature-complete and proven in daily household use, and it runs on $0/month free tiers. Sharing it as a **self-hostable single-family template** lets other parents and self-hosters use it without reversing ADR 0033:

- **No multi-tenancy or SaaS hosting:** each household deploys its own isolated Cloudflare Worker and D1 database under its own account.
- **No COPPA/GDPR-K or app-store liability:** the author never hosts, stores, or processes other families' children's data.
- **No hosting cost or support SLA:** maintenance stays best-effort.

## Decision

Publish Family Chores as an **AGPL-3.0-only GitHub Template Repository** for single-family self-hosting.

### 1. Repository topology

The maintainer runs a private household repository for the live family deployment (backups, signed APKs, household-specific sounds) and publishes generalized changes to this public template with `scripts/sync-template.js`. The public repository has a clean, single-commit history so no household data, personal commit messages, or third-party media can leak from history.

Each self-hoster clicks **Use this template** and creates a **private** repository, so their `wrangler.toml`, weekly backups, and signed APKs stay private. GitHub Actions artifacts on a public repository are downloadable by any signed-in GitHub user, so the backup workflow must never run in a public repository.

### 2. Configuration instead of hardcoded household values

Everything household-specific is configuration, so a self-hoster sets values in one place:

| Setting | Where |
|---|---|
| Sender address, app name, timezone, release repository | `EMAIL_FROM`, `APP_NAME`, `HOUSEHOLD_TIME_ZONE`, `GITHUB_REPO` in `wrangler.toml` |
| Database names and IDs | `wrangler.toml` (placeholders `REPLACE_WITH_STAGING_D1_ID` and `REPLACE_WITH_PRODUCTION_D1_ID`); scripts read them from there |
| Android package ID and site URL | `npm run android:configure` |
| First parent account | `npm run bootstrap:parent` |

### 3. Assets and licensing

- Reward and achievement sounds are synthesized with the Web Audio API, so the template ships no third-party audio. Families can add their own `.mp3` files ([public/sounds/README.md](../../public/sounds/README.md)).
- The license is **GNU AGPL-3.0-only**. Running it privately for your own household creates no extra obligations. Anyone who modifies it and operates it as a network service for others must publish their modified source under AGPL-3.0, which discourages closed-source SaaS or app-store wrappers.
- Tips are voluntary through Ko-fi (`.github/FUNDING.yml` and the README footer).

### 4. Scope

Single-household use is the supported shape. Multi-household hosting, monetization, and app-store publishing remain non-goals ([ADR 0033](../adr/0033-not-monetizing.md), [CONTRIBUTING.md](../../CONTRIBUTING.md)).

## Consequences

- Features land in the maintainer's household deployment first, then reach this template as generalized changes.
- Self-hosters need a Cloudflare account and a domain on Cloudflare (about $10/year if you do not own one) because the free `send_email` binding only sends from a Cloudflare-managed domain to verified recipients ([ADR 0001](../adr/0001-email-code-sign-in.md)).
- The setup walkthrough is in [docs/self-hosting.md](../self-hosting.md).
