// Repository for the rewards shop catalog: rewards, the kids who may buy each one, and each
// kid's own shop open/closed switch (ADR 0010, ADR 0011). Permanent.
//
// Why this file exists: parents manage rewards and kids read the ones offered to them. Both need
// the same queries, so they live in one place. Buying has its own repository, redemptions.ts
// (ADR 0019).
//
// Why a repository: ADR 0003 requires all SQL to live in src/worker/repositories.

// One kid's shop switch, as the parent's Rewards screen lists it.
export interface KidShop {
  kidId: number;
  name: string;
  // True when this kid can see the shop open. False when a parent has closed it for them.
  enabled: boolean;
}

// A reward as the parent list and the edit form see it.
export interface Reward {
  id: number;
  title: string;
  description: string;
  priceCents: number;
  // How many times one kid may buy it per New York day. Enforced when a kid requests (ADR 0019).
  // Always 1 when `oneTime` is true.
  dailyLimit: number;
  // True when each assigned kid may buy this reward at most once across all time (ADR 0044).
  oneTime: boolean;
  // Key of a Carbon icon (ADR 0009), or null for the default.
  icon: string | null;
  // Version timestamp of the attached reward photo, or null when using an icon (ADR 0044).
  imageVersion: number | null;
  // Key of the sound played when a kid buys it, or null for no sound. Set by a parent only.
  sound: string | null;
  // Active kids who may buy it.
  kids: { id: number; name: string }[];
  // For one-time rewards only: active kids who have a pending or approved redemption for it.
  purchasedBy: { kidId: number; name: string; status: 'pending' | 'approved' }[];
}

// What a kid sees in the shop: the reward without the list of kids or sibling purchase states.
export type KidReward = Omit<Reward, 'kids' | 'purchasedBy'>;

// Everything needed to create or fully replace a reward.
export interface RewardInput {
  title: string;
  description: string;
  priceCents: number;
  dailyLimit: number;
  // Left out means repeatable (false).
  oneTime?: boolean;
  icon: string | null;
  // Left out means no sound.
  sound?: string | null;
  kidIds: number[];
  now: number;
}

// The row shape returned by the rewards queries.
interface RewardRow {
  id: number;
  title: string;
  description: string;
  price_cents: number;
  daily_limit: number;
  one_time: number;
  icon: string | null;
  image_version: number | null;
  sound: string | null;
}

// One-time purchase status row per (reward, kid) for parent catalog display.
interface PurchasedByRow {
  reward_id: number;
  kid_id: number;
  display_name: string;
  state: number;
}

// Turns a database row into the API shape.
function toKidReward(row: RewardRow): KidReward {
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    priceCents: row.price_cents,
    dailyLimit: row.daily_limit,
    oneTime: row.one_time === 1,
    icon: row.icon,
    imageVersion: row.image_version,
    sound: row.sound,
  };
}

/**
 * True when the shop is open for this kid. Anyone who is not a kid, or an unknown id, counts as
 * open, because the switch only ever closes a shop and a closed shop must be a deliberate act.
 */
export async function isShopOpenForKid(db: D1Database, kidId: number): Promise<boolean> {
  const row = await db
    .prepare("SELECT shop_open FROM users WHERE id = ? AND role = 'kid'")
    .bind(kidId)
    .first<{ shop_open: number }>();
  return row ? row.shop_open === 1 : true;
}

/**
 * Opens or closes one kid's shop. Rewards and the other kid are untouched.
 *
 * @returns true if an active kid with that id exists, false otherwise (nothing changes).
 */
export async function setKidShopOpen(
  db: D1Database,
  kidId: number,
  enabled: boolean,
): Promise<boolean> {
  const result = await db
    .prepare("UPDATE users SET shop_open = ? WHERE id = ? AND role = 'kid' AND active = 1")
    .bind(enabled ? 1 : 0, kidId)
    .run();
  return result.meta.changes > 0;
}

/** Each active kid with their own shop switch, A to Z, for the parent's Rewards screen. */
export async function listKidShops(db: D1Database): Promise<KidShop[]> {
  const { results } = await db
    .prepare(
      `SELECT id, display_name, shop_open FROM users
       WHERE role = 'kid' AND active = 1 ORDER BY display_name COLLATE NOCASE, id`,
    )
    .all<{ id: number; display_name: string; shop_open: number }>();
  return results.map((r) => ({ kidId: r.id, name: r.display_name, enabled: r.shop_open === 1 }));
}

/**
 * Lists the active rewards for the parent screen, A to Z, each with the active kids who may buy
 * it. Batched into one D1 round-trip and filtered to active rewards only.
 */
export async function listRewards(db: D1Database): Promise<Reward[]> {
  const [rewardsRes, kidsRes, purchasedRes] = await db.batch([
    db.prepare(
      `SELECT r.id, r.title, r.description, r.price_cents, r.daily_limit, r.one_time, r.icon,
              ri.updated_at AS image_version, r.sound
       FROM rewards r
       LEFT JOIN reward_images ri ON ri.reward_id = r.id
       WHERE r.archived = 0
       ORDER BY r.title COLLATE NOCASE, r.id`,
    ),
    db.prepare(
      `SELECT rk.reward_id, u.id AS kid_id, u.display_name
       FROM reward_kids rk
       JOIN rewards r ON r.id = rk.reward_id AND r.archived = 0
       JOIN users u ON u.id = rk.kid_id
       WHERE u.active = 1
       ORDER BY u.display_name COLLATE NOCASE`,
    ),
    db.prepare(
      `SELECT rr.reward_id, u.id AS kid_id, u.display_name,
              MAX(CASE WHEN rr.status = 'approved' THEN 2 ELSE 1 END) AS state
       FROM rewards r
       JOIN reward_redemptions rr
         ON rr.reward_id = r.id AND rr.status IN ('pending', 'approved')
       JOIN users u ON u.id = rr.kid_id AND u.active = 1
       WHERE r.archived = 0 AND r.one_time = 1
       GROUP BY rr.reward_id, u.id, u.display_name
       ORDER BY u.display_name COLLATE NOCASE`,
    ),
  ]);
  const rows = (rewardsRes?.results ?? []) as RewardRow[];
  const kidRows = (kidsRes?.results ?? []) as {
    reward_id: number;
    kid_id: number;
    display_name: string;
  }[];
  const purchasedRows = (purchasedRes?.results ?? []) as PurchasedByRow[];
  return rows.map((row) => ({
    ...toKidReward(row),
    kids: kidRows
      .filter((k) => k.reward_id === row.id)
      .map((k) => ({ id: k.kid_id, name: k.display_name })),
    purchasedBy: purchasedRows
      .filter((p) => p.reward_id === row.id)
      .map((p) => ({
        kidId: p.kid_id,
        name: p.display_name,
        status: p.state === 2 ? 'approved' : 'pending',
      })),
  }));
}

/** Finds one active reward by id directly (no full-catalog scan). Null if missing or archived. */
export async function getReward(db: D1Database, id: number): Promise<Reward | null> {
  const [rewardRes, kidsRes, purchasedRes] = await db.batch([
    db
      .prepare(
        `SELECT r.id, r.title, r.description, r.price_cents, r.daily_limit, r.one_time, r.icon,
                ri.updated_at AS image_version, r.sound
         FROM rewards r
         LEFT JOIN reward_images ri ON ri.reward_id = r.id
         WHERE r.id = ? AND r.archived = 0`,
      )
      .bind(id),
    db
      .prepare(
        `SELECT u.id AS kid_id, u.display_name
         FROM reward_kids rk
         JOIN users u ON u.id = rk.kid_id
         WHERE rk.reward_id = ? AND u.active = 1
         ORDER BY u.display_name COLLATE NOCASE`,
      )
      .bind(id),
    db
      .prepare(
        `SELECT rr.reward_id, u.id AS kid_id, u.display_name,
                MAX(CASE WHEN rr.status = 'approved' THEN 2 ELSE 1 END) AS state
         FROM rewards r
         JOIN reward_redemptions rr
           ON rr.reward_id = r.id AND rr.status IN ('pending', 'approved')
         JOIN users u ON u.id = rr.kid_id AND u.active = 1
         WHERE r.id = ? AND r.archived = 0 AND r.one_time = 1
         GROUP BY rr.reward_id, u.id, u.display_name
         ORDER BY u.display_name COLLATE NOCASE`,
      )
      .bind(id),
  ]);
  const row = (rewardRes?.results?.[0] ?? null) as RewardRow | null;
  if (!row) return null;
  const kids = ((kidsRes?.results ?? []) as { kid_id: number; display_name: string }[]).map(
    (k) => ({ id: k.kid_id, name: k.display_name }),
  );
  const purchasedBy = ((purchasedRes?.results ?? []) as PurchasedByRow[]).map((p) => ({
    kidId: p.kid_id,
    name: p.display_name,
    status: (p.state === 2 ? 'approved' : 'pending') as 'pending' | 'approved',
  }));
  return { ...toKidReward(row), kids, purchasedBy };
}

// The INSERT for one reward_kids row. The reward id is passed in, or taken from the reward that
// was inserted a moment earlier in the same batch.
function insertRewardKid(
  db: D1Database,
  rewardId: number | null,
  kidId: number,
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO reward_kids (reward_id, kid_id)
       VALUES (COALESCE(?, (SELECT MAX(id) FROM rewards)), ?)`,
    )
    .bind(rewardId, kidId);
}

/**
 * Creates a reward and its kid list in one batch. Why a batch: it is atomic, so a failure leaves
 * no half-made reward, and it counts as one D1 query (Workers Free allows 50). Inside a batch
 * nothing else can write, so the newest reward id is the one just inserted.
 *
 * @returns The new reward's id.
 */
export async function createReward(db: D1Database, input: RewardInput): Promise<number> {
  const oneTime = input.oneTime ? 1 : 0;
  const dailyLimit = oneTime === 1 ? 1 : input.dailyLimit;
  const reward = db
    .prepare(
      `INSERT INTO rewards (title, description, price_cents, daily_limit, one_time, icon, sound, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      input.title,
      input.description,
      input.priceCents,
      dailyLimit,
      oneTime,
      input.icon,
      input.sound ?? null,
      input.now,
    );
  const results = await db.batch([
    reward,
    ...input.kidIds.map((kidId) => insertRewardKid(db, null, kidId)),
  ]);
  return results[0]!.meta.last_row_id;
}

/**
 * Replaces a reward's details and its kid list in one batch. The kid rows are deleted and
 * written again, which is safe because they hold no history (ADR 0010).
 *
 * @returns false if there is no active reward with this id.
 */
export async function updateReward(
  db: D1Database,
  id: number,
  input: RewardInput,
): Promise<boolean> {
  const oneTime = input.oneTime ? 1 : 0;
  const dailyLimit = oneTime === 1 ? 1 : input.dailyLimit;
  const [updateRes] = await db.batch([
    db
      .prepare(
        `UPDATE rewards
         SET title = ?, description = ?, price_cents = ?, daily_limit = ?, one_time = ?, icon = ?, sound = ?
         WHERE id = ? AND archived = 0`,
      )
      .bind(
        input.title,
        input.description,
        input.priceCents,
        dailyLimit,
        oneTime,
        input.icon,
        input.sound ?? null,
        id,
      ),
    db
      .prepare(
        `DELETE FROM reward_kids
         WHERE reward_id = ?
           AND EXISTS (SELECT 1 FROM rewards WHERE id = ? AND archived = 0)`,
      )
      .bind(id, id),
    ...input.kidIds.map((kidId) =>
      db
        .prepare(
          `INSERT INTO reward_kids (reward_id, kid_id)
           SELECT id, ? FROM rewards WHERE id = ? AND archived = 0`,
        )
        .bind(kidId, id),
    ),
  ]);
  return (updateRes?.meta.changes ?? 0) > 0;
}

/**
 * Archives a reward. It disappears from the shop, and nothing is deleted, so purchases
 * can still name it.
 *
 * @returns false if there is no active reward with this id.
 */
export async function archiveReward(db: D1Database, id: number): Promise<boolean> {
  const result = await db
    .prepare('UPDATE rewards SET archived = 1 WHERE id = ? AND archived = 0')
    .bind(id)
    .run();
  return result.meta.changes > 0;
}

/**
 * The shop as one kid sees it: active rewards offered to this kid, A to Z. The kid id is part of
 * the query, so a reward offered only to a sibling can never appear (ADR 0003).
 */
export async function listKidRewards(db: D1Database, kidId: number): Promise<KidReward[]> {
  const { results } = await db
    .prepare(
      `SELECT r.id, r.title, r.description, r.price_cents, r.daily_limit, r.one_time, r.icon,
              ri.updated_at AS image_version, r.sound
       FROM rewards r
       JOIN reward_kids rk ON rk.reward_id = r.id
       LEFT JOIN reward_images ri ON ri.reward_id = r.id
       WHERE rk.kid_id = ? AND r.archived = 0
       ORDER BY r.title COLLATE NOCASE, r.id`,
    )
    .bind(kidId)
    .all<RewardRow>();
  return results.map(toKidReward);
}
