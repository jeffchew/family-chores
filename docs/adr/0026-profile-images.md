# ADR 0026: Profile images

Status: accepted, 2026-11-29. Builds on [ADR 0002](0002-hosting-and-budget.md) (free tiers),
[ADR 0003](0003-auth-and-authorization.md) (who may see what) and
[ADR 0023](0023-offline-reads-and-queue.md) (offline). The screens are in
[ADR 0025](0025-profile-menu-and-navigation.md).

## Context

People had only a name. The owner wants each person to have a profile image: upload a photo, crop
it to a perfect square, and see it round. It appears in the profile menu, on My settings and to the
left of the big balance number on Home, for parents and kids alike. The app must stay on the free
tiers and keep working offline.

## Decision

### Storage and size

- **Migration 0016** adds `user_avatars` (`user_id` primary key, `content_type`, `bytes`,
  `updated_at`). It is additive. A separate table keeps the picture off `users`, which is read on
  every request. `schema_phase` stays 5: this is a backlog feature, not a roadmap phase.
- The picture lives in the D1 row, so there is no new service and no cost (ADR 0002). That works
  because the browser shrinks the picture first: the Worker refuses a body over **100 KB**
  (`MAX_AVATAR_BYTES`), and a 256 x 256 WebP is a few KB.
- `updated_at` doubles as the picture's version, sent as `avatarVersion`. It is `null` when a
  person has no picture.

### Crop on the device

- The person picks a JPEG, PNG or WebP. A Carbon modal shows it in a round `react-easy-crop` window
  with a zoom slider (1x to 3x). The crop is always a **square** and is displayed round.
- Save draws the square onto a 256 x 256 canvas and encodes **WebP** at quality 0.85, falling back
  to JPEG where the browser cannot encode WebP. The photo is never sent in full size.
- The initials of the name (up to two letters) are shown when there is no picture, or when the
  image fails to load.

### Routes

| Route | Who | What |
|---|---|---|
| `GET`, `PUT`, `DELETE /api/me/avatar` | Everyone, own picture | Read, replace, remove. |
| `GET`, `PUT`, `DELETE /api/admin/people/:id/avatar` | Parents | The same for any person, so a parent can set a kid's picture in Manage people. |

- `PUT` takes the **raw image bytes** as the body, not JSON. The Worker checks the real file type
  from the first bytes (JPEG, PNG or WebP), not from the `Content-Type` the sender chose. Errors:
  400 `invalid_input` for an empty body, 413 `too_large`, 415 `unsupported_type`. It answers
  `{ avatarVersion }`.
- A kid can read and change only their own picture. Another kid's picture is reached only through
  the parent-only route, so sibling isolation (ADR 0003) holds. A kid never needs a sibling's
  picture, because transfers list names only.
- `avatarVersion` is added to `/api/me`, `/api/admin/people` and `/api/admin/home`.

### Caching and offline

- The image URL carries the person and the version: `…/avatar?u=<id>&v=<avatarVersion>`. A changed
  picture is a new URL, so the Worker sends `Cache-Control: private, max-age=31536000, immutable`.
  `private` because the picture is behind sign-in.
- **Offline (ADR 0023).** The service worker keeps avatar responses in a workbox runtime cache
  named `avatars` (CacheFirst, 50 entries, status 200 only). Because the URL has the id and the
  version, a copy is never shown for the wrong person or after a change. Everything else under
  `/api` stays with the app's own saved answers from ADR 0023. If an image cannot load, the
  initials show.
- **Sign-out** deletes the `avatars` cache (`caches.delete('avatars')`), so a shared device keeps
  no pictures, in the same way it clears saved answers.

## Consequences

- Cost stays at $0. A row is a few KB, and at most four people have one.
- Changing a picture does not need a deploy. A cropped picture is small enough that no object
  storage is needed. If pictures ever got bigger, R2 would be the next step and would need a new
  ADR.
- A picture set by a parent shows on that kid's own device after its next sync, since the kid's
  `avatarVersion` changes.
- Migration 0016 must reach production before the new routes work. `scripts/deploy.js` applies it
  on push.
- Spec sections 7 and 8 describe the screens. The roadmap lists this as done.
