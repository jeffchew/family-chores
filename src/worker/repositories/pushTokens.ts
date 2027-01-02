// Repository for the push_tokens table (migrations/0018_push_tokens.sql) and the small lookup
// queries needed to format push notification text (ADR 0028). Permanent.
//
// Why a repository: ADR 0003 requires all SQL to live in src/worker/repositories, so routes and
// notification helpers never touch the database directly. An ESLint rule enforces this.

import { formatChoreTitleWithTier } from '../domain/choreTiers';

// Cap active device tokens per user and per notification fan-out so rotated/spam tokens can never
// hit Cloudflare Workers' 50-subrequest ceiling or D1's 100-parameter bind limit.
const MAX_PUSH_TOKENS_PER_USER = 10;
const MAX_LIVE_PUSH_TOKENS = 40;
const DELETE_CHUNK_SIZE = 50;

/**
 * Registers or refreshes one device's FCM token for the signed-in session.
 *
 * Replaces any older token bound to the same `session_hash` (handling FCM token rotation cleanly),
 * reassigns the token if a different person signed in on the same phone, and bounds total tokens
 * kept per user to the newest `MAX_PUSH_TOKENS_PER_USER`.
 */
export async function upsertPushToken(
  db: D1Database,
  input: { token: string; userId: number; sessionHash: string; now: number },
): Promise<void> {
  await db.batch([
    db
      .prepare('DELETE FROM push_tokens WHERE session_hash = ? AND token != ?')
      .bind(input.sessionHash, input.token),
    db
      .prepare(
        `INSERT INTO push_tokens (token, user_id, session_hash, updated_at)
         VALUES (?, ?, ?, ?)
         ON CONFLICT (token) DO UPDATE SET
           user_id = excluded.user_id,
           session_hash = excluded.session_hash,
           updated_at = excluded.updated_at`,
      )
      .bind(input.token, input.userId, input.sessionHash, input.now),
    db
      .prepare(
        `DELETE FROM push_tokens
         WHERE user_id = ?
           AND token NOT IN (
             SELECT token FROM push_tokens
             WHERE user_id = ?
             ORDER BY updated_at DESC, token DESC
             LIMIT ?
           )`,
      )
      .bind(input.userId, input.userId, MAX_PUSH_TOKENS_PER_USER),
  ]);
}

/**
 * Removes push tokens belonging to the current session. Called when a person signs out or turns
 * off notifications in My settings. Always scoped by `sessionHash` so a caller can never remove
 * another device's token.
 */
export async function deletePushTokensForSession(
  db: D1Database,
  sessionHash: string,
  token?: string,
): Promise<void> {
  if (token !== undefined) {
    await db
      .prepare('DELETE FROM push_tokens WHERE session_hash = ? AND token = ?')
      .bind(sessionHash, token)
      .run();
    return;
  }
  await db.prepare('DELETE FROM push_tokens WHERE session_hash = ?').bind(sessionHash).run();
}

/**
 * Deletes tokens that FCM reported as unregistered or invalid so future sends do not waste work.
 * Chunks deletes so large batches never exceed D1's 100-parameter bind limit.
 */
export async function deletePushTokens(db: D1Database, tokens: string[]): Promise<void> {
  if (tokens.length === 0) return;
  const statements: D1PreparedStatement[] = [];
  for (let i = 0; i < tokens.length; i += DELETE_CHUNK_SIZE) {
    const chunk = tokens.slice(i, i + DELETE_CHUNK_SIZE);
    const placeholders = chunk.map(() => '?').join(', ');
    statements.push(
      db.prepare(`DELETE FROM push_tokens WHERE token IN (${placeholders})`).bind(...chunk),
    );
  }
  await db.batch(statements);
}

/**
 * Lists every live FCM token for one active person. Joins `sessions` and `users` so a revoked
 * device, expired session or deactivated account stops getting pushes immediately.
 */
export async function listLivePushTokensForUser(
  db: D1Database,
  userId: number,
  now: number,
): Promise<string[]> {
  const { results } = await db
    .prepare(
      `SELECT pt.token
       FROM push_tokens pt
       JOIN sessions s ON s.id_hash = pt.session_hash
       JOIN users u ON u.id = pt.user_id
       WHERE pt.user_id = ?
         AND s.revoked_at IS NULL
         AND s.expires_at > ?
         AND u.active = 1
       ORDER BY pt.updated_at DESC
       LIMIT ${MAX_LIVE_PUSH_TOKENS}`,
    )
    .bind(userId, now)
    .all<{ token: string }>();
  return results.map((r) => r.token);
}

// SQL reused by parent-targeted notifications so every query applies the same session/active rule.
const LIVE_PARENT_TOKENS_SQL = `SELECT pt.token
 FROM push_tokens pt
 JOIN sessions s ON s.id_hash = pt.session_hash
 JOIN users u ON u.id = pt.user_id
 WHERE u.role = 'parent'
   AND u.active = 1
   AND s.revoked_at IS NULL
   AND s.expires_at > ?
   AND (? IS NULL OR u.id != ?)
 ORDER BY pt.updated_at DESC
 LIMIT ${MAX_LIVE_PUSH_TOKENS}`;

/**
 * Lists every live FCM token for active parents, optionally skipping one parent (used when a
 * parent acts inside "View as kid" so they do not notify themselves).
 */
export async function listLivePushTokensForParents(
  db: D1Database,
  now: number,
  excludeUserId?: number,
): Promise<string[]> {
  const skip = excludeUserId ?? null;
  const { results } = await db
    .prepare(LIVE_PARENT_TOKENS_SQL)
    .bind(now, skip, skip)
    .all<{ token: string }>();
  return results.map((r) => r.token);
}

// Details needed to build a chore submission notification.
export interface SubmissionPushContext {
  kidId: number;
  kidName: string;
  choreTitle: string;
  valueCents: number;
  centsAwarded: number | null;
  reviewComment: string | null;
}

/**
 * Reads a submission's kid and chore details together with live parent tokens in a single D1
 * batch, keeping "I did it" well within the request query budget (architecture section 6).
 */
export async function loadChoreSubmittedPushData(
  db: D1Database,
  submissionId: number,
  now: number,
  excludeParentId?: number,
): Promise<{ context: SubmissionPushContext | null; tokens: string[] }> {
  const skip = excludeParentId ?? null;
  const [detailRes, tokensRes] = await db.batch([
    db
      .prepare(
        `SELECT cs.kid_id, u.display_name AS kid_name, t.title AS chore_title, cs.tier_label,
                COALESCE(cs.requested_value_cents, a.value_cents, t.value_cents) AS value_cents,
                cs.cents_awarded, cs.review_comment
         FROM chore_submissions cs
         JOIN users u ON u.id = cs.kid_id
         JOIN chore_occurrences o ON o.id = cs.occurrence_id
         JOIN chore_assignments a ON a.id = o.assignment_id
         JOIN chore_templates t ON t.id = a.template_id
         WHERE cs.id = ?`,
      )
      .bind(submissionId),
    db.prepare(LIVE_PARENT_TOKENS_SQL).bind(now, skip, skip),
  ]);
  const row = (detailRes?.results[0] ?? null) as {
    kid_id: number;
    kid_name: string;
    chore_title: string;
    tier_label: string | null;
    value_cents: number;
    cents_awarded: number | null;
    review_comment: string | null;
  } | null;
  const tokens = ((tokensRes?.results ?? []) as { token: string }[]).map((r) => r.token);
  return {
    context: row
      ? {
          kidId: row.kid_id,
          kidName: row.kid_name,
          choreTitle: formatChoreTitleWithTier(row.chore_title, row.tier_label),
          valueCents: row.value_cents,
          centsAwarded: row.cents_awarded,
          reviewComment: row.review_comment,
        }
      : null,
    tokens,
  };
}

/** Reads a submission's kid, chore and review details for a parent approve/reject notification. */
export async function getSubmissionPushContext(
  db: D1Database,
  submissionId: number,
): Promise<SubmissionPushContext | null> {
  const row = await db
    .prepare(
      `SELECT cs.kid_id, u.display_name AS kid_name, t.title AS chore_title, cs.tier_label,
              COALESCE(cs.requested_value_cents, a.value_cents, t.value_cents) AS value_cents,
              cs.cents_awarded, cs.review_comment
       FROM chore_submissions cs
       JOIN users u ON u.id = cs.kid_id
       JOIN chore_occurrences o ON o.id = cs.occurrence_id
       JOIN chore_assignments a ON a.id = o.assignment_id
       JOIN chore_templates t ON t.id = a.template_id
       WHERE cs.id = ?`,
    )
    .bind(submissionId)
    .first<{
      kid_id: number;
      kid_name: string;
      chore_title: string;
      tier_label: string | null;
      value_cents: number;
      cents_awarded: number | null;
      review_comment: string | null;
    }>();
  return row
    ? {
        kidId: row.kid_id,
        kidName: row.kid_name,
        choreTitle: formatChoreTitleWithTier(row.chore_title, row.tier_label),
        valueCents: row.value_cents,
        centsAwarded: row.cents_awarded,
        reviewComment: row.review_comment,
      }
    : null;
}

// Details needed to build a reward request or decision notification.
export interface RedemptionPushContext {
  kidId: number;
  kidName: string;
  rewardTitle: string;
  costCents: number;
  reviewComment: string | null;
}

/**
 * Reads a reward request's details together with live parent tokens in one D1 batch.
 */
export async function loadRewardRequestedPushData(
  db: D1Database,
  redemptionId: number,
  now: number,
  excludeParentId?: number,
): Promise<{ context: RedemptionPushContext | null; tokens: string[] }> {
  const skip = excludeParentId ?? null;
  const [detailRes, tokensRes] = await db.batch([
    db
      .prepare(
        `SELECT rr.kid_id, u.display_name AS kid_name, r.title AS reward_title,
                rr.cost_cents_snapshot AS cost_cents, rr.review_comment
         FROM reward_redemptions rr
         JOIN users u ON u.id = rr.kid_id
         JOIN rewards r ON r.id = rr.reward_id
         WHERE rr.id = ?`,
      )
      .bind(redemptionId),
    db.prepare(LIVE_PARENT_TOKENS_SQL).bind(now, skip, skip),
  ]);
  const row = (detailRes?.results[0] ?? null) as {
    kid_id: number;
    kid_name: string;
    reward_title: string;
    cost_cents: number;
    review_comment: string | null;
  } | null;
  const tokens = ((tokensRes?.results ?? []) as { token: string }[]).map((r) => r.token);
  return {
    context: row
      ? {
          kidId: row.kid_id,
          kidName: row.kid_name,
          rewardTitle: row.reward_title,
          costCents: row.cost_cents,
          reviewComment: row.review_comment,
        }
      : null,
    tokens,
  };
}

/** Reads a reward request's kid, title and review details for a parent approve/reject alert. */
export async function getRedemptionPushContext(
  db: D1Database,
  redemptionId: number,
): Promise<RedemptionPushContext | null> {
  const row = await db
    .prepare(
      `SELECT rr.kid_id, u.display_name AS kid_name, r.title AS reward_title,
              rr.cost_cents_snapshot AS cost_cents, rr.review_comment
       FROM reward_redemptions rr
       JOIN users u ON u.id = rr.kid_id
       JOIN rewards r ON r.id = rr.reward_id
       WHERE rr.id = ?`,
    )
    .bind(redemptionId)
    .first<{
      kid_id: number;
      kid_name: string;
      reward_title: string;
      cost_cents: number;
      review_comment: string | null;
    }>();
  return row
    ? {
        kidId: row.kid_id,
        kidName: row.kid_name,
        rewardTitle: row.reward_title,
        costCents: row.cost_cents,
        reviewComment: row.review_comment,
      }
    : null;
}

// Details needed to build a kid-to-kid transfer notification.
export interface TransferPushContext {
  fromKidId: number;
  toKidId: number;
  fromName: string;
  toName: string;
  amountCents: number;
  comment: string | null;
  reviewComment: string | null;
}

/** Reads a transfer's sender, recipient, amount and notes for transfer notifications. */
export async function getTransferPushContext(
  db: D1Database,
  transferId: number,
): Promise<TransferPushContext | null> {
  const row = await db
    .prepare(
      `SELECT t.from_kid_id, t.to_kid_id, f.display_name AS from_name, r.display_name AS to_name,
              t.amount_cents, t.comment, t.review_comment
       FROM transfers t
       JOIN users f ON f.id = t.from_kid_id
       JOIN users r ON r.id = t.to_kid_id
       WHERE t.id = ?`,
    )
    .bind(transferId)
    .first<{
      from_kid_id: number;
      to_kid_id: number;
      from_name: string;
      to_name: string;
      amount_cents: number;
      comment: string | null;
      review_comment: string | null;
    }>();
  return row
    ? {
        fromKidId: row.from_kid_id,
        toKidId: row.to_kid_id,
        fromName: row.from_name,
        toName: row.to_name,
        amountCents: row.amount_cents,
        comment: row.comment,
        reviewComment: row.review_comment,
      }
    : null;
}

// Details needed to build a bonus request or decision notification.
export interface BonusRequestPushContext {
  kidId: number;
  kidName: string;
  amountCents: number;
  comment: string;
  reviewComment: string | null;
}

/** Reads a bonus request's details together with live parent tokens in one D1 batch. */
export async function loadBonusRequestedPushData(
  db: D1Database,
  bonusRequestId: number,
  now: number,
  excludeParentId?: number,
): Promise<{ context: BonusRequestPushContext | null; tokens: string[] }> {
  const skip = excludeParentId ?? null;
  const [detailRes, tokensRes] = await db.batch([
    db
      .prepare(
        `SELECT b.kid_id, u.display_name AS kid_name, b.amount_cents, b.comment, b.review_comment
         FROM bonus_requests b
         JOIN users u ON u.id = b.kid_id
         WHERE b.id = ?`,
      )
      .bind(bonusRequestId),
    db.prepare(LIVE_PARENT_TOKENS_SQL).bind(now, skip, skip),
  ]);
  const row = (detailRes?.results[0] ?? null) as {
    kid_id: number;
    kid_name: string;
    amount_cents: number;
    comment: string;
    review_comment: string | null;
  } | null;
  const tokens = ((tokensRes?.results ?? []) as { token: string }[]).map((r) => r.token);
  return {
    context: row
      ? {
          kidId: row.kid_id,
          kidName: row.kid_name,
          amountCents: row.amount_cents,
          comment: row.comment,
          reviewComment: row.review_comment,
        }
      : null,
    tokens,
  };
}

/** Reads a bonus request's kid, amount and notes for a parent approve/reject alert. */
export async function getBonusRequestPushContext(
  db: D1Database,
  bonusRequestId: number,
): Promise<BonusRequestPushContext | null> {
  const row = await db
    .prepare(
      `SELECT b.kid_id, u.display_name AS kid_name, b.amount_cents, b.comment, b.review_comment
       FROM bonus_requests b
       JOIN users u ON u.id = b.kid_id
       WHERE b.id = ?`,
    )
    .bind(bonusRequestId)
    .first<{
      kid_id: number;
      kid_name: string;
      amount_cents: number;
      comment: string;
      review_comment: string | null;
    }>();
  return row
    ? {
        kidId: row.kid_id,
        kidName: row.kid_name,
        amountCents: row.amount_cents,
        comment: row.comment,
        reviewComment: row.review_comment,
      }
    : null;
}
