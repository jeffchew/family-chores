# ADR 0001: Email one-time-code sign-in for all users

Status: **Accepted with conditions.** The Phase 0 spike passed for one address. Kid inboxes and the beta status are still unverified (see "Spike result").

## Context

Four users sign in on their own devices: two parents and two kids (14 and 9). All have email, and the kids use personal Gmail accounts. Cost must stay at $0. Workers Free has a 10 ms CPU limit per request, so slow password hashing (PBKDF2) is a risk.

## Decision

All users sign in with their email and a 6-digit one-time code, then get a rolling session of about 90 days. There are no passwords or PINs.

Codes are stored only as an HMAC, valid 10 minutes, limited to 5 attempts, and single use. The request step returns the same response whether or not the email is registered.

Email is sent by the Worker through the Cloudflare `send_email` binding, from `noreply@example.com`. The `example.com` domain already has Email Routing enabled with forwards for personal addresses and a disabled catch-all. Sending from `noreply@` is not expected to touch those rules or the `example.net` mail records. The spike confirms this.

## Why this and not the alternatives

| Option | Verdict |
|---|---|
| Parent-managed username + PIN | Low entropy, needs lockout logic, and needs a pairing flow. Not needed because kids have email. |
| Passwords | Hashing cost versus the 10 ms CPU cap is a real risk. Users have to remember them. |
| Cloudflare Access in front | Redirects and cookies fight service workers and installed PWAs. Does not remove the need for server-side authorization. Free-tier terms were not verified. |
| Passkeys only | More implementation work. Kept as a backlog enhancement. |

## Cost facts (verified from Cloudflare docs)

- Email Service sending to **arbitrary recipients requires Workers Paid**.
- Sending to **verified destination addresses in the account is free on all plans** and does not count toward quota.
- So all four addresses must be verified destinations. A new user means a new verification step.

## Consequences

- Adding a user requires them to click a Cloudflare verification email once.
- A user without mailbox access on a new device cannot sign in. Mitigated by the long session.
- Email delivery quality (spam folder) matters. Verified in the spike.

## Spike result

A throwaway Worker with a `send_email` binding sent one message from `noreply@example.com` to the owner's own Gmail on the free plan.

- **Scope: one address only.** By owner decision, the other three destinations (including the kids') were not tested. Their inbox placement is unverified.
- **Free plan:** worked on an already-onboarded domain. This does not show that sending needs no onboarding at all.
- **Latency:** the send call took about 1.6 s. Gmail reported delivery after 2 seconds.
- **Placement:** Inbox, no warning banner.
- **Authentication:** SPF pass. DKIM pass, signed `d=example.com` (selector `cf2024-1`), with a second signature from `cloudflare-email.net`.
- **DMARC:** `example.com` has no `_dmarc` record. Gmail's summary showed DMARC as failed, but the raw `Authentication-Results` header has no `dmarc=` entry. Probably a display quirk, unconfirmed. The record `v=DMARC1; p=none` was added on 2026-11-24. A recheck of Gmail's summary is still pending.
- **Existing routing:** no Email Routing rules were changed by the spike.
- **Not verified:** whether Email Service is still beta, and whether `noreply@` sending needs onboarding on a fresh domain.

Phase 1 must confirm delivery for each user's address when that user is added, as part of the verification step above.

## Fallbacks if delivery fails for a user

1. An external email provider on its free tier (limits verified at that time).
2. A parent-generated one-time code shared in person.
