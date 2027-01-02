// Parent-only review routes: /api/admin/submissions (spec 5.5). Permanent.
//
// Why a separate file: reviewing is its own job, apart from building chores. It is mounted at
// /api/admin in src/worker/index.ts, behind requireSession + requireRole('parent'), so a kid or
// an anonymous caller never reaches these handlers. The reviewing parent's id comes from the
// session, never from the request body, so a parent cannot approve "as" someone else.
import { Hono } from 'hono';
import type { AppContext } from '../bindings';
import {
  notifyBatchApproved,
  notifyBonusDecided,
  notifyChoreDecided,
  notifyRewardDecided,
  notifyTransferDecided,
  runPushInBackground,
  type KidBatchApprovalSummary,
} from '../services/notify';
import { silentPushSender, type PushSender } from '../services/push';
import {
  approveBonusRequest,
  listPendingBonusRequests,
  rejectBonusRequest,
} from '../repositories/bonusRequests';
import {
  approveSubmission,
  listPendingSubmissions,
  rejectSubmission,
} from '../repositories/choreSubmissions';
import { getInvestingTotalsByKid } from '../repositories/investments';
import {
  approveRedemption,
  listPendingRedemptions,
  rejectRedemption,
} from '../repositories/redemptions';
import { approveTransfer, listPendingTransfers, rejectTransfer } from '../repositories/transfers';
import { listKidBalances } from '../repositories/users';
import { asObject, isIntBetween, MAX_VALUE_CENTS, parseId } from './adminChores';

// The longest note a parent can leave. Same limit as a kid's comment.
const MAX_REVIEW_COMMENT = 500;
// Cap items per batch-approve call so one request stays well inside Worker D1/CPU budgets.
const MAX_BATCH_APPROVE_ITEMS = 50;

type BatchReviewKind = 'chore' | 'reward' | 'transfer' | 'bonus';

interface BatchApproveItem {
  kind: BatchReviewKind;
  id: number;
}

/**
 * Reads the optional { comment, amountCents? } from an approve body (#27).
 *
 * @param minCents Minimum allowed adjusted amount (0 for chores, 1 for bonus requests).
 */
function parseApproveBody(
  raw: unknown,
  minCents: number,
): { comment: string | null; amountCents?: number } | null {
  if (raw === null || raw === undefined) return { comment: null };
  const body = asObject(raw);
  if (!body) return null;
  const { comment, amountCents } = body;
  let cleanComment: string | null = null;
  if (comment !== undefined && comment !== null) {
    if (typeof comment !== 'string') return null;
    const trimmed = comment.trim();
    if (trimmed.length > MAX_REVIEW_COMMENT) return null;
    cleanComment = trimmed === '' ? null : trimmed;
  }
  if (amountCents === undefined || amountCents === null) {
    return { comment: cleanComment };
  }
  if (!isIntBetween(amountCents, minCents, MAX_VALUE_CENTS)) return null;
  return { comment: cleanComment, amountCents };
}

/** Validates POST /api/admin/review/batch-approve `{ items: [{ kind, id }, ...] }`. */
function parseBatchApproveBody(raw: unknown): BatchApproveItem[] | null {
  const body = asObject(raw);
  if (!body || !Array.isArray(body.items)) return null;
  if (body.items.length < 1 || body.items.length > MAX_BATCH_APPROVE_ITEMS) return null;
  const seen = new Set<string>();
  const out: BatchApproveItem[] = [];
  for (const entry of body.items) {
    const obj = asObject(entry);
    if (!obj) return null;
    const kind = obj.kind;
    const id = obj.id;
    if (kind !== 'chore' && kind !== 'reward' && kind !== 'transfer' && kind !== 'bonus') {
      return null;
    }
    if (typeof id !== 'number' || !Number.isInteger(id) || id <= 0) return null;
    const key = `${kind}:${id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ kind, id });
  }
  return out.length > 0 ? out : null;
}

/**
 * Reads the optional { comment } from a review body. A missing body is fine (the buttons can
 * send nothing), but a body that is not an object, or a comment that is not a short string, is
 * invalid.
 *
 * @returns The trimmed comment (null for none), or undefined if the body is invalid.
 */
function parseComment(raw: unknown): string | null | undefined {
  // A missing or empty body means "no comment".
  if (raw === null || raw === undefined) return null;
  const body = asObject(raw);
  if (!body) return undefined;
  const { comment } = body;
  if (comment === undefined || comment === null) return null;
  if (typeof comment !== 'string') return undefined;
  const clean = comment.trim();
  if (clean.length > MAX_REVIEW_COMMENT) return undefined;
  return clean === '' ? null : clean;
}

export function createAdminReviewRoutes(push: PushSender = silentPushSender): Hono<AppContext> {
  const review = new Hono<AppContext>();

  // The parent's Home (ADR 0016, 0019, 0021): each active kid with their money, the chores of
  // theirs that are waiting for approval, the reward requests waiting for approval, the transfers
  // they asked to send (listed under the sender) and the ad-hoc bonus requests waiting for
  // approval. Read-only; deciding stays on the routes below. A kid with nothing waiting still
  // appears, with empty lists.
  review.get('/home', async (c) => {
    const [kids, investingByKid, pending, requests, transfers, bonusRequests] = await Promise.all([
      listKidBalances(c.env.DB),
      getInvestingTotalsByKid(c.env.DB),
      listPendingSubmissions(c.env.DB),
      listPendingRedemptions(c.env.DB),
      listPendingTransfers(c.env.DB),
      listPendingBonusRequests(c.env.DB),
    ]);
    return c.json({
      kids: kids.map((kid) => ({
        ...kid,
        investingCents: investingByKid.get(kid.id) ?? 0,
        pending: pending.filter((p) => p.kidId === kid.id),
        pendingRedemptions: requests.filter((r) => r.kidId === kid.id),
        pendingTransfers: transfers.filter((t) => t.kidId === kid.id),
        pendingBonusRequests: bonusRequests.filter((b) => b.kidId === kid.id),
      })),
    });
  });

  // The queue: every pending submission, oldest first.
  review.get('/submissions', async (c) =>
    c.json({ submissions: await listPendingSubmissions(c.env.DB) }),
  );

  // Approve one submission and pay the kid, in one atomic step. Supports optional parent-adjusted
  // payout (`amountCents`, #27) and triggers the kid's Auto-Save rule atomically (#28).
  review.post('/submissions/:id/approve', async (c) => {
    const id = parseId(c.req.param('id'));
    const body = parseApproveBody(await c.req.json().catch(() => null), 0);
    if (id === null || !body) return c.json({ error: 'invalid_input' }, 400);
    const result = await approveSubmission(c.env.DB, {
      submissionId: id,
      reviewerId: c.get('actor').id,
      comment: body.comment,
      adjustedCents: body.amountCents,
      now: new Date(),
    });
    if (result.ok) {
      runPushInBackground(
        c,
        notifyChoreDecided(c.env.DB, push, {
          submissionId: id,
          approved: true,
          autoSavedCents: result.autoSavedCents,
        }),
      );
      return c.json({
        ok: true,
        centsAwarded: result.centsAwarded,
        autoSavedCents: result.autoSavedCents,
      });
    }
    return result.reason === 'not_found'
      ? c.json({ error: 'not_found' }, 404)
      : c.json({ error: 'not_pending' }, 409);
  });

  // Refuse one submission, with an optional note for the kid. Nothing is paid and the kid may
  // try again if the cap allows.
  review.post('/submissions/:id/reject', async (c) => {
    const id = parseId(c.req.param('id'));
    const comment = parseComment(await c.req.json().catch(() => null));
    if (id === null || comment === undefined) return c.json({ error: 'invalid_input' }, 400);
    const result = await rejectSubmission(c.env.DB, {
      submissionId: id,
      reviewerId: c.get('actor').id,
      comment,
      now: new Date(),
    });
    if (result.ok) {
      runPushInBackground(
        c,
        notifyChoreDecided(c.env.DB, push, { submissionId: id, approved: false }),
      );
      return c.json({ ok: true });
    }
    return result.reason === 'not_found'
      ? c.json({ error: 'not_found' }, 404)
      : c.json({ error: 'not_pending' }, 409);
  });

  // Approve one reward request: the reserved price becomes a real debit, in one atomic step
  // (ADR 0019). A request that was already decided answers 409 not_pending, so a double tap or a
  // second parent never charges twice. If the kid's money is gone since the request, the answer
  // is 409 insufficient and the request stays pending, so the parent can still refuse it.
  review.post('/redemptions/:id/approve', async (c) => {
    const id = parseId(c.req.param('id'));
    const comment = parseComment(await c.req.json().catch(() => null));
    if (id === null || comment === undefined) return c.json({ error: 'invalid_input' }, 400);
    const result = await approveRedemption(c.env.DB, {
      redemptionId: id,
      reviewerId: c.get('actor').id,
      comment,
      now: new Date(),
    });
    if (result.ok) {
      runPushInBackground(
        c,
        notifyRewardDecided(c.env.DB, push, { redemptionId: id, approved: true }),
      );
      return c.json({ ok: true, costCents: result.costCents });
    }
    return result.reason === 'not_found'
      ? c.json({ error: 'not_found' }, 404)
      : c.json({ error: result.reason }, 409);
  });

  // Refuse one reward request, with an optional note for the kid. Nothing is charged and the
  // reserved money is free again.
  review.post('/redemptions/:id/reject', async (c) => {
    const id = parseId(c.req.param('id'));
    const comment = parseComment(await c.req.json().catch(() => null));
    if (id === null || comment === undefined) return c.json({ error: 'invalid_input' }, 400);
    const result = await rejectRedemption(c.env.DB, {
      redemptionId: id,
      reviewerId: c.get('actor').id,
      comment,
      now: new Date(),
    });
    if (result.ok) {
      runPushInBackground(
        c,
        notifyRewardDecided(c.env.DB, push, { redemptionId: id, approved: false }),
      );
      return c.json({ ok: true });
    }
    return result.reason === 'not_found'
      ? c.json({ error: 'not_found' }, 404)
      : c.json({ error: result.reason }, 409);
  });

  // Approve one transfer: the reserved amount leaves the sender and arrives with the recipient,
  // two ledger rows in one atomic step (ADR 0021). A transfer that was already decided answers
  // 409 not_pending, so a double tap or a second parent never pays twice. If the sender's money is
  // gone, or the recipient is no longer an active kid, the answer is 409 (insufficient or
  // recipient_unavailable) and the transfer stays pending, so the parent can still refuse it.
  review.post('/transfers/:id/approve', async (c) => {
    const id = parseId(c.req.param('id'));
    const comment = parseComment(await c.req.json().catch(() => null));
    if (id === null || comment === undefined) return c.json({ error: 'invalid_input' }, 400);
    const result = await approveTransfer(c.env.DB, {
      transferId: id,
      reviewerId: c.get('actor').id,
      comment,
      now: new Date(),
    });
    if (result.ok) {
      runPushInBackground(
        c,
        notifyTransferDecided(c.env.DB, push, { transferId: id, approved: true }),
      );
      return c.json({ ok: true, amountCents: result.amountCents });
    }
    return result.reason === 'not_found'
      ? c.json({ error: 'not_found' }, 404)
      : c.json({ error: result.reason }, 409);
  });

  // Refuse one transfer, with an optional note for the sender. Nothing moves and the reserved
  // money is free again.
  review.post('/transfers/:id/reject', async (c) => {
    const id = parseId(c.req.param('id'));
    const comment = parseComment(await c.req.json().catch(() => null));
    if (id === null || comment === undefined) return c.json({ error: 'invalid_input' }, 400);
    const result = await rejectTransfer(c.env.DB, {
      transferId: id,
      reviewerId: c.get('actor').id,
      comment,
      now: new Date(),
    });
    if (result.ok) {
      runPushInBackground(
        c,
        notifyTransferDecided(c.env.DB, push, { transferId: id, approved: false }),
      );
      return c.json({ ok: true });
    }
    return result.reason === 'not_found'
      ? c.json({ error: 'not_found' }, 404)
      : c.json({ error: result.reason }, 409);
  });

  // Approve one bonus request and credit the kid, in one atomic step. Supports optional
  // parent-adjusted payout (`amountCents`, #27) and triggers Auto-Save atomically (#28).
  review.post('/bonus-requests/:id/approve', async (c) => {
    const id = parseId(c.req.param('id'));
    const body = parseApproveBody(await c.req.json().catch(() => null), 1);
    if (id === null || !body) return c.json({ error: 'invalid_input' }, 400);
    const result = await approveBonusRequest(c.env.DB, {
      bonusRequestId: id,
      reviewerId: c.get('actor').id,
      comment: body.comment,
      adjustedCents: body.amountCents,
      now: new Date(),
    });
    if (result.ok) {
      runPushInBackground(
        c,
        notifyBonusDecided(c.env.DB, push, {
          bonusRequestId: id,
          approved: true,
          autoSavedCents: result.autoSavedCents,
        }),
      );
      return c.json({
        ok: true,
        amountCents: result.amountCents,
        autoSavedCents: result.autoSavedCents,
      });
    }
    return result.reason === 'not_found'
      ? c.json({ error: 'not_found' }, 404)
      : c.json({ error: result.reason }, 409);
  });

  // Batch-approve up to 50 pending items in one request (#27). Processes credits (chores and bonus
  // requests) before debits (rewards and transfers), uses the same atomic per-item ledger guards
  // (ADR 0005), triggers each kid's Auto-Save rule (#28), and sends one consolidated push per kid.
  review.post('/review/batch-approve', async (c) => {
    const items = parseBatchApproveBody(await c.req.json().catch(() => null));
    if (!items) return c.json({ error: 'invalid_input' }, 400);

    const reviewerId = c.get('actor').id;
    const now = new Date();
    const orderRank: Record<BatchReviewKind, number> = {
      chore: 0,
      bonus: 1,
      reward: 2,
      transfer: 3,
    };
    const ordered = [...items].sort((a, b) => orderRank[a.kind] - orderRank[b.kind]);

    const perKid = new Map<number, KidBatchApprovalSummary>();
    const bumpKid = (
      kidId: number,
      delta: { earnedCents?: number; spentCents?: number; autoSavedCents?: number },
    ) => {
      if (kidId <= 0) return;
      const cur = perKid.get(kidId) ?? {
        kidId,
        count: 0,
        earnedCents: 0,
        spentCents: 0,
        autoSavedCents: 0,
      };
      cur.count += 1;
      cur.earnedCents += delta.earnedCents ?? 0;
      cur.spentCents += delta.spentCents ?? 0;
      cur.autoSavedCents += delta.autoSavedCents ?? 0;
      perKid.set(kidId, cur);
    };

    const results: {
      kind: BatchReviewKind;
      id: number;
      ok: boolean;
      reason?: string;
      amountCents?: number;
      autoSavedCents?: number;
    }[] = [];
    let approvedCount = 0;
    let skippedCount = 0;
    let earnedCents = 0;
    let spentCents = 0;
    let autoSavedCents = 0;

    for (const item of ordered) {
      if (item.kind === 'chore') {
        const res = await approveSubmission(c.env.DB, {
          submissionId: item.id,
          reviewerId,
          comment: null,
          now,
        });
        if (res.ok) {
          approvedCount += 1;
          earnedCents += res.centsAwarded;
          autoSavedCents += res.autoSavedCents;
          bumpKid(res.kidId, {
            earnedCents: res.centsAwarded,
            autoSavedCents: res.autoSavedCents,
          });
          results.push({
            kind: 'chore',
            id: item.id,
            ok: true,
            amountCents: res.centsAwarded,
            autoSavedCents: res.autoSavedCents,
          });
        } else {
          skippedCount += 1;
          results.push({ kind: 'chore', id: item.id, ok: false, reason: res.reason });
        }
      } else if (item.kind === 'bonus') {
        const res = await approveBonusRequest(c.env.DB, {
          bonusRequestId: item.id,
          reviewerId,
          comment: null,
          now,
        });
        if (res.ok) {
          approvedCount += 1;
          earnedCents += res.amountCents;
          autoSavedCents += res.autoSavedCents;
          bumpKid(res.kidId, {
            earnedCents: res.amountCents,
            autoSavedCents: res.autoSavedCents,
          });
          results.push({
            kind: 'bonus',
            id: item.id,
            ok: true,
            amountCents: res.amountCents,
            autoSavedCents: res.autoSavedCents,
          });
        } else {
          skippedCount += 1;
          results.push({ kind: 'bonus', id: item.id, ok: false, reason: res.reason });
        }
      } else if (item.kind === 'reward') {
        const res = await approveRedemption(c.env.DB, {
          redemptionId: item.id,
          reviewerId,
          comment: null,
          now,
        });
        if (res.ok) {
          approvedCount += 1;
          spentCents += res.costCents;
          bumpKid(res.kidId, { spentCents: res.costCents });
          results.push({ kind: 'reward', id: item.id, ok: true, amountCents: res.costCents });
        } else {
          skippedCount += 1;
          results.push({ kind: 'reward', id: item.id, ok: false, reason: res.reason });
        }
      } else {
        const res = await approveTransfer(c.env.DB, {
          transferId: item.id,
          reviewerId,
          comment: null,
          now,
        });
        if (res.ok) {
          approvedCount += 1;
          bumpKid(res.fromKidId, { spentCents: res.amountCents });
          bumpKid(res.toKidId, { earnedCents: res.amountCents });
          results.push({ kind: 'transfer', id: item.id, ok: true, amountCents: res.amountCents });
        } else {
          skippedCount += 1;
          results.push({ kind: 'transfer', id: item.id, ok: false, reason: res.reason });
        }
      }
    }

    if (perKid.size > 0) {
      runPushInBackground(c, notifyBatchApproved(c.env.DB, push, [...perKid.values()]));
    }

    return c.json({
      ok: true,
      approvedCount,
      skippedCount,
      earnedCents,
      spentCents,
      autoSavedCents,
      results,
    });
  });

  // Refuse one bonus request, with an optional note for the kid. Nothing is paid.
  review.post('/bonus-requests/:id/reject', async (c) => {
    const id = parseId(c.req.param('id'));
    const comment = parseComment(await c.req.json().catch(() => null));
    if (id === null || comment === undefined) return c.json({ error: 'invalid_input' }, 400);
    const result = await rejectBonusRequest(c.env.DB, {
      bonusRequestId: id,
      reviewerId: c.get('actor').id,
      comment,
      now: new Date(),
    });
    if (result.ok) {
      runPushInBackground(
        c,
        notifyBonusDecided(c.env.DB, push, { bonusRequestId: id, approved: false }),
      );
      return c.json({ ok: true });
    }
    return result.reason === 'not_found'
      ? c.json({ error: 'not_found' }, 404)
      : c.json({ error: result.reason }, 409);
  });

  return review;
}
