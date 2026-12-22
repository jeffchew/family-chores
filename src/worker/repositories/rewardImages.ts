// Repository for reward photos (migrations/0036_one_time_rewards_and_photos.sql, ADR 0044).
// Permanent.
//
// Why a separate repository from rewards.ts: BLOB reads and writes stay isolated from catalog
// queries, mirroring avatars.ts (ADR 0026). Reuses the same allowed image types, magic-byte
// sniffing, and 100 KB cap so reward photos stay small in D1 and within Cloudflare free-tier limits.
import { MAX_AVATAR_BYTES, sniffAvatarType, type AvatarType } from './avatars';

export type RewardImageType = AvatarType;

// Same strict 100 KB storage ceiling as profile avatars (ADR 0026).
export const MAX_REWARD_IMAGE_BYTES = MAX_AVATAR_BYTES;

/** Magic-byte sniffing for reward photos (JPEG, PNG, WebP). Never trusts Content-Type. */
export const sniffRewardImageType = sniffAvatarType;

/**
 * Saves or replaces a reward's photo and returns its stored version.
 *
 * `updated_at` strictly increases on replace even within the same millisecond so immutable
 * `?v=<imageVersion>` caches never serve a stale image.
 */
export async function setRewardImage(
  db: D1Database,
  rewardId: number,
  image: { type: RewardImageType; bytes: ArrayBuffer },
  version: number,
): Promise<number> {
  const row = await db
    .prepare(
      `INSERT INTO reward_images (reward_id, content_type, bytes, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (reward_id) DO UPDATE SET
         content_type = excluded.content_type,
         bytes = excluded.bytes,
         updated_at = MAX(reward_images.updated_at + 1, excluded.updated_at)
       RETURNING updated_at`,
    )
    .bind(rewardId, image.type, image.bytes, version)
    .first<{ updated_at: number }>();
  return row?.updated_at ?? version;
}

/** Removes a reward's photo so it falls back to its Carbon icon. Fine if it had none. */
export async function deleteRewardImage(db: D1Database, rewardId: number): Promise<void> {
  await db.prepare('DELETE FROM reward_images WHERE reward_id = ?').bind(rewardId).run();
}

/** A reward's stored photo bytes and version, or null when it has none. */
export async function getRewardImage(
  db: D1Database,
  rewardId: number,
): Promise<{ type: RewardImageType; bytes: Uint8Array; version: number } | null> {
  const row = await db
    .prepare('SELECT content_type, bytes, updated_at FROM reward_images WHERE reward_id = ?')
    .bind(rewardId)
    .first<{ content_type: RewardImageType; bytes: ArrayBuffer | number[]; updated_at: number }>();
  return row
    ? { type: row.content_type, bytes: new Uint8Array(row.bytes), version: row.updated_at }
    : null;
}

/**
 * True when an active reward exists with this id. Used before saving a photo so a parent cannot
 * attach an image to a missing or archived reward.
 */
export async function activeRewardExists(db: D1Database, rewardId: number): Promise<boolean> {
  const row = await db
    .prepare('SELECT 1 AS ok FROM rewards WHERE id = ? AND archived = 0')
    .bind(rewardId)
    .first<{ ok: number }>();
  return row !== null;
}

/**
 * True when `kidId` is allowed to view `rewardId`'s photo (ADR 0003 sibling isolation): the reward
 * is currently offered to this kid, OR this kid has a redemption or savings goal referencing it
 * (so Home history and Goal views still show the photo after archive or unassignment).
 */
export async function kidCanViewRewardImage(
  db: D1Database,
  kidId: number,
  rewardId: number,
): Promise<boolean> {
  const row = await db
    .prepare(
      `SELECT 1 AS ok
       WHERE EXISTS (SELECT 1 FROM reward_kids WHERE reward_id = ? AND kid_id = ?)
          OR EXISTS (SELECT 1 FROM reward_redemptions WHERE kid_id = ? AND reward_id = ?)
          OR EXISTS (SELECT 1 FROM savings_goals WHERE kid_id = ? AND reward_id = ?)`,
    )
    .bind(rewardId, kidId, kidId, rewardId, kidId, rewardId)
    .first<{ ok: number }>();
  return row !== null;
}
