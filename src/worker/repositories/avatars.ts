// Repository for profile images (migrations/0016_avatars.sql, ADR 0026). Permanent.
//
// One picture per person. The browser sends a square 256 x 256 image already shrunk; the Worker only
// checks that the bytes are really an image of an allowed type and small enough, then stores them.

// The image types the browser can produce from a canvas (WebP, with JPEG as the fallback) plus PNG.
export type AvatarType = 'image/webp' | 'image/jpeg' | 'image/png';

// The most a stored picture may weigh. A 256 x 256 WebP or JPEG is far below this.
export const MAX_AVATAR_BYTES = 100 * 1024;

/**
 * Works out what an upload really is from its first bytes (its "magic number"), not from the
 * Content-Type header, which the sender controls. Returns null for anything that is not one of the
 * allowed types.
 */
export function sniffAvatarType(bytes: Uint8Array): AvatarType | null {
  const startsWith = (sig: number[], at = 0) => sig.every((b, i) => bytes[at + i] === b);
  if (startsWith([0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (startsWith([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  // WebP is "RIFF", four size bytes, then "WEBP".
  if (startsWith([0x52, 0x49, 0x46, 0x46]) && startsWith([0x57, 0x45, 0x42, 0x50], 8)) {
    return 'image/webp';
  }
  return null;
}

/**
 * Saves or replaces a person's picture and returns its stored version.
 *
 * On replacement, `updated_at` is guaranteed to strictly increase even if two uploads land in the
 * same millisecond, so immutable `?v=<avatarVersion>` caches never serve a stale picture.
 */
export async function setAvatar(
  db: D1Database,
  userId: number,
  image: { type: AvatarType; bytes: ArrayBuffer },
  version: number,
): Promise<number> {
  const row = await db
    .prepare(
      `INSERT INTO user_avatars (user_id, content_type, bytes, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (user_id) DO UPDATE SET
         content_type = excluded.content_type,
         bytes = excluded.bytes,
         updated_at = MAX(user_avatars.updated_at + 1, excluded.updated_at)
       RETURNING updated_at`,
    )
    .bind(userId, image.type, image.bytes, version)
    .first<{ updated_at: number }>();
  return row?.updated_at ?? version;
}

/** Removes a person's picture, so they fall back to their initials. Fine if they had none. */
export async function deleteAvatar(db: D1Database, userId: number): Promise<void> {
  await db.prepare('DELETE FROM user_avatars WHERE user_id = ?').bind(userId).run();
}

/** The picture's version (when it was saved), or null if the person has none. */
export async function getAvatarVersion(db: D1Database, userId: number): Promise<number | null> {
  const row = await db
    .prepare('SELECT updated_at FROM user_avatars WHERE user_id = ?')
    .bind(userId)
    .first<{ updated_at: number }>();
  return row?.updated_at ?? null;
}

/** A person's picture, or null if they have none. */
export async function getAvatar(
  db: D1Database,
  userId: number,
): Promise<{ type: AvatarType; bytes: Uint8Array; version: number } | null> {
  const row = await db
    .prepare('SELECT content_type, bytes, updated_at FROM user_avatars WHERE user_id = ?')
    .bind(userId)
    .first<{ content_type: AvatarType; bytes: ArrayBuffer | number[]; updated_at: number }>();
  // D1 hands a BLOB back as an ArrayBuffer or as a plain array of numbers. Uint8Array takes both.
  return row
    ? { type: row.content_type, bytes: new Uint8Array(row.bytes), version: row.updated_at }
    : null;
}
