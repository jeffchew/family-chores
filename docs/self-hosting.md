# Self-hosting guide

This guide takes you from zero to a live Family Chores app for your household, running on your own Cloudflare account for $0/month. Expect about 20 to 30 minutes if you are comfortable with a terminal and GitHub.

Each family runs its own copy. Nobody else, including the project author, can see your household's data.

> **Just want to try it?** You do not need any accounts for a local trial. See [Try it locally](#try-it-locally) at the end.

## How it fits together

```mermaid
flowchart LR
  Phone["Family phones and laptops (browser, installed PWA, or Android APK)"]
  Worker["Cloudflare Worker (API + static web app)"]
  D1["Cloudflare D1 (SQLite database)"]
  Email["Cloudflare Email Routing (sign-in codes)"]
  Repo["Your private GitHub repo"]
  Builds["Cloudflare Workers Builds"]

  Phone -- HTTPS --> Worker
  Worker --> D1
  Worker --> Email
  Repo -- "push to main" --> Builds
  Builds -- "migrate + deploy" --> Worker
```

- **Web app:** React + [Carbon Design System](https://carbondesignsystem.com/), installable as a PWA, works offline.
- **API:** [Hono](https://hono.dev/) on a Cloudflare Worker, served from the same domain as the web app.
- **Database:** Cloudflare D1 (SQLite). Migrations apply automatically on every deploy.
- **Sign-in:** a 6-digit code emailed through Cloudflare Email Routing. No passwords.
- **Deploys:** every push to `main` in your private repo builds and deploys through Cloudflare Workers Builds.

## Accounts and prerequisites

| Account / prerequisite | Required? | Cost | What it is used for |
|---|---|---|---|
| **GitHub account** | Required | $0 | Creating your own **private** copy of the template. Optional CI, backups, and APK builds. |
| **Cloudflare account** | Required | $0 (Free plan) | Hosts the Worker, static assets, D1 database, and Email Routing. |
| **Custom domain on Cloudflare** | Required (for email sign-in) | About $10/year, or $0 if you already own one | Cloudflare's free `send_email` binding needs a domain on Cloudflare with Email Routing turned on, and every family member's address must be a verified destination ([ADR 0001](adr/0001-email-code-sign-in.md)). |
| **Node.js 24** | Required for setup | $0 | Creating databases and the first parent account from your computer. |
| **Google AI Studio account** | Optional | $0 (free tier) | The read-only Gemini household assistant ([ADR 0029](adr/0029-read-only-gemini-assistant.md)). Everything else works without it. |
| **Firebase account (Spark plan)** | Optional | $0 (no billing card) | Push notifications inside the Android APK ([ADR 0028](adr/0028-push-notifications.md)). Not needed for the web app or a push-free APK. |

The app supports any number of parents and kids. Money is shown in US dollars (points are integer cents, so 100 points = $1.00).

## Step 1: Create your private repository

1. On the template's GitHub page, click **Use this template**, then **Create a new repository**.
2. Choose **Private**. This matters: your repo will hold your `wrangler.toml` settings and, if you enable them, encrypted database backups and signed APKs. Actions artifacts and Releases on a public repo can be downloaded by anyone (see [SECURITY.md](../SECURITY.md)).
3. Clone it and install dependencies:

   ```sh
   git clone https://github.com/<you>/<your-repo>.git
   cd <your-repo>
   npm ci
   ```

## Step 2: Put your domain on Cloudflare and turn on Email Routing

1. Add your domain to Cloudflare (or buy one through Cloudflare Registrar) and finish the nameserver change.
2. In the Cloudflare dashboard, open your domain, then **Email**, then **Email Routing**, and enable it. Accept the DNS records it suggests.
3. Under **Destination addresses**, add the email address of **every family member** who will sign in, and have each person click the verification link Cloudflare sends them. On the free plan, sign-in codes are only delivered to verified addresses.

Pick a sender address on this domain, such as `noreply@example.com`. It does not need a mailbox.

> [!WARNING]
> Only use Email Routing destination addresses. Do not sign up for paid Cloudflare email sending products; the app is designed to work without them.

## Step 3: Create the D1 databases

Sign in to Cloudflare from the terminal, then create a production database and a staging database (staging is used only by preview builds of non-`main` branches, and costs nothing while idle):

```sh
npx wrangler login
npx wrangler d1 create family-chores-prod
npx wrangler d1 create family-chores-staging
```

Each command prints a `database_id`. Keep both handy for the next step.

## Step 4: Configure `wrangler.toml`

Open `wrangler.toml` and replace the placeholders:

| Setting | Where | Example |
|---|---|---|
| Staging `database_id` | `[[d1_databases]]` and `[[previews.d1_databases]]` | the staging ID from Step 3 |
| Production `database_id` | `[[env.production.d1_databases]]` | the production ID from Step 3 |
| `database_name` | each D1 block | `family-chores-staging` / `family-chores-prod` (must match what you created) |
| Worker names | top-level `name` and `[env.production] name` | `family-chores-staging` / `family-chores` |
| `APP_NAME` | `[vars]` and `[env.production.vars]` | `Family Chores` (shown in emails and the app) |
| `EMAIL_FROM` | `[vars]` and `[env.production.vars]` | `noreply@example.com` (must be on your Email Routing domain) |
| `HOUSEHOLD_TIME_ZONE` | `[vars]` and `[env.production.vars]` | `America/Chicago` (any [IANA time zone](https://en.wikipedia.org/wiki/List_of_tz_database_time_zones); decides when "today" starts) |
| `GITHUB_REPO` | `[vars]` and `[env.production.vars]` | `you/your-repo` (optional; only used for emailed Android APK downloads) |

Settings are repeated under `[env.production]` on purpose: Cloudflare environments do not inherit bindings or variables.

Commit and push:

```sh
git commit -am "chore: configure household deployment"
git push
```

## Step 5: Connect Cloudflare Workers Builds

1. In the Cloudflare dashboard, open **Workers & Pages**, click **Create**, and choose **Import a repository**. Authorize the Cloudflare GitHub app for your private repo.
2. Set:
   - **Project name:** exactly your production Worker name (`family-chores` unless you changed it).
   - **Production branch:** `main`.
   - **Build command:** `npm run build`
   - **Deploy command:** `npm run deploy`
3. Save and deploy. The first build takes a couple of minutes. `npm run deploy` applies every database migration to your production D1 database first, then deploys the Worker, and refuses to run if `wrangler.toml` still has placeholders.

From now on, every push to `main` deploys automatically. If you leave Workers Builds' non-production branch builds on, pushes to other branches build a preview that is bound to the staging database and not publicly reachable (`preview_urls = false`).

## Step 6: Add your domain and the signing secret

1. **Custom domain:** in the Worker's **Settings**, open **Domains & Routes**, click **Add**, choose **Custom domain**, and enter a hostname on your domain, such as `chores.example.com`.
2. **Signing secret:** the Worker needs a random `AUTH_SECRET` to sign sign-in codes and sessions:

   ```sh
   # Generate a value (or use any password manager's 64-character random generator)
   openssl rand -hex 32
   npx wrangler secret put AUTH_SECRET --env production
   ```

   Paste the value when prompted. Keep a copy in your password manager. Changing it later signs every device out.

3. Check `https://chores.example.com/api/health`. It should return `{"ok":true,...}`.

## Step 7: Create the first parent

The database starts empty, so create the first parent from your terminal. Use an address you verified in Step 2:

```sh
npm run bootstrap:parent -- --name "Alex" --email "alex@example.com"
npx wrangler logout
```

Open your app, sign in with that email, and enter the 6-digit code. Then add the rest of your household from **Manage people**. Remember that every new person's email must first be a verified destination in Cloudflare Email Routing.

You are live. From here, set up chores in **Manage chores** and rewards in **Manage rewards**.

## Optional extras

### Read-only Gemini assistant

Create a free API key in [Google AI Studio](https://aistudio.google.com/) and store it as a Worker secret. The assistant can only read household data the signed-in person is already allowed to see ([ADR 0029](adr/0029-read-only-gemini-assistant.md)).

```sh
npx wrangler secret put GEMINI_API_KEY --env production
```

### Android app for supervised phones

If your kids use Google Family Link and Chrome is locked during downtime, you can build a small Android app that opens your site and can be set to **Always allowed**. Push notifications are optional. See the [Android app guide](android-app.md) for building, signing, and sideloading it onto phones.

### Custom sounds

The rewards shop plays synthesized celebration chimes by default, so no audio files are needed. To use your own sounds, drop `.mp3` files into `public/sounds/` as described in [public/sounds/README.md](../public/sounds/README.md). Only use audio you own or have permission to use.

### Weekly encrypted backups

The `backup` GitHub Actions workflow exports your production database every Sunday, encrypts it with [age](https://github.com/FiloSottile/age), and keeps it as a private Actions artifact ([ADR 0032](adr/0032-automated-backups.md)). It stays off until you configure it:

1. Create an age key pair (`age-keygen -o backup-key.txt`). Store the private key in your password manager and delete the file.
2. In your repo's **Settings**, **Secrets and variables**, **Actions**:
   - Secret `CLOUDFLARE_API_TOKEN`: a Cloudflare API token limited to **Account > D1 > Edit** for your account, with an expiry date.
   - Secret `CLOUDFLARE_ACCOUNT_ID`: your Cloudflare account ID.
   - Variable `BACKUP_AGE_PUBLIC_KEY`: the `age1...` public key. The scheduled run is skipped while this is empty.

You can also take a backup by hand at any time with `npm run backup`, and restore with D1 Time Travel. See the [runbook](runbook.md#3-backups-and-restores).

## Staying at $0/month

Everything here fits comfortably in free tiers for one family. To keep it that way:

- **Never upgrade to Workers Paid.** If you get close to a limit, the fix is in the queries or usage, not the plan.
- **Never attach a billing account to Firebase.** Stay on the Spark plan.
- **Use only the free Gemini tier** if you enable the assistant.
- **Check usage occasionally** with `npm run usage` (after `npx wrangler login`). It compares live D1 size and rows read/written against the free limits (500 MB per database, 5 million rows read and 100,000 rows written per day).
- **Keep GitHub Actions light.** Private repos get a limited number of free Actions minutes each month. CI skips docs-only pushes to `main`, and the backup and APK workflows only run when you configure or trigger them.

## Getting template updates

To pull in fixes and features from the template later, add it as a second remote and merge:

```sh
git remote add template https://github.com/jeffchew/family-chores.git
git fetch template
git merge template/main --allow-unrelated-histories   # first time only needs the flag
```

The first merge can have many conflicts because a repo created from a template starts with its own history. After that, conflicts are usually limited to your household-specific files (`wrangler.toml` and `android-app/`). Run `npm run check`, then push to deploy.

## Try it locally

No Cloudflare account is needed to look around:

1. Create a gitignored `.dev.vars` file with `AUTH_SECRET=local-dev-secret-change-me`.
2. Create a gitignored `seed.local.json` with a parent and a kid (any made-up emails):

   ```json
   {
     "users": [
       { "role": "parent", "displayName": "Alex", "email": "alex@example.com" },
       { "role": "kid", "displayName": "Maya", "email": "maya@example.com" }
     ]
   }
   ```

3. Run:

   ```sh
   npm ci
   npm run seed:local
   npm run dev
   ```

4. Open the URL Vite prints, sign in with one of those emails, and copy the 6-digit code from the terminal (local dev prints codes instead of emailing them).

## Troubleshooting

| Problem | Fix |
|---|---|
| No sign-in email arrives | Confirm the address is a **verified** Email Routing destination, `EMAIL_FROM` is on that domain, and check spam. |
| `deploy: wrangler.toml [env.production] is still using placeholder values` | Finish Step 4 and push again. |
| `deploy: refusing to deploy, not the production branch` | Only `main` deploys to production. Check the Workers Builds production branch. |
| Workers Builds fails with a name mismatch | The Workers Builds project name must equal `[env.production] name` in `wrangler.toml`. |
| Sign-in fails right after deploying | `AUTH_SECRET` is not set yet (Step 6). |
| Chores roll over at the wrong time | Set `HOUSEHOLD_TIME_ZONE` to your IANA time zone in both `[vars]` blocks. |
