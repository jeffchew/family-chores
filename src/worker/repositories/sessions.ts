// Repository for the sessions table (migrations/0002_auth.sql). Permanent.
//
// A session is one signed-in device. The browser holds a random token and the database holds
// only its hash (`idHash`), so a leaked database cannot be turned into a working cookie.
import type { Actor, Role } from '../actor';

/** Stores a new session for a person who just proved they own their email. */
export async function insertSession(
  db: D1Database,
  session: { idHash: string; userId: number; deviceLabel: string; now: number; expiresAt: number },
): Promise<void> {
  await db
    .prepare(
      `INSERT INTO sessions (id_hash, user_id, device_label, created_at, expires_at, last_seen_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
    )
    .bind(
      session.idHash,
      session.userId,
      session.deviceLabel,
      session.now,
      session.expiresAt,
      session.now,
    )
    .run();
}

/**
 * Looks up a live session and returns both the Actor and `lastSeenAt` so `requireSession` can
 * skip the sequential `touchSession` D1 UPDATE whenever the session was already touched recently.
 */
export async function findSessionForRequest(
  db: D1Database,
  idHash: string,
  now: number,
): Promise<{ actor: Actor; lastSeenAt: number } | null> {
  const row = await db
    .prepare(
      `SELECT u.id, u.role, u.display_name, s.last_seen_at
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.id_hash = ? AND s.revoked_at IS NULL AND s.expires_at > ? AND u.active = 1`,
    )
    .bind(idHash, now)
    .first<{ id: number; role: Role; display_name: string; last_seen_at: number }>();
  return row
    ? {
        actor: { id: row.id, role: row.role, displayName: row.display_name },
        lastSeenAt: row.last_seen_at,
      }
    : null;
}

/**
 * Works out who a session cookie belongs to. This is the ONE place a request becomes an Actor
 * (ADR 0003): the actor always comes from the session, never from anything the client sends.
 *
 * A session only counts if it is not revoked, not expired, and its person is still active, so
 * deactivating someone signs them out everywhere at once.
 *
 * @returns The Actor, or null if the token is unknown, revoked, expired, or the person is
 *          deactivated.
 */
export async function findActorBySession(
  db: D1Database,
  idHash: string,
  now: number,
): Promise<Actor | null> {
  const session = await findSessionForRequest(db, idHash, now);
  return session?.actor ?? null;
}

/**
 * Slides a session's expiry forward ("rolling" sessions, spec section 4) so a device that is
 * used at least every few months never has to sign in again.
 *
 * To avoid a database write on every single request, this only writes when the session has not
 * been touched for `minGapSeconds`.
 *
 * @returns true if the session was updated (the caller then also refreshes the cookie lifetime).
 */
export async function touchSession(
  db: D1Database,
  idHash: string,
  now: number,
  newExpiresAt: number,
  minGapSeconds: number,
): Promise<boolean> {
  const result = await db
    .prepare(
      `UPDATE sessions SET last_seen_at = ?, expires_at = ?
       WHERE id_hash = ? AND revoked_at IS NULL AND last_seen_at <= ?`,
    )
    .bind(now, newExpiresAt, idHash, now - minGapSeconds)
    .run();
  return result.meta.changes > 0;
}

// One row of the device list, as shown to the person or a parent.
export interface SessionSummary {
  // Hash of the token. Safe to expose: it cannot be turned back into the cookie. Used as the
  // handle for "sign out this device".
  id: string;
  deviceLabel: string;
  createdAt: number;
  lastSeenAt: number;
}

/** Lists a person's live devices (not revoked, not expired), most recently used first. */
export async function listSessionsForUser(
  db: D1Database,
  userId: number,
  now: number,
): Promise<SessionSummary[]> {
  const { results } = await db
    .prepare(
      `SELECT id_hash, device_label, created_at, last_seen_at FROM sessions
       WHERE user_id = ? AND revoked_at IS NULL AND expires_at > ?
       ORDER BY last_seen_at DESC`,
    )
    .bind(userId, now)
    .all<{ id_hash: string; device_label: string; created_at: number; last_seen_at: number }>();
  return results.map((r) => ({
    id: r.id_hash,
    deviceLabel: r.device_label,
    createdAt: r.created_at,
    lastSeenAt: r.last_seen_at,
  }));
}

/**
 * Signs a device out and deletes any push notification tokens tied to that session. Always scoped
 * by `userId`, so a kid can only ever revoke their own devices and a mistyped id from a parent
 * screen cannot hit another person's session or push tokens.
 *
 * @returns true if a live session of that person was revoked, false if there was none.
 */
export async function revokeSession(
  db: D1Database,
  userId: number,
  idHash: string,
  now: number,
): Promise<boolean> {
  const [revokeRes] = await db.batch([
    db
      .prepare(
        'UPDATE sessions SET revoked_at = ? WHERE id_hash = ? AND user_id = ? AND revoked_at IS NULL',
      )
      .bind(now, idHash, userId),
    db
      .prepare('DELETE FROM push_tokens WHERE session_hash = ? AND user_id = ?')
      .bind(idHash, userId),
  ]);
  return (revokeRes?.meta.changes ?? 0) > 0;
}

/**
 * Opportunistically removes expired and revoked sessions along with any leftover push tokens
 * referencing them (respecting the `push_tokens.session_hash` foreign key). Each statement is
 * served by an index on `sessions.expires_at` or `sessions.revoked_at`.
 */
export async function pruneStaleSessions(db: D1Database, now: number): Promise<void> {
  await db.batch([
    db
      .prepare(
        `DELETE FROM push_tokens
         WHERE session_hash IN (SELECT id_hash FROM sessions WHERE expires_at <= ?)`,
      )
      .bind(now),
    db.prepare(
      `DELETE FROM push_tokens
         WHERE session_hash IN (SELECT id_hash FROM sessions WHERE revoked_at IS NOT NULL)`,
    ),
    db.prepare('DELETE FROM sessions WHERE expires_at <= ?').bind(now),
    db.prepare('DELETE FROM sessions WHERE revoked_at IS NOT NULL'),
  ]);
}
