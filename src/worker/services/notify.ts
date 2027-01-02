// Household push notification wording and best-effort dispatch (ADR 0028). Permanent.
//
// Why a separate file: routes stay focused on HTTP validation and responses, while every event's
// recipient rule, message copy and dead-token cleanup live together in one place. All sends run
// inside executionCtx.waitUntil(...) so a push error never delays or breaks a user's action.
import type { Context } from 'hono';
import type { AppContext } from '../bindings';
import { nowSeconds } from '../domain/clock';
import type { PushMessage, PushSender } from './push';
import {
  deletePushTokens,
  getBonusRequestPushContext,
  getRedemptionPushContext,
  getSubmissionPushContext,
  getTransferPushContext,
  listLivePushTokensForParents,
  listLivePushTokensForUser,
  loadBonusRequestedPushData,
  loadChoreSubmittedPushData,
  loadRewardRequestedPushData,
} from '../repositories/pushTokens';

// Cap free-text notes in notification previews so messages stay concise and well within FCM's
// payload limit.
const MAX_NOTE_PREVIEW = 100;

/** Formats whole cents as USD (for example 250 -> "$2.50"). */
function formatDollars(cents: number): string {
  const abs = Math.abs(cents);
  const formatted = `$${(abs / 100).toFixed(2)}`;
  return cents < 0 ? `-${formatted}` : formatted;
}

/** Shortens an optional note onto a single line for notification previews. */
function clipNote(note: string | null | undefined): string | null {
  if (!note) return null;
  const singleLine = note.replace(/\s+/g, ' ').trim();
  if (!singleLine) return null;
  return singleLine.length > MAX_NOTE_PREVIEW
    ? `${singleLine.slice(0, MAX_NOTE_PREVIEW - 1)}…`
    : singleLine;
}

/** Joins non-empty segments with a middle dot for clean one-line notification bodies. */
function joinParts(parts: Array<string | null | undefined>): string {
  return parts.filter((p): p is string => Boolean(p && p.length > 0)).join(' · ');
}

/**
 * Schedules a push task in the Worker's background execution context, catching any unexpected
 * failure so a push error can never surface as an unhandled rejection or fail the HTTP response.
 */
export function runPushInBackground(c: Context<AppContext>, task: Promise<void>): void {
  const safe = task.catch((err: unknown) => {
    console.error('push dispatch failed', err);
  });
  try {
    c.executionCtx.waitUntil(safe);
  } catch {
    // Some unit tests call app.request() without a Worker ExecutionContext.
    void safe;
  }
}

/** Sends one message to every live token in `tokens`, deleting any FCM reports as unregistered. */
async function deliver(
  db: D1Database,
  sender: PushSender,
  tokens: string[],
  message: PushMessage,
): Promise<void> {
  if (tokens.length === 0) return;
  const outcomes = await Promise.all(
    tokens.map(async (token) => ({ token, outcome: await sender.send(token, message) })),
  );
  const dead = outcomes.filter((o) => o.outcome === 'unregistered').map((o) => o.token);
  if (dead.length > 0) {
    await deletePushTokens(db, dead);
  }
}

/** Notifies active parents that a kid finished a chore and it is waiting for approval. */
export async function notifyChoreSubmitted(
  db: D1Database,
  sender: PushSender,
  input: { submissionId: number; excludeParentId?: number },
): Promise<void> {
  const { context, tokens } = await loadChoreSubmittedPushData(
    db,
    input.submissionId,
    nowSeconds(),
    input.excludeParentId,
  );
  if (!context || tokens.length === 0) return;
  const amount = context.valueCents > 0 ? formatDollars(context.valueCents) : null;
  await deliver(db, sender, tokens, {
    title: `${context.kidName} finished a chore`,
    body: joinParts([context.choreTitle, amount]),
    data: { type: 'chore_submitted', target: 'home' },
  });
}

/** Notifies the kid when a parent approves or refuses their chore submission. */
export async function notifyChoreDecided(
  db: D1Database,
  sender: PushSender,
  input: { submissionId: number; approved: boolean; autoSavedCents?: number },
): Promise<void> {
  const context = await getSubmissionPushContext(db, input.submissionId);
  if (!context) return;
  const tokens = await listLivePushTokensForUser(db, context.kidId, nowSeconds());
  if (tokens.length === 0) return;
  const note = clipNote(context.reviewComment);
  if (input.approved) {
    const paid =
      context.centsAwarded && context.centsAwarded > 0
        ? `+${formatDollars(context.centsAwarded)}`
        : null;
    const saved =
      input.autoSavedCents && input.autoSavedCents > 0
        ? `${formatDollars(input.autoSavedCents)} auto-saved`
        : null;
    await deliver(db, sender, tokens, {
      title: 'Chore approved',
      body: joinParts([context.choreTitle, paid, saved, note]),
      data: { type: 'chore_approved', target: 'home' },
    });
    return;
  }
  await deliver(db, sender, tokens, {
    title: 'Chore not approved',
    body: joinParts([context.choreTitle, note]),
    data: { type: 'chore_rejected', target: 'home' },
  });
}

/** Notifies active parents that a kid requested a reward from the shop. */
export async function notifyRewardRequested(
  db: D1Database,
  sender: PushSender,
  input: { redemptionId: number; excludeParentId?: number },
): Promise<void> {
  const { context, tokens } = await loadRewardRequestedPushData(
    db,
    input.redemptionId,
    nowSeconds(),
    input.excludeParentId,
  );
  if (!context || tokens.length === 0) return;
  await deliver(db, sender, tokens, {
    title: `${context.kidName} wants a reward`,
    body: joinParts([context.rewardTitle, formatDollars(context.costCents)]),
    data: { type: 'reward_requested', target: 'home' },
  });
}

/** Notifies the kid when a parent approves or refuses their reward request. */
export async function notifyRewardDecided(
  db: D1Database,
  sender: PushSender,
  input: { redemptionId: number; approved: boolean },
): Promise<void> {
  const context = await getRedemptionPushContext(db, input.redemptionId);
  if (!context) return;
  const tokens = await listLivePushTokensForUser(db, context.kidId, nowSeconds());
  if (tokens.length === 0) return;
  const note = clipNote(context.reviewComment);
  if (input.approved) {
    await deliver(db, sender, tokens, {
      title: 'Reward approved',
      body: joinParts([context.rewardTitle, formatDollars(context.costCents), note]),
      data: { type: 'reward_approved', target: 'home' },
    });
    return;
  }
  await deliver(db, sender, tokens, {
    title: 'Reward refused',
    body: joinParts([context.rewardTitle, note]),
    data: { type: 'reward_rejected', target: 'home' },
  });
}

/**
 * Notifies after a kid submits a transfer.
 * - When pending approval: notifies active parents (excluding acting parent if from View as kid).
 * - When auto-approved ("Send money without approval"): notifies both the recipient kid and active
 *   parents (excluding acting parent).
 */
export async function notifyTransferRequested(
  db: D1Database,
  sender: PushSender,
  input: { transferId: number; autoApproved: boolean; excludeParentId?: number },
): Promise<void> {
  const context = await getTransferPushContext(db, input.transferId);
  if (!context) return;
  const now = nowSeconds();
  const amount = formatDollars(context.amountCents);
  const note = clipNote(context.comment);

  if (input.autoApproved) {
    const [recipientTokens, parentTokens] = await Promise.all([
      listLivePushTokensForUser(db, context.toKidId, now),
      listLivePushTokensForParents(db, now, input.excludeParentId),
    ]);
    await Promise.all([
      deliver(db, sender, recipientTokens, {
        title: `${context.fromName} sent you ${amount}`,
        body: note ?? 'Money added to your balance',
        data: { type: 'transfer_received', target: 'home' },
      }),
      deliver(db, sender, parentTokens, {
        title: `${context.fromName} sent ${amount} to ${context.toName}`,
        body: note ?? 'Sent automatically without approval',
        data: { type: 'transfer_auto_approved', target: 'home' },
      }),
    ]);
    return;
  }

  const parentTokens = await listLivePushTokensForParents(db, now, input.excludeParentId);
  await deliver(db, sender, parentTokens, {
    title: `${context.fromName} wants to send ${amount}`,
    body: joinParts([`To ${context.toName}`, note]),
    data: { type: 'transfer_requested', target: 'home' },
  });
}

/**
 * Notifies after a parent approves or refuses a pending transfer.
 * - Approved: notifies both the sender and the recipient.
 * - Refused: notifies the sender only, preserving sibling privacy (spec 5.9).
 */
export async function notifyTransferDecided(
  db: D1Database,
  sender: PushSender,
  input: { transferId: number; approved: boolean },
): Promise<void> {
  const context = await getTransferPushContext(db, input.transferId);
  if (!context) return;
  const now = nowSeconds();
  const amount = formatDollars(context.amountCents);
  const reviewNote = clipNote(context.reviewComment);

  if (input.approved) {
    const [senderTokens, recipientTokens] = await Promise.all([
      listLivePushTokensForUser(db, context.fromKidId, now),
      listLivePushTokensForUser(db, context.toKidId, now),
    ]);
    const kidNote = clipNote(context.comment);
    await Promise.all([
      deliver(db, sender, senderTokens, {
        title: 'Transfer approved',
        body: joinParts([`You sent ${amount} to ${context.toName}`, reviewNote]),
        data: { type: 'transfer_approved', target: 'home' },
      }),
      deliver(db, sender, recipientTokens, {
        title: `${context.fromName} sent you ${amount}`,
        body: kidNote ?? 'Money added to your balance',
        data: { type: 'transfer_received', target: 'home' },
      }),
    ]);
    return;
  }

  const senderTokens = await listLivePushTokensForUser(db, context.fromKidId, now);
  await deliver(db, sender, senderTokens, {
    title: 'Transfer refused',
    body: joinParts([`${amount} to ${context.toName}`, reviewNote]),
    data: { type: 'transfer_rejected', target: 'home' },
  });
}

/** Notifies active parents that a kid requested an ad-hoc bonus. */
export async function notifyBonusRequested(
  db: D1Database,
  sender: PushSender,
  input: { bonusRequestId: number; excludeParentId?: number },
): Promise<void> {
  const { context, tokens } = await loadBonusRequestedPushData(
    db,
    input.bonusRequestId,
    nowSeconds(),
    input.excludeParentId,
  );
  if (!context || tokens.length === 0) return;
  await deliver(db, sender, tokens, {
    title: `${context.kidName} requested a bonus`,
    body: joinParts([formatDollars(context.amountCents), clipNote(context.comment)]),
    data: { type: 'bonus_requested', target: 'home' },
  });
}

/** Notifies the kid when a parent approves or refuses their bonus request. */
export async function notifyBonusDecided(
  db: D1Database,
  sender: PushSender,
  input: { bonusRequestId: number; approved: boolean; autoSavedCents?: number },
): Promise<void> {
  const context = await getBonusRequestPushContext(db, input.bonusRequestId);
  if (!context) return;
  const tokens = await listLivePushTokensForUser(db, context.kidId, nowSeconds());
  if (tokens.length === 0) return;
  const reviewNote = clipNote(context.reviewComment);
  if (input.approved) {
    const saved =
      input.autoSavedCents && input.autoSavedCents > 0
        ? `${formatDollars(input.autoSavedCents)} auto-saved`
        : null;
    await deliver(db, sender, tokens, {
      title: 'Bonus approved',
      body: joinParts([
        `+${formatDollars(context.amountCents)}`,
        saved,
        clipNote(context.comment),
        reviewNote,
      ]),
      data: { type: 'bonus_approved', target: 'home' },
    });
    return;
  }
  await deliver(db, sender, tokens, {
    title: 'Bonus not approved',
    body: joinParts([formatDollars(context.amountCents), reviewNote]),
    data: { type: 'bonus_rejected', target: 'home' },
  });
}

export interface KidBatchApprovalSummary {
  kidId: number;
  count: number;
  earnedCents: number;
  spentCents: number;
  autoSavedCents: number;
}

/**
 * Sends one consolidated summary push notification per kid after a parent batch-approves multiple
 * items (#27), avoiding a flood of individual notifications and staying well within Worker limits.
 */
export async function notifyBatchApproved(
  db: D1Database,
  sender: PushSender,
  summaries: KidBatchApprovalSummary[],
): Promise<void> {
  const now = nowSeconds();
  await Promise.all(
    summaries.map(async (s) => {
      if (s.count <= 0) return;
      const tokens = await listLivePushTokensForUser(db, s.kidId, now);
      if (tokens.length === 0) return;
      const title = s.count === 1 ? '1 item approved' : `${s.count} items approved`;
      const earned = s.earnedCents > 0 ? `+${formatDollars(s.earnedCents)} earned` : null;
      const spent = s.spentCents > 0 ? `-${formatDollars(s.spentCents)} spent` : null;
      const saved = s.autoSavedCents > 0 ? `${formatDollars(s.autoSavedCents)} auto-saved` : null;
      await deliver(db, sender, tokens, {
        title,
        body: joinParts([earned, spent, saved]) || 'Your balance is updated',
        data: { type: 'batch_approved', target: 'home' },
      });
    }),
  );
}

/** Notifies the kid when a parent adds or deducts money via an ad-hoc adjustment. */
export async function notifyMoneyAdjusted(
  db: D1Database,
  sender: PushSender,
  input: { kidId: number; deltaCents: number; reason: string; note: string | null },
): Promise<void> {
  const tokens = await listLivePushTokensForUser(db, input.kidId, nowSeconds());
  if (tokens.length === 0) return;
  const added = input.deltaCents > 0;
  const signedAmount = added
    ? `+${formatDollars(input.deltaCents)}`
    : formatDollars(input.deltaCents);
  await deliver(db, sender, tokens, {
    title: added ? 'Money added' : 'Money deducted',
    body: joinParts([signedAmount, input.reason, clipNote(input.note)]),
    data: { type: 'money_adjusted', target: 'home' },
  });
}

/** Notifies the kid when a parent gifts them a Time Vault (ADR 0045). */
export async function notifyTimeVaultGifted(
  db: D1Database,
  sender: PushSender,
  input: {
    kidId: number;
    principalCents: number;
    durationDays: number;
    maturityCents: number;
    giftNote: string | null;
  },
): Promise<void> {
  const tokens = await listLivePushTokensForUser(db, input.kidId, nowSeconds());
  if (tokens.length === 0) return;
  await deliver(db, sender, tokens, {
    title: 'You got a Time Vault!',
    body: joinParts([
      `${formatDollars(input.principalCents)} gift`,
      `${input.durationDays}-day Time Vault`,
      `Grows to ${formatDollars(input.maturityCents)}`,
      clipNote(input.giftNote),
    ]),
    data: { type: 'time_vault_gifted', target: 'home' },
  });
}
