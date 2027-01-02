// Shared handling for profile avatar and reward image upload/download (ADR 0026, ADR 0044).
// Permanent.
//
// Why a helper: multiple route groups serve or accept raw binary images (`/api/me/avatar`,
// `/api/admin/people/:id/avatar`, `/api/profiles/:id/avatar`, `/api/me/rewards/:id/image`,
// `/api/admin/rewards/:id/image`). Centralizing stream-bounded reads, magic-byte sniffing, and
// versioned cache headers guarantees every endpoint applies the same checks.
import type { Context } from 'hono';
import type { AppContext } from '../bindings';
import { isDemoMode } from '../services/demo';
import { getAvatar, MAX_AVATAR_BYTES, setAvatar, sniffAvatarType } from '../repositories/avatars';
import {
  getRewardImage,
  MAX_REWARD_IMAGE_BYTES,
  setRewardImage,
  sniffRewardImageType,
} from '../repositories/rewardImages';

/**
 * Reads a request body while enforcing `maxBytes` incrementally on the stream, so a missing,
 * malformed, or understated Content-Length header can never buffer an oversized upload in memory.
 */
export async function readBoundedBody(
  req: Request,
  maxBytes: number,
): Promise<
  | { ok: true; bytes: Uint8Array; buffer: ArrayBuffer }
  | { ok: false; reason: 'too_large' | 'empty' }
> {
  const rawLength = req.headers.get('Content-Length');
  if (rawLength !== null) {
    const trimmed = rawLength.trim();
    if (/^\d+$/.test(trimmed) && Number(trimmed) > maxBytes) {
      return { ok: false, reason: 'too_large' };
    }
  }

  const stream = req.body;
  if (!stream) return { ok: false, reason: 'empty' };

  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        return { ok: false, reason: 'too_large' };
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  if (total === 0) return { ok: false, reason: 'empty' };
  const buffer = new ArrayBuffer(total);
  const bytes = new Uint8Array(buffer);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { ok: true, bytes, buffer };
}

/**
 * Reads the request body as an image and saves it for `userId`. The body is the raw image bytes
 * (not JSON or a form), at most 100 KB, and must really be a JPEG, PNG or WebP: the type is
 * judged from the bytes, not from the Content-Type header the sender chose.
 */
export async function saveUploadedAvatar(
  c: Context<AppContext>,
  userId: number,
): Promise<Response> {
  if (isDemoMode(c.env)) return c.json({ error: 'demo_uploads_disabled' }, 403);
  const body = await readBoundedBody(c.req.raw, MAX_AVATAR_BYTES);
  if (!body.ok) {
    return body.reason === 'too_large'
      ? c.json({ error: 'too_large' }, 413)
      : c.json({ error: 'invalid_input' }, 400);
  }

  const type = sniffAvatarType(body.bytes);
  if (!type) return c.json({ error: 'unsupported_type' }, 415);

  const avatarVersion = await setAvatar(c.env.DB, userId, { type, bytes: body.buffer }, Date.now());
  return c.json({ avatarVersion });
}

/**
 * Sends a binary image response with strict cache/security headers. Versioned `?v=<version>` URLs
 * may be cached privately for a year; unversioned or stale requests are `no-store`.
 */
function sendBinaryImage(
  c: Context<AppContext>,
  image: { type: string; bytes: Uint8Array; version: number },
): Response {
  const versionMatches = c.req.query('v') === String(image.version);
  return new Response(image.bytes, {
    headers: {
      'Content-Type': image.type,
      'Cache-Control': versionMatches
        ? 'private, max-age=31536000, immutable'
        : 'private, no-store',
      Vary: 'Cookie',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

/**
 * Sends a person's picture. When the request carries the current `?v=<avatarVersion>`, the URL
 * uniquely identifies this image version and may be kept in a private cache for a year; unversioned
 * or stale-version requests are marked `no-store` so shared family browsers never show an old
 * picture across account switches. `Vary: Cookie` keeps authenticated responses separated by session.
 */
export async function sendAvatar(c: Context<AppContext>, userId: number): Promise<Response> {
  const avatar = await getAvatar(c.env.DB, userId);
  if (!avatar) return c.json({ error: 'not_found' }, 404);
  return sendBinaryImage(c, avatar);
}

/**
 * Reads the request body as a reward photo and saves it for `rewardId` (ADR 0044). Uses the same
 * bounded stream read, 100 KB cap, and magic-byte sniffing as profile avatars (ADR 0026).
 */
export async function saveUploadedRewardImage(
  c: Context<AppContext>,
  rewardId: number,
): Promise<Response> {
  if (isDemoMode(c.env)) return c.json({ error: 'demo_uploads_disabled' }, 403);
  const body = await readBoundedBody(c.req.raw, MAX_REWARD_IMAGE_BYTES);
  if (!body.ok) {
    return body.reason === 'too_large'
      ? c.json({ error: 'too_large' }, 413)
      : c.json({ error: 'invalid_input' }, 400);
  }

  const type = sniffRewardImageType(body.bytes);
  if (!type) return c.json({ error: 'unsupported_type' }, 415);

  const imageVersion = await setRewardImage(
    c.env.DB,
    rewardId,
    { type, bytes: body.buffer },
    Date.now(),
  );
  return c.json({ imageVersion });
}

/** Sends a reward's stored photo with versioned private caching and nosniff headers. */
export async function sendRewardImage(c: Context<AppContext>, rewardId: number): Promise<Response> {
  const image = await getRewardImage(c.env.DB, rewardId);
  if (!image) return c.json({ error: 'not_found' }, 404);
  return sendBinaryImage(c, image);
}
