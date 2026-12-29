# Family Chores

A self-hosted, privacy-first progressive web app for household chores, allowances, savings, and rewards. Built for a single family to deploy on its own Cloudflare account for **$0/month**.

Parents define recurring or one-off chores and rewards. Kids check off chores, save toward goals, and request rewards. Parents approve everything from one screen. Points map 1:1 to US cents (100 points = $1.00).

> **Try the live demo:** [family-chores-demo.fc-test-xyz.workers.dev](https://family-chores-demo.fc-test-xyz.workers.dev) — one-click sign-in as a parent (**Alex**) or kid (**Maya** / **Leo**), preloaded with sample chores, approvals, Savings, Time Vaults, Goals, streaks, and badges. Switch personas anytime from the top banner; data resets daily.

![Parent Home showing pending chore and reward approvals in light mode](docs/screenshots/hero.png)

## Why self-host this?

- **Private by design:** Each household runs its own Cloudflare Worker and SQLite (D1) database. Nobody else — including the author — ever sees your kids' names, chores, or balances.
- **No app stores, no subscriptions:** Works in any mobile or desktop browser as an installable offline PWA, plus an optional sideloaded Android APK for phones supervised by Google Family Link.
- **Real financial-literacy habits:** Goes beyond checkboxes with an append-only ledger, sibling transfers, a 1%/week Savings account, fixed-term Time Vault CDs (+4% to +35% maturity bonus), and kid savings goals with a deterministic forecast and what-if planner.
- **$0/month hosting:** Engineered from the ground up to stay comfortably within Cloudflare's free tier.

## Screenshots

### Desktop (light & dark mode)

| Kid Chores (Light) | Rewards Shop (Dark) |
|---|---|
| ![Kid Chores list in light mode](docs/screenshots/kid-chores-light-desktop.webp) | ![Rewards Shop in dark mode](docs/screenshots/rewards-shop-dark-desktop.webp) |

| Savings Account (Light) | Time Vault CDs (Light) |
|---|---|
| ![Kid Savings account with weekly interest ready to redeem](docs/screenshots/savings-vaults-light-desktop.webp) | ![Active 14-day and 30-day Time Vault CDs](docs/screenshots/time-vaults-light-desktop.webp) |

| Savings Goal (Light) | Goal Forecast Chart (Dark) |
|---|---|
| ![Kid Savings Goal progress ring and what-if planner in light mode](docs/screenshots/savings-goal-light-desktop.webp) | ![Goal forecast chart and pace ideas in dark mode](docs/screenshots/savings-goal-chart-dark-desktop.webp) |

| Parent Approvals (Dark) | Streaks & Achievements (Dark) |
|---|---|
| ![Parent Home pending approvals in dark mode](docs/screenshots/parent-home-dark-desktop.webp) | ![Kid habit streaks and achievement trophies in dark mode](docs/screenshots/achievements-dark-desktop.webp) |

### Mobile

| Parent Approvals (Dark) | Kid Chores (Light) | Savings Goal (Dark) |
|---|---|---|
| ![Parent Home on mobile in dark mode](docs/screenshots/parent-home-dark-mobile.webp) | ![Kid Chores on mobile in light mode](docs/screenshots/kid-chores-light-mobile.webp) | ![Savings Goal on mobile in dark mode](docs/screenshots/savings-goal-dark-mobile.webp) |

## Features

- **Passwordless email sign-in:** 6-digit one-time codes via Cloudflare Email Routing, 90-day sessions, and per-device sign-out.
- **Server-enforced sibling isolation:** Each kid sees only their own chores, balance, savings, and history. Parents can preview any kid's screens with "View as kid".
- **Flexible chore builder:** Daily, selected weekdays, weekly, monthly, or one-off chores; optional effort tiers (for example, half load vs. full load); repeat caps; categories; and 7-day late check-offs with notes.
- **Parent approval queue:** Review chore completions, reward purchases, sibling transfers, and ad-hoc bonus requests in one place — approve individually, adjust payout, reject with a note, or bulk-approve.
- **Append-only ledger & rewards shop:** Integer-cent accounting, per-kid shop switches, daily purchase limits, reserved points while awaiting approval, and synthesized Web Audio celebration chimes (plus easy custom `.mp3` overrides in [public/sounds/README.md](public/sounds/README.md)).
- **Savings & Time Vaults:** Kids can move spendable money into a 1%/week Savings account (with optional Auto-Save) or lock funds into 14-, 30-, or 90-day Time Vault CDs to practice delayed gratification.
- **Savings goals & forecast:** Kids can save toward a target amount or a shop reward, track progress across Savings and Time Vaults, experiment with weekly what-if sliders ("Try a different plan") on a deterministic forecast chart, get a weekly Home pace card, and share goal progress on Parent Insights.
- **Habits, badges & kid profiles:** Weekly/monthly habit streaks, tiered per-chore achievement badges, countdown challenges, charts for both kids ("My progress") and parents ("Insights"), and shareable money-free kid profiles grouped by season with equipped titles and pinned badges.
- **Offline-ready PWA:** Kids can check off chores with no signal; submissions queue locally and sync when back online.
- **Optional extras:**
  - **Android APK:** Sideloadable Capacitor WebView wrapper (with optional Firebase push notifications) so kids can open the app even when Google Family Link locks Chrome. See [docs/android-app.md](docs/android-app.md).
  - **Read-only Gemini assistant:** Optional in-app helper backed by Google AI Studio's free tier, strictly scoped to the signed-in person's own data.
  - **Automated encrypted backups:** Weekly `age`-encrypted D1 exports stored privately in GitHub Actions artifacts.

## Stack & honest cost breakdown

- **Frontend:** TypeScript, React 19, Vite, [Carbon Design System](https://carbondesignsystem.com/), ECharts, PWA (`vite-plugin-pwa`).
- **Backend:** [Hono](https://hono.dev/) on Cloudflare Workers + Static Assets + Cloudflare D1 (SQLite).

| Service | Required? | Cost | Purpose |
|---|---|---|---|
| **GitHub** | Yes | $0 | Your own **private** copy of this template (plus optional CI, backups, and APK builds). |
| **Cloudflare (Free plan)** | Yes | $0 | Worker, static assets, D1 database, Workers Builds, and Email Routing. |
| **Custom domain on Cloudflare** | Yes (for email login) | ~$10/yr (or $0 if owned) | Required by Cloudflare's free `send_email` binding for sign-in codes. |
| **Google AI Studio** | Optional | $0 (free tier) | Read-only Gemini assistant. App works fully without it. |
| **Firebase (Spark plan)** | Optional | $0 (no card) | Android APK push notifications. Not needed for web/PWA or push-free APKs. |

## Quick start (deploy your own)

Read the full step-by-step walkthrough in **[docs/self-hosting.md](docs/self-hosting.md)** (~20–30 minutes):

1. Click **Use this template** on GitHub and create a **private** repository.
2. Enable Cloudflare Email Routing on your domain and verify each family member's email.
3. Create your D1 databases (`wrangler d1 create`), update `wrangler.toml`, and connect Cloudflare Workers Builds.
4. Set `AUTH_SECRET` (`wrangler secret put AUTH_SECRET --env production`) and run `npm run bootstrap:parent` to create the first parent account.

> **Always create a private repository** when using this template so your `wrangler.toml`, optional encrypted backups, and optional signed APKs stay private. See [SECURITY.md](SECURITY.md).

## Try it locally (no Cloudflare account needed)

Requires Node 24.18 or newer 24.x (see `.nvmrc`) and npm 11 (the repo pins `11.16.0` in `packageManager`):

```sh
npm ci
```

Newer npm 11 releases may print `install-scripts` warnings about skipped scripts for packages such as `esbuild` and `workerd`. They are safe to ignore: the install, `npm run check`, `npm run build`, and `npm run dev` all work without running them.

Create a gitignored `.dev.vars`:

```text
AUTH_SECRET=local-dev-secret-change-me
```

Create a gitignored `seed.local.json`:

```json
{
  "users": [
    { "role": "parent", "displayName": "Alex", "email": "alex@example.com" },
    { "role": "kid", "displayName": "Maya", "email": "maya@example.com" },
    { "role": "kid", "displayName": "Leo", "email": "leo@example.com" }
  ]
}
```

Seed the local D1 database and start the dev server:

```sh
npm run seed:local
npm run dev
```

Open the local URL Vite prints, sign in with one of those emails, and grab the 6-digit code printed in your terminal.

Want a pre-populated sample household instead? Run `npm run seed:demo:local` (no `seed.local.json` needed) and add `DEMO_MODE=true` to `.dev.vars` for one-click persona sign-in.

## Documentation

| Document | What it covers |
|---|---|
| [docs/self-hosting.md](docs/self-hosting.md) | Step-by-step zero-to-live self-hosting guide, account requirements, and $0/month guardrails. |
| [docs/android-app.md](docs/android-app.md) | The optional Android APK: setup, build, and on-phone sideloading. |
| [docs/spec.md](docs/spec.md) | What the app does: roles, rules, views, acceptance criteria. |
| [docs/architecture.md](docs/architecture.md) | How it is built: data model, auth, free-tier budget, PWA, testing. |
| [docs/runbook.md](docs/runbook.md) | Day-2 operations: backups, restores, free-tier usage checks, rollbacks, secrets. |
| [docs/roadmap.md](docs/roadmap.md) | Archived v1 phased delivery record. |
| [docs/adr/](docs/adr/) | Architecture decision records, including [ADR 0038](docs/adr/0038-open-source-template.md) (this template). |

## Scope & contributing

Family Chores is intentionally designed as a **single-family, self-hosted** app that stays on free tiers. Multi-household SaaS hosting, monetization, and App Store / Google Play publishing are deliberate non-goals (see [CONTRIBUTING.md](CONTRIBUTING.md)).

Bug reports, documentation fixes, and focused improvements that fit the single-family scope are welcome — see [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md).

## License

Licensed under the **[GNU Affero General Public License v3.0 (AGPL-3.0-only)](LICENSE)**. Self-hosting privately for your own household creates zero extra obligations; modifying and operating it as a network service for others requires sharing your modified source under AGPL-3.0.

---

Free forever — if your family gets good use out of this and you'd like to buy me a beer or a glass of wine, [here's my Ko-fi](https://ko-fi.com/jeffchew).
