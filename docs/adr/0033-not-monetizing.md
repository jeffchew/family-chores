# ADR 0033: Do not monetize or publish to the app stores

Status: **Accepted.** Revisit only if several outside families ask for it unprompted.

## Context

The owner's kids like the app and suggested publishing it to the Apple App Store and Google Play with a subscription. The owner has little spare time to run a product. This ADR records the analysis (done December 2026) so the question does not need to be re-researched.

Revenue figures below are rough estimates from typical family-utility conversion rates, not measured data.

## Decision

Do not monetize and do not publish to the stores. Keep the app as a family tool at `chores.example.com` and the sideloaded Android APK ([ADR 0024](0024-android-app.md)).

Other parents can be shown the app casually. If one is interested and the owner has the time, the owner sets it up for them by hand as a separate deployment. There is no support commitment, no pricing and no sign-up flow.

## What a commercial version would require

### Product and backend

- **Multi-household support.** Today's model is one family (two parents, two kids) on a single deployment ([ADR 0002](0002-hosting-and-budget.md), [ADR 0003](0003-auth-and-authorization.md)). A product needs a household concept, invites, onboarding and any number of kids. This is the largest piece of engineering work.
- **Subscription entitlements.** A free tier and a paid tier, with feature gating.
- **Account deletion and data export**, which both stores require.
- **Support tooling.** Email one-time-code sign-in ([ADR 0001](0001-email-code-sign-in.md)) produces "I never got my code" tickets.

### Store packaging

- **iOS.** Capacitor wrapper, Apple Developer account (\$99/yr), TestFlight and App Review. Apple often rejects thin web wrappers (guideline 4.2), so the app would need real native value. The Android shell currently loads the remote site, which is the pattern Apple pushes back on.
- **Android.** Play Console (\$25 one-time). The APK and FCM push already exist. New personal accounts must run a closed test with about 12 testers for 14 days before production.
- **Payments.** In-app subscriptions, for example through RevenueCat (free until about \$2.5k/month of revenue). Apple and Google each take about 15% under their small-business programs.

### Legal

- The app is for children and holds money-like balances. COPPA, GDPR-K and Apple's Kids Category rules apply, plus a privacy policy, terms and parental consent flows.
- Kids signing in with their own email would need to be redesigned.
- Sales tax and VAT, and probably a business entity for liability protection.

### Ongoing cost

- About \$125 in year one for store accounts.
- A paid Cloudflare plan (about \$5/month) once the free tier is outgrown, which breaks the \$0 rule in the README.
- Transactional email for sign-in codes.
- About 5 to 10 hours a month of support, review responses and OS-update fixes.

## Revenue estimate

Assumptions: \$30/yr or \$3.99/mo pricing, about 85% net after store fees, and 2% to 5% of installs converting to paid. Chore apps sit at the low end of that range.

| Scenario | Installs, year 1 | Paying families | Net revenue/yr |
|---|---|---|---|
| Quiet launch, no marketing | ~500 | 10 to 25 | \$250 to \$650 |
| Word of mouth plus some effort | ~5,000 | 100 to 250 | \$2.5k to \$6k |
| Strong niche traction (ASO, content, steady marketing) | ~30,000 | 600 to 1,500 | \$15k to \$38k |
| Breakout | 100k+ | 3,000+ | \$75k+ (rare, and a part-time job) |

Realistic planning range: the first two rows, so **about \$0 to \$5k a year**. Chore-app churn is high because kids age out and families lose interest, which pulls real numbers lower still. The effective hourly rate in year one would likely be below minimum wage.

## Why not

- **Free and bundled competition.** OurHome, Cozi, Homey and Chore Pad are free. Greenlight and BusyKid bundle a real debit card. The app's edge (polish and customizability) is hard to sell in a store listing.
- **Discovery is the bottleneck, not the build.** Ranking against well-funded apps for the same search terms takes sustained marketing.
- **Weak demand signal.** Two kids who got a custom app from their parent is not evidence of a market.
- **Parents rarely pay** for something their kids use for a few chores.
- **Time.** The owner does not have the spare time to run a product, and the support burden is the main cost.

## Alternatives considered

1. **Share casually and set up by hand (chosen).** Costs nothing, and shows whether other families stick with it.
2. **Android only, with a small one-time "supporter" price.** Avoids iOS review and wrapper problems. Rejected for now: still needs the legal work and ongoing support for pocket money.
3. **Open source as a self-hostable template.** Reasonable later if other parents want to run their own copy. Not needed now.
4. **Full commercial launch.** Rejected for the reasons above.

## Consequences

- No multi-household, billing, or store-compliance work is planned. The single-family data model stays as is.
- The \$0 per month cost rule in the [README](../../README.md) stays in force.
- Each family helped is a separate deployment run by hand, so the owner decides case by case whether to do it. Per-family setup (Cloudflare account, D1 database, secrets, email sending, domain) is not documented as a supported path.
- If real unprompted demand appears (for example, five or more outside families asking), reopen this ADR. The first step then would be scoping multi-household support from the current schema and auth code, before any store work.
