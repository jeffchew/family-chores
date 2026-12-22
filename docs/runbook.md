# Operations runbook

Practical day-2 guide for running Family Chores on the $0/month free tier ([ADR 0002](adr/0002-hosting-and-budget.md)). For architecture and invariants see [architecture.md](architecture.md); for Android APK builds see [android-app.md](android-app.md).

## 1. Quick reference

| Item | Value |
|---|---|
| Live app | `https://chores.example.com` |
| Health check | `GET https://chores.example.com/api/health` (returns `{"ok":true,"schemaPhase":"5"}`) |
| Production Worker | `family-chores` |
| Production D1 database | `family-chores-prod` (`<your-production-d1-id>`) |
| Sender email | `noreply@example.com` (Cloudflare Email Service `send_email` binding, [ADR 0001](adr/0001-email-code-sign-in.md)) |
| Android app ID | `com.example.chores` ([ADR 0024](adr/0024-android-app.md), [ADR 0028](adr/0028-push-notifications.md)) |
| Deploy trigger | Every push to `main` via Cloudflare Workers Builds (`npm run build` then `npm run deploy`) |

**Wrangler login hygiene:** Keep Wrangler logged out between operational tasks. When a command below needs Cloudflare access, sign in with `npx wrangler login`, run the command, and sign back out with `npx wrangler logout`.

**Budget rule:** Never click "Purchase Workers Paid", never onboard Cloudflare Email Sending, and never attach a billing account to the Firebase Spark project. Fix queries or usage rather than upgrading a plan.

**DNS caveat:** `example.com` has a zone-level Redirect Rule scoped to the apex and `www` only. Check zone rules before adding any new hostname on `example.com` ([ADR 0004](adr/0004-deploy-pipeline.md)).

## 2. Routine checks (weekly or monthly)

### Automated D1 check

Run the usage script to compare database size and top queries against the Free plan limits (500 MB DB size, 5M rows read/day, 100k rows written/day):

```sh
npx wrangler login
npm run usage
# Optional: inspect a 7-day window or sort by writes
npm run usage -- --time-period 7d --sort-by writes --limit 15
npx wrangler logout
```

### Read-only diagnostics snapshot (no Wrangler login, no PII)

To inspect live chore templates, assignments, badges, challenges, applied migrations, and recent submission metadata without `wrangler login` or decrypting a full backup, set a dedicated `DIAGNOSTICS_TOKEN` Worker secret once and keep the same token in gitignored `.dev.vars`:

```sh
# One-time setup: generate a random token, upload to Cloudflare, and add DIAGNOSTICS_TOKEN=<token> to .dev.vars
npx wrangler login
npx wrangler secret put DIAGNOSTICS_TOKEN --env production --config wrangler.toml
npx wrangler logout

# Fetch a PII-free snapshot (defaults to submissions from the last 30 days)
npm run diagnostics -- --since 2026-12-15
```

`GET /api/diagnostics/snapshot` is strictly read-only, fails closed with `401` when `DIAGNOSTICS_TOKEN` is unset, and excludes all household PII (emails, display names, sessions, login challenges, push tokens, chat logs, and free-text comments).

### Manual dashboard checks

Once a month, open the dashboards and confirm everything stays comfortably inside the free limits:

1. **Cloudflare Dashboard > Workers & Pages > `family-chores`:**
   - Requests/day well below `100,000/day`.
   - CPU time per request well below `10 ms`.
   - Error rate near 0%.
2. **Cloudflare Dashboard > Storage & Databases > D1 > `family-chores-prod`:**
   - Rows read/day well below `5,000,000/day`.
   - Rows written/day well below `100,000/day`.
   - Database size well below `500 MB`.
3. **Cloudflare Dashboard > Workers Builds:**
   - Monthly build minutes well below `3,000 minutes/month`.
4. **GitHub > Billing & plans:**
   - Actions spending limit remains `$0` so private-repo overage is impossible.
5. **Firebase Console:**
   - Project remains on the **Spark (no-cost)** plan.

## 3. Backups and restores

D1 Time Travel is always on and keeps **7 days** of restore history on the Free plan. A **weekly encrypted export** runs automatically and keeps the newest 4 ([Automated weekly backups](#automated-weekly-backups)). Also take a manual SQL export using `npm run backup` whenever a change warrants one (see below).

### When to take a backup

Take a backup with `npm run backup` **before deploying** (and optionally again **after confirming the feature works live**) whenever a change includes any of the following:

- **Database migrations (`migrations/*.sql`):** especially migrations that backfill, alter, or migrate existing rows or tables.
- **Money or ledger changes:** anything touching `point_ledger`, `users.balance_cents`, `users.reserved_cents`, approvals, redemptions, adjustments, transfers, or bonus requests.
- **Auth or account changes:** anything modifying sign-in, `users`, `sessions`, or role/isolation rules.
- **New persisted feature data:** after shipping a new feature that stores new household records (once live and verified) so you have a clean baseline snapshot.
- **Manual production SQL:** before running any `wrangler d1 execute --remote` command by hand.

Pure UI, CSS, copy, docs, or read-only changes do not need a backup.

### Export a production backup

```sh
npx wrangler login
npm run backup
npx wrangler logout
```

What this does (`scripts/backup-db.js`):

- Exports `family-chores-prod` using `wrangler d1 export --remote --env production` to a timestamped file under `backups/` (gitignored).
- Verifies the file is non-empty and prints its byte size and SHA-256 checksum.

**Privacy:** The `.sql` file contains real household emails, balances, and history. Never commit it. Save it to an encrypted backup (such as 1Password or an encrypted drive) and delete old local copies from `backups/`.

To test the export script locally without signing in to Cloudflare:

```sh
npm run backup -- --local
```

### Automated weekly backups

[`.github/workflows/backup.yml`](../.github/workflows/backup.yml) ([ADR 0032](adr/0032-automated-backups.md)) runs every Sunday at 08:00 UTC and on demand. It exports `family-chores-prod`, encrypts the dump with age, uploads it as an artifact named `d1-backup-<timestamp>`, and deletes all but the newest `BACKUP_KEEP` (default **4**). Change the number at the top of the workflow file. A failed run emails you through GitHub's workflow notifications.

**One-time setup:**

1. **Make the age key pair** (on your Mac, `brew install age`):

   ```sh
   age-keygen -o family-chores-backup.key
   ```

   Save the whole file in 1Password, then delete the local copy. Note the `Public key: age1...` line it prints.

2. **Create the Cloudflare token** (Cloudflare dashboard > My Profile > API Tokens > Create Token > Custom token):
   - Permission: **Account > D1 > Edit**. Nothing else.
   - Account Resources: **Include > your account** only.
   - TTL: set an end date (for example 1 year) and add a calendar reminder to rotate it.
   - Copy the token once. Also copy your **Account ID** from the dashboard sidebar.

3. **Add them to GitHub** (`Settings > Secrets and variables > Actions`):
   - Secrets: `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`.
   - Variable: `BACKUP_AGE_PUBLIC_KEY` = the `age1...` public key.

4. **Test it:** Actions > **backup** > **Run workflow**. A green run creates one `d1-backup-...` artifact. Then do a restore drill (below) once, so you know the private key works.

**Download and decrypt a backup:**

```sh
# Download the artifact from the run page in GitHub (or: gh run download <run-id> -n d1-backup-<timestamp>)
# Save the private key from 1Password to a temp file, then:
age -d -i family-chores-backup.key -o restored.sql family-chores-prod-<timestamp>.sql.age
rm family-chores-backup.key
```

Inspect `restored.sql` against **local** D1 first (see the next sections). It contains household data, so delete it when finished.

**Second copy:** artifacts live in this repository. Once a quarter, download the newest `.age` file and keep it in 1Password or on an encrypted drive. It is safe to store because it is encrypted.

### Restore with D1 Time Travel (last 7 days)

If a bad deploy or mistake happened within the last 7 days:

```sh
npx wrangler login
# Inspect the current bookmark or find the bookmark for a UTC timestamp
npx wrangler d1 time-travel info family-chores-prod --env production --config wrangler.toml
# Rewind the entire production database to a UTC timestamp before the incident
npx wrangler d1 time-travel restore family-chores-prod --env production --config wrangler.toml --timestamp="2026-12-07T14:00:00Z"
npx wrangler logout
```

Time Travel rewinds every table to that moment, so any chore completions, approvals, or adjustments made after the timestamp are lost. Prefer fixing forward with a new migration or parent adjustment unless data is actually corrupted.

### Inspect or restore from an exported `.sql` file

Inspect an export safely against **local** D1 first:

```sh
npx wrangler d1 execute DB --local --config wrangler.toml --file backups/<file>.sql
```

To restore into an empty remote database during disaster recovery, create or clear the target D1 database and execute the export file with `--remote --env production --config wrangler.toml --file backups/<file>.sql`.

## 4. Deploys and rollbacks

### Normal deploy

1. Run `npm run check` locally (typecheck, ESLint, Stylelint, markdownlint, Prettier, migration safety check, docs link check, and the full Vitest suite).
2. Commit using Conventional Commits ([ADR 0006](adr/0006-commit-conventions-and-code-quality.md)) and push to `main`.
3. Cloudflare Workers Builds runs `npm run build` and `npm run deploy` (about 1.5 minutes). `scripts/deploy.js` applies pending migrations to `family-chores-prod` first and deploys the Worker only if migrations succeed.
4. Confirm `https://chores.example.com/api/health` returns `{"ok":true,...}` and refresh the app on a phone.

Before a risky deploy (see [When to take a backup](#when-to-take-a-backup)), record the current UTC timestamp and run `npm run backup` first.

### Rolling back code

Migrations are additive-only ([ADR 0004](adr/0004-deploy-pipeline.md)), so older Worker code remains compatible with a newer schema.

- **Default (auditable, ~1.5 min):** `git revert <sha>` and push to `main`.
- **Emergency (instant):** rollback the live Worker immediately, then follow up with a `git revert`:

  ```sh
  npx wrangler login
  npx wrangler rollback --env production --config wrangler.toml
  npx wrangler logout
  ```

Staging (`family-chores-staging`) is only used by preview builds of other branches; its config stays inert in `wrangler.toml` at $0 cost.

### Tagging a release (template repository only)

This applies to the public template repository, not to your own copy. A release here is a changelog entry and deploys nothing ([ADR 0043](adr/0043-template-releases.md)).

1. Push to `main` and wait for the `ci` workflow (`check`, `e2e`, `secrets`) to finish green on that commit. A docs-only commit has no run, so tag the last code commit instead.
2. Pick the version: any `feat` bumps the minor, only fixes bumps the patch. Preview the notes with `node scripts/release-notes.js --tag vX.Y.Z`.
3. Tag with a short summary and push: `git tag -a vX.Y.Z <sha> -m "vX.Y.Z" -m "What this release brings."` then `git push origin vX.Y.Z`. Use your GitHub `…@users.noreply.github.com` address for the tag, because GitHub rejects a tag that publishes a private email.
4. The `release` workflow checks the tag and CI, then creates the GitHub Release. If a check fails it creates nothing: fix the cause and push a new tag.

## 5. People, devices, email delivery, and local seeding

### Adding a new family member

1. **Verify their email in Cloudflare Email Routing first** (Cloudflare Dashboard > `example.com` > Email > Email Routing > Destination addresses). On the Free plan, `send_email` only delivers to verified destinations ([ADR 0001](adr/0001-email-code-sign-in.md)).
2. Open **Manage people** in the live app and add the person with their exact email address.
3. Have them sign in on their device and confirm they receive the 6-digit code in their inbox (not spam).

### Revoking a lost or shared device

Open **Manage people** > **Devices** on that person's card (or **My settings** > **My devices** for your own account) and sign out the device. That immediately invalidates the session cookie and stops FCM push notifications to that phone ([ADR 0028](adr/0028-push-notifications.md)).

### Bootstrapping the first parent in an empty database

Only needed for disaster recovery on a brand-new production D1 database after migrations have been applied:

```sh
npx wrangler login
npx wrangler d1 execute family-chores-prod --remote --env production --config wrangler.toml \
  --command "INSERT INTO users (role, display_name, email, active, created_at) VALUES ('parent', 'Parent Name', 'parent@example.com', 1, unixepoch());"
npx wrangler logout
```

Emails must be lower-case (`CHECK (email = lower(email))`). Sign in as that parent and add the rest of the household from **Manage people**.

### Local development and seeding

1. Put a throwaway signing key (and optionally a Google AI Studio key for the read-only assistant) in gitignored `.dev.vars`:

   ```text
   AUTH_SECRET=local-dev-secret-change-me
   # Optional: enables POST /api/me/chat locally (ADR 0029)
   # GEMINI_API_KEY=your-google-ai-studio-key
   ```

2. Create a gitignored `seed.local.json` in the repo root (matches `seed.local.*` in `.gitignore`):

   ```json
   {
     "users": [
       { "role": "parent", "displayName": "Parent One", "email": "parent1@example.com" },
       { "role": "kid", "displayName": "Kid One", "email": "kid1@example.com" }
     ]
   }
   ```

3. Apply local migrations and seed the local D1 database (strictly `--local`, idempotent):

   ```sh
   npm run seed:local
   ```

4. Start the local dev server with `npm run dev`. Sign-in codes print in the terminal because the local dev mailer logs codes instead of sending email.

### Local demo trial and standalone demo deployment

To spin up a realistic sample household locally (chores, pending approvals, Savings, Time Vaults, Goals, streaks, badges, and a 14-day Countdown Challenge) without creating `seed.local.json`:

```sh
npm run seed:demo:local
```

Add `DEMO_MODE=true` to `.dev.vars` (alongside `AUTH_SECRET`) to preview the one-click persona sign-in screen and instant demo user switcher locally via `npm run dev`.

For a standalone public demo deployment on a separate free Cloudflare account:

1. On the separate Cloudflare account, create D1 database `family-chores-demo` (`npx wrangler d1 create family-chores-demo`).
2. Clone the public template into a private `family-chores-demo` repo keeping the template as `upstream`, and commit a config-only `wrangler.toml` with the demo Worker name, `database_id`, `workers_dev = true`, and `DEMO_MODE = "true"` (leaving `[[send_email]]` and all optional external secrets unset).
3. Connect Cloudflare Workers Builds (on the separate account) to `family-chores-demo` (`main` branch), set `AUTH_SECRET` on the demo Worker (plus optional `DEMO_ACCESS_CODE` if invite-only), and run the one-time initial bootstrap:

   ```sh
   npm run demo:reset -- --bootstrap
   ```

4. In `family-chores-demo` GitHub Settings (Secrets and variables > Actions), set the separate account's `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` secrets and repository variable `DEMO_RESET_ENABLED = true` so `.github/workflows/demo-reset.yml` resets the demo database daily at `09:00 UTC` (and via manual `workflow_dispatch`). `scripts/demo-reset.js` aborts unless `app_meta.env_kind = 'demo'` and verifies Money Invariants I1–I7 after every reset.

## 6. Android APK and push notifications

See [android-app.md](android-app.md) for APK build, signing, GitHub Release publishing, and one-tap release email instructions, and [ADR 0028](adr/0028-push-notifications.md) for the FCM push architecture.

If a phone stops receiving push notifications:

1. Check **My settings > Notifications** inside the Android app and confirm the toggle is on and Android permission is not blocked.
2. Confirm the user is signed into the Android APK (browser-only sessions do not receive push notifications).
3. On supervised phones, confirm **Family Chores** is still allowed during Family Link downtime if notifications are expected while locked.
4. Check Cloudflare Worker logs (`family-chores` > Observability / Logs) for FCM errors or an expired/revoked `FCM_SERVICE_ACCOUNT_JSON` key.

## 7. Secrets inventory and rotation

No secret is ever stored in git.

### Cloudflare production Worker secrets (`--env production`)

| Secret | Purpose | Impact of rotation |
|---|---|---|
| `AUTH_SECRET` | Signs login code HMACs and session token hashes | Signs out all existing devices; everyone signs in again with an email code. |
| `FCM_SERVICE_ACCOUNT_JSON` | Firebase service account JSON for FCM HTTP v1 pushes | Generate a new key in Firebase Project settings, upload with `wrangler secret put`, then delete the old key in Firebase. |
| `RELEASE_NOTIFY_SECRET` | Shared bearer token for `POST /api/android/release-notify` and HMAC key for APK download links | Must match the GitHub Actions secret of the same name. Rotating invalidates older email download links. |
| `GITHUB_RELEASE_TOKEN` | Fine-grained GitHub PAT (`Contents: Read-only` on this repo) used to stream private Release APKs | Create a new PAT, upload with `wrangler secret put`, then revoke the old PAT. |
| `GEMINI_API_KEY` | Free-tier Google AI Studio API key for the read-only household assistant (`POST /api/me/chat`, [ADR 0029](adr/0029-read-only-gemini-assistant.md)) | Create a new key in Google AI Studio, upload with `wrangler secret put`, then revoke the old key. |
| `DIAGNOSTICS_TOKEN` | Dedicated bearer secret for the read-only, PII-free diagnostics snapshot (`GET /api/diagnostics/snapshot`). Optional; fails closed with 401 when unset. | Generate a new random token (`openssl rand -hex 32`), upload with `wrangler secret put`, and update local `.dev.vars` (or delete the secret to disable). |

Set or rotate a Worker secret with:

```sh
npx wrangler login
npx wrangler secret put <SECRET_NAME> --env production --config wrangler.toml
npx wrangler logout
```

### GitHub Actions secrets (`Settings > Secrets and variables > Actions`)

| Secret | Purpose |
|---|---|
| `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `ANDROID_KEY_ALIAS` | Signs release APKs. Backed up in 1Password; losing the keystore requires uninstalling the app on every phone before installing a new APK. |
| `GOOGLE_SERVICES_JSON_BASE64` | Base64-encoded Firebase `google-services.json` decoded during APK builds. |
| `RELEASE_NOTIFY_SECRET` | Must match the Cloudflare Worker secret of the same name. |
| `ANDROID_RELEASE_EMAILS` | Comma-separated verified recipient emails for APK release notices. |
| `CLOUDFLARE_API_TOKEN` | Dedicated backup-only token (**Account > D1 > Edit**, this account only, with an expiry date) used by the weekly backup workflow ([ADR 0032](adr/0032-automated-backups.md)). Rotate before it expires: create a new token, update the secret, delete the old token. |
| `CLOUDFLARE_ACCOUNT_ID` | Cloudflare account ID used by the backup workflow. Not sensitive, but kept next to the token. |

Variable (same page, **Variables** tab): `BACKUP_AGE_PUBLIC_KEY`, the age public key used to encrypt backups. The matching private key lives only in 1Password.

## 8. Launch checklist (Phase 7 exit checkpoint)

- [x] Export/backup script (`npm run backup`) ready and `backups/` gitignored.
- [x] Free-tier usage script (`npm run usage`) and manual dashboard checklist documented.
- [x] Local household seeding script (`npm run seed:local`) documented without storing PII in git.
- [x] Rollback, Time Travel restore, device revocation, and secret rotation documented.
- [x] First live production backup created (`npm run backup`, 2026-12-07).
- [x] One full week of everyday use by both parents and both kids on their own devices confirmed (2026-12-07).
