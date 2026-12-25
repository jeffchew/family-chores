# ADR 0045: Parent-gifted Time Vaults

Status: accepted, 2026-12-25 (Issue #36). Builds on [ADR 0003](0003-auth-and-authorization.md)
(sibling isolation), [ADR 0004](0004-deploy-pipeline.md) (deploy pipeline and additive migrations),
[ADR 0005](0005-money-and-ledger.md) (integer cents, append-only ledgers),
[ADR 0028](0028-push-notifications.md) (push), [ADR 0034](0034-kid-investments.md) (Time Vaults), and
[ADR 0035](0035-kid-savings-account.md) (Savings and Time Vault interoperability).

## Context

Kids adopted Time Vaults quickly. A parent who wants to give a holiday or birthday gift as a Time
Vault had to add money to Spendable and ask the kid to open a vault by hand. A gift should arrive as
a ready-made vault that the kid can watch grow and then redeem.

## Decision

### 1. Two additive columns, no new ledger row at gift time

- **Migration 0037** adds `investments.is_gift INTEGER NOT NULL DEFAULT 0 CHECK (is_gift IN (0, 1))`
  and `investments.gift_note TEXT`, plus partial index `investments_kid_gift_created` for Overview
  Insights. **Migration 0038** adds `investments.gift_dismissed_at INTEGER` and partial index
  `investments_kid_gift_undismissed` so Kid Home can surface new gifted vaults until the kid
  dismisses or redeems them. `funding_source` keeps its default `'spendable'` so its existing
  `CHECK` constraint is untouched, and existing rows default to `is_gift = 0`.
- **A gift never debits the kid.** Creating a gifted vault writes no `point_ledger` or
  `savings_ledger` row and does not change `users.balance_cents` (I1) or `users.savings_cents` (I7).
- **Redeeming a gift is the same as a self-funded vault.** At maturity the kid redeems principal and
  bonus to Spendable or Savings through the existing append-only rows, so I1 and I7 stay exact.

### 2. Rules

- **Parent only.** `POST /api/admin/kids/:id/investments/gift` takes `principalCents`
  (`$1.00` to `$1,000.00`, whole cents), `durationDays` (`14`, `30` or `90`, with the ADR 0034
  bonuses `+4%`, `+10%`, `+35%`), an optional `giftNote` (up to 140 characters, blank saved as
  `null`) and a `clientId` (8 to 64 characters).
- **Locked until maturity.** A gifted vault cannot be cancelled early by the kid or by a parent
  previewing the kid: cancel answers `409 gift_locked`. After maturity it answers `already_matured`
  as before.
- **Same 10-active cap** as self-funded vaults (`max_active_reached`, 409).
- **Idempotent.** The insert is one atomic `INSERT ... SELECT ... ON CONFLICT (client_id) DO NOTHING`.
  The same `clientId` with the same body replays as `200` with no second vault. The same `clientId`
  with another body, or one that belongs to a self-funded vault, answers `409 client_id_conflict`.
- **Sibling isolation (ADR 0003).** The kid must be an active kid, and every kid route filters on
  `kid_id`, so a sibling never sees or acts on a gift (`404`).
- **Push.** The kid gets one push, "You got a Time Vault!", on the first write only, never on a
  replay or a refusal.

### 3. Accounting in Insights and History

- **Earned when gifted.** The gift principal counts as earned income at `created_at`, so Net Worth
  (`Spendable + Savings + Time Vaults`) rises honestly. Insights read it from the `investments` row
  (synthesized as an `investment_gift` adjustment) because no ledger row exists. The later principal
  move into Spendable or Savings is an internal transfer and is not counted a second time. The
  redeemed bonus counts as earned, as for any vault. A gift is never counted as spent.
- **Goals.** Gifts are excluded from the Savings Goals forecast's "typical weekly vault habit", as
  they are not the kid's own saving.
- **Parent History & ledger** shows an active gift as money received (`Time Vault gift`, with who
  gifted it and the note), and the redemption rows appear only once the kid redeems.
- **Investments insights** carry `isGift` and `giftNote` on every vault item.

### 4. UI

- **Parent Home:** a **Gift Time Vault** icon button beside Add and Deduct money opens
  `GiftTimeVaultModal` (presets `$5`, `$10`, `$20`, `$50` or a custom amount, a term, an optional
  message, and the exact payout before sending). It is hidden when viewing all kids.
- **Kid Home:** every undismissed active gift appears in a celebratory banner at the top of Kid Home
  (who gifted it, principal, term, maturity payout, optional note), with **View in Time vaults** and
  **Dismiss** (`POST /api/me/investments/:id/dismiss-gift`, plus the `/api/admin/kids/:id/...`
  View-as-kid twin). Dismissing persists server-side (`gift_dismissed_at`) and only hides the Home
  banner without touching the vault or ledgers. Redeeming also clears it automatically.
- **Kid Investments, Time vaults:** a gifted card shows a **Gift** tag, the parent's note and a
  **Gifted** amount label, and has no Cancel button.

## Consequences

- Cost stays at `$0/month` on Cloudflare's free tier.
- Migration 0037 is additive and applies automatically on deploy; run `npm run backup` before
  promoting to production.
- Because the gift is read from the `investments` row and not from a ledger row, any new Insights
  query that sums earned money must include `is_gift = 1` rows. `tests/giftInvestments.test.ts`
  covers I1 and I7, idempotency, sibling isolation, and the Insights and History accounting.
