// Repository for the login_challenges table (migrations/0002_auth.sql). Permanent.
//
// A "challenge" is one sign-in code that was requested. Besides holding the code (hashed), the
// rows double as the rate-limit counters, so no extra service is needed (ADR 0001).

// Shared 15-minute rate-limit window used for both request/verify throttling and pruning.
export const AUTH_RATE_WINDOW_SECONDS = 15 * 60;

/**
 * Atomically checks both the per-email and (when a client IP is known) per-IP rate limits and
 * records a requested sign-in code in a single SQLite statement. Called for EVERY request,
 * including unregistered emails, so the rate limits also slow down anyone probing for registered
 * addresses and concurrent requests cannot race past the limits.
 *
 * When `ipHash` is null (missing `CF-Connecting-IP`), an empty string is stored to satisfy the
 * NOT NULL column and the per-IP count is skipped so unrelated requests without an IP header do
 * not share a single bucket.
 *
 * @returns true if the challenge was inserted, false if either rate limit was reached.
 */
export async function tryInsertChallenge(
  db: D1Database,
  challenge: {
    email: string;
    codeHmac: string;
    ipHash: string | null;
    now: number;
    expiresAt: number;
    windowStart: number;
    maxPerEmail: number;
    maxPerIp: number;
  },
): Promise<boolean> {
  const result = await db
    .prepare(
      `INSERT INTO login_challenges (email, code_hmac, created_at, expires_at, ip_hash)
       SELECT ?, ?, ?, ?, ?
       WHERE (SELECT COUNT(*) FROM login_challenges WHERE email = ? AND created_at >= ?) < ?
         AND (
           ? IS NULL
           OR (SELECT COUNT(*) FROM login_challenges WHERE ip_hash = ? AND created_at >= ?) < ?
         )`,
    )
    .bind(
      challenge.email,
      challenge.codeHmac,
      challenge.now,
      challenge.expiresAt,
      challenge.ipHash ?? '',
      challenge.email,
      challenge.windowStart,
      challenge.maxPerEmail,
      challenge.ipHash,
      challenge.ipHash ?? '',
      challenge.windowStart,
      challenge.maxPerIp,
    )
    .run();
  return result.meta.changes === 1;
}

/**
 * Atomically increments the per-IP verify attempt counter for the current fixed window while
 * below `maxPerIp`. Once at the cap, the conditional DO UPDATE matches 0 rows (zero D1 writes)
 * and returns false so the caller rejects with 429 before touching `login_challenges`.
 */
export async function recordVerifyAttempt(
  db: D1Database,
  ipHash: string,
  windowStart: number,
  maxPerIp: number,
): Promise<boolean> {
  const result = await db
    .prepare(
      `INSERT INTO auth_verify_limits (ip_hash, window_start, attempts)
       VALUES (?, ?, 1)
       ON CONFLICT (ip_hash, window_start) DO UPDATE
       SET attempts = attempts + 1
       WHERE attempts < ?`,
    )
    .bind(ipHash, windowStart, maxPerIp)
    .run();
  return result.meta.changes > 0;
}

/**
 * Opportunistically removes expired challenges that are also outside the rate-limit window, plus
 * finished verify rate-limit windows. Uses indexes on `created_at` and `window_start`.
 */
export async function pruneExpiredChallenges(
  db: D1Database,
  now: number,
  rateWindowSeconds: number,
): Promise<void> {
  const createdBefore = now - rateWindowSeconds;
  const currentWindow = Math.floor(now / rateWindowSeconds) * rateWindowSeconds;
  await db.batch([
    db
      .prepare('DELETE FROM login_challenges WHERE created_at < ? AND expires_at <= ?')
      .bind(createdBefore, now),
    db.prepare('DELETE FROM auth_verify_limits WHERE window_start < ?').bind(currentWindow),
  ]);
}

/**
 * Spends one guess against the newest code for this email, and returns that code's stored hash
 * so the caller can compare it. Returns null if there is nothing left to guess against: no code
 * was requested, it expired, it was already used, or it has run out of attempts.
 *
 * Why one UPDATE ... RETURNING: counting the attempt and reading the code happen in a single
 * atomic statement. Two guesses sent at the same instant therefore cannot both slip in under
 * the limit, which a separate "read, then increment" would allow.
 *
 * Only the NEWEST code is ever checked, so asking for a fresh code retires the older ones.
 */
export async function spendAttempt(
  db: D1Database,
  email: string,
  now: number,
  maxAttempts: number,
): Promise<{ id: number; codeHmac: string } | null> {
  const row = await db
    .prepare(
      `UPDATE login_challenges SET attempts = attempts + 1
       WHERE id = (
         SELECT id FROM login_challenges WHERE email = ? ORDER BY created_at DESC, id DESC LIMIT 1
       )
         AND consumed_at IS NULL AND expires_at > ? AND attempts < ?
       RETURNING id, code_hmac`,
    )
    .bind(email, now, maxAttempts)
    .first<{ id: number; code_hmac: string }>();
  return row ? { id: row.id, codeHmac: row.code_hmac } : null;
}

/**
 * Marks a code as used so it can never be used again.
 *
 * @returns true if this call used it, false if it was already used (for example by a second
 *          request racing this one). Only a true result may go on to create a session.
 */
export async function consumeChallenge(db: D1Database, id: number, now: number): Promise<boolean> {
  const result = await db
    .prepare('UPDATE login_challenges SET consumed_at = ? WHERE id = ? AND consumed_at IS NULL')
    .bind(now, id)
    .run();
  return result.meta.changes === 1;
}
