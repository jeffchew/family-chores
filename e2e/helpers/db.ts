// Isolated local D1 database and local email helpers for Playwright E2E tests. Permanent.
//
// Why it exists: browser tests run against a real local Wrangler Worker backed by SQLite in
// `.wrangler/e2e-state`. Using Node's built-in `node:sqlite` keeps test resets under a few
// milliseconds and lets multi-context tests pre-create valid sessions without tripping the
// `/api/auth/request` IP rate limit (ADR 0001). The real email-code sign-in flow is exercised
// directly by `e2e/auth.spec.ts` using `waitForLoginCode`.
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { buildDemoBaselineSql } from '../../scripts/demo-baseline.js';

const E2E_STATE_DIR = resolve('.wrangler/e2e-state');
const E2E_DEMO_STATE_DIR = resolve('.wrangler/e2e-demo-state');
const E2E_LOG_FILE = join(E2E_STATE_DIR, 'server.log');
const D1_DIR = join(E2E_STATE_DIR, 'v3', 'd1', 'miniflare-D1DatabaseObject');
const DEMO_D1_DIR = join(E2E_DEMO_STATE_DIR, 'v3', 'd1', 'miniflare-D1DatabaseObject');
// Matches SESSION_TTL_SECONDS in src/worker/middleware.ts (90 days).
const SESSION_TTL_SECONDS = 90 * 24 * 60 * 60;

/** A synthetic household person seeded for an E2E test. Never real family data (ADR 0003). */
export interface SeededUser {
  id: number;
  role: 'parent' | 'kid';
  displayName: string;
  email: string;
}

/** The three-person synthetic household used across browser tests (one parent, two kids). */
export interface SeededHousehold {
  parent: SeededUser;
  kidA: SeededUser;
  kidB: SeededUser;
}

/** Cookie shape accepted by Playwright's `BrowserContext.addCookies`. */
export interface SessionCookie {
  name: string;
  value: string;
  url: string;
  httpOnly: boolean;
  secure: boolean;
  sameSite: 'Strict';
}

// Finds the single D1 SQLite file created by Wrangler under the given D1 persistence dir.
function findD1SqlitePath(d1Dir: string = D1_DIR): string {
  if (!existsSync(d1Dir)) {
    throw new Error(`E2E D1 directory not found: ${d1Dir}. Is scripts/e2e-server.js running?`);
  }
  const candidate = readdirSync(d1Dir).find(
    (file) => file.endsWith('.sqlite') && file !== 'metadata.sqlite',
  );
  if (!candidate) {
    throw new Error(`No D1 .sqlite database found in ${d1Dir}`);
  }
  return join(d1Dir, candidate);
}

// Opens the local E2E SQLite database, runs `fn`, and always closes the handle cleanly.
function withDb<T>(fn: (db: DatabaseSync) => T, d1Dir: string = D1_DIR): T {
  const db = new DatabaseSync(findD1SqlitePath(d1Dir));
  try {
    db.exec('PRAGMA foreign_keys = ON;');
    db.exec('PRAGMA busy_timeout = 5000;');
    return fn(db);
  } finally {
    db.close();
  }
}

/** Resets the isolated local demo E2E database to the date-anchored demo baseline (ADR 0037). */
export function resetDemoHousehold(): void {
  const { sql } = buildDemoBaselineSql();
  withDb((db) => {
    db.exec('BEGIN');
    try {
      db.exec(sql);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  }, DEMO_D1_DIR);
}

/** Custom synthetic names/emails for resetHousehold (used by screenshot capture). */
export interface HouseholdNames {
  parent: { displayName: string; email: string };
  kidA: { displayName: string; email: string };
  kidB: { displayName: string; email: string };
}

const DEFAULT_HOUSEHOLD_NAMES: HouseholdNames = {
  parent: { displayName: 'Alex Parent', email: 'parent@example.test' },
  kidA: { displayName: 'Sam Kid', email: 'sam@example.test' },
  kidB: { displayName: 'Riley Kid', email: 'riley@example.test' },
};

/**
 * Wipes every household table (child tables first, matching `tests/helpers.ts`) and seeds one
 * parent and two kids with synthetic `@example.test` addresses so every test starts clean.
 */
export function resetHousehold(names: HouseholdNames = DEFAULT_HOUSEHOLD_NAMES): SeededHousehold {
  return withDb((db) => {
    const now = Math.floor(Date.now() / 1000);
    db.exec('BEGIN');
    try {
      // Only local E2E tests delete from point_ledger; production code treats it as append-only.
      const tables = [
        'countdown_challenge_claims',
        'countdown_challenge_chores',
        'countdown_challenges',
        'chore_badge_claims',
        'chore_badges',
        'monthly_habit_claims',
        'weekly_habit_claims',
        'savings_ledger',
        'investments',
        'savings_goals',
        'point_ledger',
        'bonus_requests',
        'transfers',
        'adjustments',
        'reward_redemptions',
        'chore_submissions',
        'chore_occurrences',
        'chore_assignments',
        'chore_templates',
        'reward_kids',
        'reward_images',
        'rewards',
        'push_tokens',
        'sessions',
        'login_challenges',
        'kid_profiles',
        'user_avatars',
        'users',
      ];
      for (const table of tables) {
        db.exec(`DELETE FROM ${table}`);
      }
      // Reset household settings back to defaults between tests.
      db.prepare("DELETE FROM app_meta WHERE key = 'transfers_auto_approve'").run();

      const insertUser = db.prepare(
        'INSERT INTO users (role, display_name, email, active, created_at) VALUES (?, ?, ?, 1, ?)',
      );
      const seedOne = (role: 'parent' | 'kid', displayName: string, email: string): SeededUser => {
        const result = insertUser.run(role, displayName, email, now);
        return { id: Number(result.lastInsertRowid), role, displayName, email };
      };

      const parent = seedOne('parent', names.parent.displayName, names.parent.email);
      const kidA = seedOne('kid', names.kidA.displayName, names.kidA.email);
      const kidB = seedOne('kid', names.kidB.displayName, names.kidB.email);

      db.exec('COMMIT');
      return { parent, kidA, kidB };
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  });
}

/**
 * Runs a small synthetic-data adjustment against the isolated local E2E SQLite database.
 * Used only by screenshot capture (e.g., shifting investment/savings start dates backward so
 * progress bars and accrued interest look realistic without altering production APIs).
 */
export function updateE2eDb(fn: (db: DatabaseSync) => void): void {
  withDb((db) => {
    db.exec('BEGIN');
    try {
      fn(db);
      db.exec('COMMIT');
    } catch (err) {
      db.exec('ROLLBACK');
      throw err;
    }
  });
}

/**
 * Inserts a valid session row for `userId` in the isolated E2E D1 database and returns the
 * `__Host-session` cookie for Playwright. Matches the SHA-256 hashing in `src/worker/crypto.ts`.
 */
export function createSessionCookie(userId: number, baseUrl: string): SessionCookie {
  const token = randomBytes(32).toString('base64url');
  const idHash = createHash('sha256').update(token).digest('hex');
  const now = Math.floor(Date.now() / 1000);

  withDb((db) => {
    db.prepare(
      'INSERT INTO sessions (id_hash, user_id, device_label, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(idHash, userId, 'Playwright Browser', now, now, now + SESSION_TTL_SECONDS);
  });

  // Chromium CDP `Storage.setCookies` requires an `https:` URL for `__Host-` Secure cookies even
  // though Chromium sends Secure cookies to `http://localhost` (a potentially trustworthy origin).
  const cookieUrl = baseUrl.replace(/^http:/, 'https:');
  return {
    name: '__Host-session',
    value: token,
    url: cookieUrl,
    httpOnly: true,
    secure: true,
    sameSite: 'Strict',
  };
}

/**
 * Returns the current byte length of `.wrangler/e2e-state/server.log` so `waitForLoginCode`
 * inspects only email logs produced after a sign-in request begins.
 */
export function getServerLogSize(): number {
  if (!existsSync(E2E_LOG_FILE)) return 0;
  return statSync(E2E_LOG_FILE).size;
}

// Extracts the 6-digit login code from an email message body (plain text or quoted-printable).
function parseCodeFromText(text: string): string | null {
  const match =
    text.match(/Your sign-in code is (\d{6})/i) ??
    text.match(/Your Family Chores code:\s*(\d{6})/i);
  return match?.[1] ?? null;
}

// Inspects new log text for Wrangler's local send_email output (either a `.eml` path or inline text).
function findCodeInLogChunk(chunk: string, email: string): string | null {
  // Wrangler's local send_email logs a path to a temporary `.eml` file containing the raw email.
  const emlPaths = [...chunk.matchAll(/([^\s"'`]+\.eml)\b/g)].map((m) => m[1]).filter(Boolean);
  for (let i = emlPaths.length - 1; i >= 0; i -= 1) {
    const filePath = emlPaths[i];
    if (!filePath || !existsSync(filePath)) continue;
    const raw = readFileSync(filePath, 'utf8');
    if (raw.toLowerCase().includes(email.toLowerCase())) {
      const code = parseCodeFromText(raw);
      if (code) return code;
    }
  }
  return parseCodeFromText(chunk);
}

/**
 * Waits for Wrangler's local `send_email` stub to record the 6-digit login code sent to `email`.
 * Used by `e2e/auth.spec.ts` to test the real email-code sign-in UI end to end.
 */
export async function waitForLoginCode(
  email: string,
  logStartOffset: number,
  timeoutMs = 10_000,
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (existsSync(E2E_LOG_FILE)) {
      const recent = readFileSync(E2E_LOG_FILE).subarray(logStartOffset).toString('utf8');
      const code = findCodeInLogChunk(recent, email);
      if (code) return code;
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for login code email for ${email} in ${E2E_LOG_FILE}`);
}
