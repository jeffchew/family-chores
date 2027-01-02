// What waits for a parent on Home (ADR 0017, 0019, 0021): the "waiting" item each kid request
// becomes, the counts and summaries the parent's screen shows, and the message for a refused
// decision. Why it exists: ParentHome.tsx only has to lay out the screen; turning a pending chore,
// reward, transfer or bonus request into card data is plain data work with no React in it.
// Run by: ParentHome.tsx and ParentHomeModals.tsx.

import {
  ApiError,
  type HomeKid,
  type PendingBonusRequest,
  type PendingRedemption,
  type PendingSubmission,
  type PendingTransfer,
} from '../../api';
import { bonusCategoryMeta } from '../../lib/categories';
import type { DuplicateFlag } from '../../lib/duplicateChores';
import { formatDateTime, formatDollars, formatPendingChoreDescription } from '../../lib/format';
import type { HomeCardData } from '../../components/homeCards';

// One thing waiting for a decision (chore, reward, transfer or bonus request), with what the
// buttons and the dialog need. The key says which table the id is from, because ids overlap.
export interface Waiting {
  key: string;
  kind: 'chore' | 'reward' | 'transfer' | 'bonus';
  id: number;
  kidName: string;
  title: string;
  // Positive amount in cents for chores, bonuses, rewards, and transfers.
  amountCents: number;
  // Oldest first, so nothing sits at the bottom. UTC epoch seconds.
  at: number;
  // True when this item is flagged as a duplicate or repeat for the same day/period.
  flagged: boolean;
  card: HomeCardData;
}

// The most a parent can set when approving a chore or bonus with an adjusted amount, in cents.
export const MAX_ADJUST_APPROVE_CENTS = 100_000;
// The switcher value for the "All" tab, which is never a real kid id.
export const ALL_KIDS_SELECTION = -1;

// What to say when a decision is refused. not_pending means somebody already decided it.
// insufficient means the kid no longer has the money for a purchase (ADR 0019).
export function decisionErrorMessage(e: unknown): string {
  if (e instanceof ApiError && e.code === 'insufficient') {
    return 'The balance no longer covers that. You can still reject the request.';
  }
  if (e instanceof ApiError && (e.code === 'not_pending' || e.code === 'not_found')) {
    return 'That one was already decided. The list is up to date now.';
  }
  return 'Could not save that. Try again.';
}

// A chore a kid sent, as a waiting item.
export function waitingChore(
  p: PendingSubmission,
  duplicateFlag?: DuplicateFlag,
  showKidBadge = false,
): Waiting {
  return {
    key: `chore-${p.id}`,
    kind: 'chore',
    id: p.id,
    kidName: p.kidName,
    title: p.tierLabel ? `${p.choreTitle} (${p.tierLabel})` : p.choreTitle,
    amountCents: p.valueCents,
    at: p.submittedAt,
    flagged: duplicateFlag !== undefined,
    card: {
      kind: 'chore',
      title: p.choreTitle,
      amountCents: p.valueCents,
      tierLabel: p.tierLabel,
      icon: p.icon,
      description: formatPendingChoreDescription(p.periodKey, p.dueOn, p.submittedAt),
      status: 'pending',
      kidComment: p.kidComment,
      kidName: p.kidName,
      duplicateFlag,
      kidBadgeName: showKidBadge ? p.kidName : undefined,
    },
  };
}

// A reward a kid asked for (or a parent bought for them), as a waiting item.
export function waitingReward(r: PendingRedemption, showKidBadge = false): Waiting {
  return {
    key: `reward-${r.id}`,
    kind: 'reward',
    id: r.id,
    kidName: r.kidName,
    title: r.rewardTitle,
    amountCents: r.costCents,
    at: r.requestedAt,
    flagged: false,
    card: {
      kind: 'reward',
      title: r.rewardTitle,
      amountCents: r.costCents,
      icon: r.icon,
      rewardId: r.rewardId,
      imageVersion: r.imageVersion,
      description: formatDateTime(r.requestedAt),
      status: 'pending',
      kidComment: r.kidComment,
      kidName: r.kidName,
      kidBadgeName: showKidBadge ? r.kidName : undefined,
    },
  };
}

// A transfer a kid sent to the other kid, as a waiting item under the sender.
export function waitingTransfer(t: PendingTransfer, showKidBadge = false): Waiting {
  return {
    key: `transfer-${t.id}`,
    kind: 'transfer',
    id: t.id,
    kidName: t.kidName,
    title: `Send to ${t.toKidName}`,
    amountCents: t.amountCents,
    at: t.requestedAt,
    flagged: false,
    card: {
      kind: 'transfer',
      title: `Send to ${t.toKidName}`,
      amountCents: -t.amountCents,
      icon: null,
      description: formatDateTime(t.requestedAt),
      status: 'pending',
      kidComment: t.comment,
      kidName: t.kidName,
      kidBadgeName: showKidBadge ? t.kidName : undefined,
    },
  };
}

// An ad-hoc bonus request a kid made, as a waiting item under that kid.
export function waitingBonus(b: PendingBonusRequest, showKidBadge = false): Waiting {
  return {
    key: `bonus-${b.id}`,
    kind: 'bonus',
    id: b.id,
    kidName: b.kidName,
    title: 'Bonus request',
    amountCents: b.amountCents,
    at: b.requestedAt,
    flagged: false,
    card: {
      kind: 'bonus',
      title: 'Bonus request',
      amountCents: b.amountCents,
      icon: null,
      description: formatDateTime(b.requestedAt),
      categoryMeta: bonusCategoryMeta(b.category),
      status: 'pending',
      kidComment: b.comment,
      kidName: b.kidName,
      kidBadgeName: showKidBadge ? b.kidName : undefined,
    },
  };
}

// How many things wait for a decision under one kid.
export function kidPendingCount(k: HomeKid): number {
  return (
    k.pending.length +
    k.pendingRedemptions.length +
    k.pendingTransfers.length +
    (k.pendingBonusRequests?.length ?? 0)
  );
}

// The one-line summary in the batch approve dialog, for example "2 chores (+$3.00), 1 bonus (+$1.00)".
export function summarizeBatchItems(items: Waiting[]): string {
  const chores = items.filter((i) => i.kind === 'chore');
  const bonuses = items.filter((i) => i.kind === 'bonus');
  const rewards = items.filter((i) => i.kind === 'reward');
  const transfers = items.filter((i) => i.kind === 'transfer');
  const parts: string[] = [];
  if (chores.length > 0) {
    const sum = chores.reduce((a, b) => a + b.amountCents, 0);
    parts.push(
      `${chores.length} ${chores.length === 1 ? 'chore' : 'chores'} (+${formatDollars(sum)})`,
    );
  }
  if (bonuses.length > 0) {
    const sum = bonuses.reduce((a, b) => a + b.amountCents, 0);
    parts.push(
      `${bonuses.length} ${bonuses.length === 1 ? 'bonus' : 'bonuses'} (+${formatDollars(sum)})`,
    );
  }
  if (rewards.length > 0) {
    const sum = rewards.reduce((a, b) => a + b.amountCents, 0);
    parts.push(
      `${rewards.length} ${rewards.length === 1 ? 'reward' : 'rewards'} (-${formatDollars(sum)})`,
    );
  }
  if (transfers.length > 0) {
    const sum = transfers.reduce((a, b) => a + b.amountCents, 0);
    parts.push(
      `${transfers.length} ${transfers.length === 1 ? 'transfer' : 'transfers'} (${formatDollars(sum)})`,
    );
  }
  return parts.join(', ');
}
