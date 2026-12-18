// Schema tests for the auth tables (migration 0002). Permanent. Run by `npm test`.
//
// Why: the database constraints are the last line of defence if application code has a bug
// (for example a mixed-case email or an unknown role). These tests prove the constraints
// actually reject bad rows, so a future edit to the migration cannot weaken them silently.
// Raw SQL is allowed here: the repository-only rule (ADR 0003) applies to src/, not tests/.
import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';

// Inserts a user and returns the statement result. Defaults describe a valid kid.
function insertUser(email: string, role = 'kid') {
  return env.DB.prepare(
    'INSERT INTO users (role, display_name, email, created_at) VALUES (?, ?, ?, ?)',
  )
    .bind(role, 'Test', email, 1)
    .run();
}

describe('users table', () => {
  it('accepts a valid user', async () => {
    const res = await insertUser('kid@example.test');
    expect(res.success).toBe(true);
  });

  it('rejects an unknown role', async () => {
    await expect(insertUser('role@example.test', 'admin')).rejects.toThrow();
  });

  it('rejects a mixed-case email, so sign-in lookups stay exact', async () => {
    await expect(insertUser('Mixed@Example.test')).rejects.toThrow();
  });

  it('rejects a duplicate email', async () => {
    await insertUser('dupe@example.test');
    await expect(insertUser('dupe@example.test')).rejects.toThrow();
  });
});

describe('sessions table', () => {
  it('stores only a hash and can be revoked without deleting the row', async () => {
    const user = await insertUser('device@example.test');
    const userId = user.meta.last_row_id;
    await env.DB.prepare(
      `INSERT INTO sessions (id_hash, user_id, device_label, created_at, expires_at, last_seen_at)
       VALUES ('hash-1', ?, 'Android Chrome', 1, 2, 1)`,
    )
      .bind(userId)
      .run();
    await env.DB.prepare("UPDATE sessions SET revoked_at = 5 WHERE id_hash = 'hash-1'").run();
    const row = await env.DB.prepare(
      "SELECT revoked_at FROM sessions WHERE id_hash = 'hash-1'",
    ).first<{
      revoked_at: number | null;
    }>();
    expect(row?.revoked_at).toBe(5);
  });
});

describe('login_challenges table', () => {
  it('starts with zero attempts and is not consumed', async () => {
    await env.DB.prepare(
      `INSERT INTO login_challenges (email, code_hmac, created_at, expires_at, ip_hash)
       VALUES ('someone@example.test', 'hmac', 1, 601, 'iphash')`,
    ).run();
    const row = await env.DB.prepare(
      "SELECT attempts, consumed_at FROM login_challenges WHERE email = 'someone@example.test'",
    ).first<{ attempts: number; consumed_at: number | null }>();
    expect(row).toEqual({ attempts: 0, consumed_at: null });
  });
});
