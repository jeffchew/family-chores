// Repository for the app_meta table (migrations/0001_app_meta.sql). Permanent.
//
// Why a repository: ADR 0003 requires all SQL to live in src/worker/repositories, so routes
// never touch the database directly. An ESLint rule enforces this.

/**
 * Reads one value from app_meta, a small key/value table for app-level facts such as the
 * schema phase.
 *
 * @param db  The D1 database binding.
 * @param key The meta key to look up, for example 'schema_phase'.
 * @returns The stored value, or null if the key does not exist.
 */
export async function getMeta(db: D1Database, key: string): Promise<string | null> {
  // Always bind values with ? instead of building the SQL string, to prevent SQL injection.
  const row = await db
    .prepare('SELECT value FROM app_meta WHERE key = ?')
    .bind(key)
    .first<{ value: string }>();
  return row?.value ?? null;
}

/**
 * Writes one value to app_meta, creating the key if it is new. Used for app-level switches such
 * as the shop on/off setting (ADR 0010).
 *
 * @param db    The D1 database binding.
 * @param key   The meta key, for example 'shop_enabled'.
 * @param value The text to store.
 */
export async function setMeta(db: D1Database, key: string, value: string): Promise<void> {
  // An upsert, so the same call works whether or not the key exists yet.
  await db
    .prepare(
      `INSERT INTO app_meta (key, value) VALUES (?, ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value`,
    )
    .bind(key, value)
    .run();
}
