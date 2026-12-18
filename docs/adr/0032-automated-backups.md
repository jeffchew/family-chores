# ADR 0032: Automated weekly encrypted D1 backups

Status: **Accepted.**

## Context

[ADR 0002](0002-hosting-and-budget.md) relied on D1 Time Travel (7 days) plus a manual `npm run backup`. The manual export only happens when the owner remembers, and it needs an interactive `wrangler login` as the account owner. The owner wants unattended backups, a login that can do only this job, a retention limit, and a $0/month cost.

## Decision

A scheduled GitHub Actions workflow, [`.github/workflows/backup.yml`](../../.github/workflows/backup.yml), does the backup.

- **Schedule: weekly** (Sundays 08:00 UTC), plus a manual **Run workflow** button. Time Travel already covers the last 7 days, so a daily export that keeps only the newest few would reach back _less_ far than what already exists. Weekly exports keeping the newest 4 reach back about a month, which is the gap Time Travel leaves. Data changes slowly (a few family members), so weekly is enough.
- **Export:** the workflow runs the same `npm run backup` used by hand, so there is one export code path.
- **Encryption:** the dump holds real emails, balances and history, so it is encrypted with [`age`](https://github.com/FiloSottile/age) before it leaves the runner. Only the **public** key is stored in GitHub (repository variable `BACKUP_AGE_PUBLIC_KEY`). The private key lives only in the owner's password manager, so a leaked GitHub token or secret cannot decrypt old backups. The workflow refuses to upload if the variable is missing.
- **Storage:** workflow artifacts in this repository. No new account, no new credentials, no card on file, and it sits outside Cloudflare, so losing the Cloudflare account does not lose the backups.
- **Retention:** `BACKUP_KEEP` (default `4`) at the top of the workflow. After a _successful_ upload, a prune step deletes all but the newest N artifacts named `d1-backup-*`. A failed export never deletes anything. Artifacts also carry `retention-days: 90` as a backstop (GitHub's maximum).
- **Functional ID:** a dedicated Cloudflare API token, used by nothing else, with the single permission **Account > D1 > Edit** on this account only, plus an expiry date. It is stored as the GitHub secret `CLOUDFLARE_API_TOKEN` (with `CLOUDFLARE_ACCOUNT_ID`). It is not the owner's login, so the owner's session is never stored in GitHub. The job's `GITHUB_TOKEN` is limited to `contents: read` and `actions: write` (needed only to delete old artifacts).
- **Failure alerts:** a failed scheduled run emails the repository owner through GitHub's default workflow notifications. No extra service.

## Consequences

- **Token is wider than the job.** Cloudflare scopes D1 permissions to the whole account, not to one database, and the export API needs Edit rather than Read. The token could therefore modify any D1 database on the account. Mitigations: the account holds only this project's databases, the token expires and is rotated (see the runbook), and the secret is only readable by workflows on this repository.
- **Artifacts are tied to the repository.** Deleting the repository deletes the backups. An occasional manual download kept in a password manager or on an encrypted drive remains a good second copy (see the runbook).
- **Scheduled workflows pause** after 60 days without repository activity on public repositories. This repository is private and active, but if the repo is ever made public and goes quiet, re-enable the workflow.
- **Cost:** about one minute of Actions time per week and about 100 KB of artifact storage per backup, far inside the free allowance. The Actions spending limit stays at `$0`.
- Backups taken by hand with `npm run backup` still work unchanged and are still recommended before risky deploys ([runbook](../runbook.md#when-to-take-a-backup)).
