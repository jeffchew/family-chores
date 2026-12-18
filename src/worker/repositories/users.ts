// Repository for the users table (migrations/0002_auth.sql). Permanent.
//
// Why a repository: ADR 0003 requires all SQL to live in src/worker/repositories, so routes
// never touch the database directly. An ESLint rule enforces this.
import type { Actor, Role } from '../actor';

// Raw column names as stored in the database (snake_case). Mapped to Actor before leaving here
// so the rest of the app only deals with the camelCase Actor shape.
interface UserRow {
  id: number;
  role: Role;
  display_name: string;
}

/**
 * Finds an ACTIVE person by email, for sign-in. A deactivated person is treated exactly like
 * an unknown email, so they cannot sign in and nothing reveals that the account exists.
 *
 * @param db    The D1 database binding.
 * @param email Already trimmed and lower-cased by the caller (the table enforces lower-case).
 * @returns The person as an Actor, or null if not found or deactivated.
 */
export async function findActiveUserByEmail(db: D1Database, email: string): Promise<Actor | null> {
  const row = await db
    .prepare('SELECT id, role, display_name FROM users WHERE email = ? AND active = 1')
    .bind(email)
    .first<UserRow>();
  return row ? { id: row.id, role: row.role, displayName: row.display_name } : null;
}

/**
 * Adds a person. Used by the parent "add a person" screen (a later slice), the first-parent
 * setup, and tests.
 *
 * @returns The new person's id.
 */
export async function createUser(
  db: D1Database,
  user: { role: Role; displayName: string; email: string; now: number },
): Promise<number> {
  const result = await db
    .prepare('INSERT INTO users (role, display_name, email, created_at) VALUES (?, ?, ?, ?)')
    .bind(user.role, user.displayName, user.email, user.now)
    .run();
  return result.meta.last_row_id;
}

// One row of the people list a parent sees. avatarVersion is when the picture was saved (it goes
// in the image URL so a new picture is a new URL), or null if the person has none.
export interface PersonSummary {
  id: number;
  role: Role;
  displayName: string;
  email: string;
  active: boolean;
  avatarVersion: number | null;
}

/** Lists everyone in the household, parents first, for the parent "People" screen. */
export async function listPeople(db: D1Database): Promise<PersonSummary[]> {
  const { results } = await db
    .prepare(
      `SELECT u.id, u.role, u.display_name, u.email, u.active, a.updated_at AS avatar_version
       FROM users u LEFT JOIN user_avatars a ON a.user_id = u.id
       ORDER BY u.role = 'kid', u.display_name COLLATE NOCASE`,
    )
    .all<{
      id: number;
      role: Role;
      display_name: string;
      email: string;
      active: number;
      avatar_version: number | null;
    }>();
  return results.map((r) => ({
    id: r.id,
    role: r.role,
    displayName: r.display_name,
    email: r.email,
    active: r.active === 1,
    avatarVersion: r.avatar_version,
  }));
}

/** True if a person with this id exists (active or not). */
export async function userExists(db: D1Database, userId: number): Promise<boolean> {
  const row = await db.prepare('SELECT 1 AS found FROM users WHERE id = ?').bind(userId).first();
  return row !== null;
}

/**
 * Which of the given ids are ACTIVE kids. Used when assigning a chore: a parent id, a
 * deactivated kid or a made-up id is simply missing from the answer, so the caller can refuse.
 *
 * @param ids At most a handful (the household is small). Callers cap the list.
 */
export async function findActiveKidIds(db: D1Database, ids: number[]): Promise<Set<number>> {
  if (ids.length === 0) return new Set();
  const placeholders = ids.map(() => '?').join(', ');
  const { results } = await db
    .prepare(`SELECT id FROM users WHERE role = 'kid' AND active = 1 AND id IN (${placeholders})`)
    .bind(...ids)
    .all<{ id: number }>();
  return new Set(results.map((r) => r.id));
}

/**
 * A kid's current balance in whole cents, read from users.balance_cents.
 * Why the cache and not the ledger sum: every ledger writer recomputes that column in the same batch
 * (invariant I1), so it equals the ledger, and one row read replaces a read per ledger row. A missing
 * kid has 0. Callers must already have checked who may see this kid's money (ADR 0003).
 */
export async function getKidBalanceCents(db: D1Database, kidId: number): Promise<number> {
  const row = await db
    .prepare('SELECT balance_cents AS cents FROM users WHERE id = ?')
    .bind(kidId)
    .first<{ cents: number }>();
  return row?.cents ?? 0;
}

// One active kid with their money, for the parent's Home screen (ADR 0016, ADR 0035).
export interface KidBalance {
  id: number;
  displayName: string;
  balanceCents: number;
  savingsCents: number;
  avatarVersion: number | null;
}

/**
 * Every ACTIVE kid with their spendable and savings balances, A to Z, for the parent's Home screen.
 * Why the cache: users.balance_cents (I1) and users.savings_cents (I7) equal their respective
 * append-only ledgers, so the screen reads one row per kid instead of every ledger row.
 */
export async function listKidBalances(db: D1Database): Promise<KidBalance[]> {
  const { results } = await db
    .prepare(
      `SELECT u.id, u.display_name, u.balance_cents AS cents, u.savings_cents,
              a.updated_at AS avatar_version
       FROM users u
       LEFT JOIN user_avatars a ON a.user_id = u.id
       WHERE u.role = 'kid' AND u.active = 1
       ORDER BY u.display_name COLLATE NOCASE`,
    )
    .all<{
      id: number;
      display_name: string;
      cents: number;
      savings_cents: number;
      avatar_version: number | null;
    }>();
  return results.map((r) => ({
    id: r.id,
    displayName: r.display_name,
    balanceCents: r.cents,
    savingsCents: r.savings_cents,
    avatarVersion: r.avatar_version,
  }));
}

/**
 * True if any person, active or not, already uses this address. Used to answer 409 on add and edit.
 *
 * @param exceptUserId When editing, the person being edited, so keeping their own address is fine.
 */
export async function emailExists(
  db: D1Database,
  email: string,
  exceptUserId?: number,
): Promise<boolean> {
  const row = await db
    .prepare('SELECT 1 AS found FROM users WHERE email = ? AND id IS NOT ?')
    .bind(email, exceptUserId ?? null)
    .first();
  return row !== null;
}

/**
 * True if an error came from SQLite rejecting a duplicate `users.email`. Used by admin routes to
 * turn a concurrent race on createUser/updateUser into a clean 409 `email_taken`.
 */
export function isEmailUniqueError(err: unknown): boolean {
  const parts: string[] = [];
  let cur: unknown = err;
  for (let depth = 0; cur && depth < 4; depth += 1) {
    if (cur instanceof Error) {
      parts.push(cur.message);
      cur = (cur as { cause?: unknown }).cause;
    } else {
      parts.push(String(cur));
      break;
    }
  }
  return /UNIQUE constraint failed:\s*users\.email/i.test(parts.join(' '));
}

/**
 * Changes a person's name, email and/or sign-in switch. Only the fields given change (the rest
 * keep their value). Their history stays. Switching sign-in off stops existing sessions at once
 * because findActorBySession checks `active` on every request. When the email actually changes,
 * existing sessions and their push tokens are revoked atomically in the same batch so the person
 * must re-verify ownership of the new address. Role is not editable: a kid's chores and money
 * belong to a kid.
 *
 * @returns true if the person exists.
 */
export async function updateUser(
  db: D1Database,
  userId: number,
  changes: { displayName?: string; email?: string; active?: boolean },
  now?: number,
): Promise<boolean> {
  const activeParam = changes.active === undefined ? null : changes.active ? 1 : 0;
  const deactivating = changes.active === false;
  if (deactivating || changes.email !== undefined) {
    const revokedAt = now ?? Math.floor(Date.now() / 1000);
    // Revoke sessions and push tokens atomically in the same batch when deactivating an account
    // (so reactivating later cannot resurrect old 90-day cookies) or when the email actually
    // changes (requiring re-verification of the new address). If the UPDATE hits a UNIQUE conflict
    // on users.email, D1 rolls back the whole batch.
    const deletePushStmt = deactivating
      ? db.prepare('DELETE FROM push_tokens WHERE user_id = ?').bind(userId)
      : db
          .prepare(
            `DELETE FROM push_tokens
             WHERE user_id = ?
               AND EXISTS (SELECT 1 FROM users WHERE id = ? AND email != ?)`,
          )
          .bind(userId, userId, changes.email!);
    const revokeSessionsStmt = deactivating
      ? db
          .prepare(
            `UPDATE sessions SET revoked_at = ?
             WHERE user_id = ? AND revoked_at IS NULL`,
          )
          .bind(revokedAt, userId)
      : db
          .prepare(
            `UPDATE sessions SET revoked_at = ?
             WHERE user_id = ? AND revoked_at IS NULL
               AND EXISTS (SELECT 1 FROM users WHERE id = ? AND email != ?)`,
          )
          .bind(revokedAt, userId, userId, changes.email!);
    const [, , updateRes] = await db.batch([
      deletePushStmt,
      revokeSessionsStmt,
      db
        .prepare(
          `UPDATE users SET display_name = COALESCE(?, display_name), email = COALESCE(?, email),
           active = COALESCE(?, active) WHERE id = ?`,
        )
        .bind(changes.displayName ?? null, changes.email ?? null, activeParam, userId),
    ]);
    return (updateRes?.meta.changes ?? 0) > 0;
  }
  const result = await db
    .prepare(
      `UPDATE users SET display_name = COALESCE(?, display_name),
       active = COALESCE(?, active) WHERE id = ?`,
    )
    .bind(changes.displayName ?? null, activeParam, userId)
    .run();
  return result.meta.changes > 0;
}
