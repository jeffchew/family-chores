// The card every Home list shares (ADR 0016, ADR 0017), and the mappers that turn a Home row into
// card data. Why it exists: the kid's history and the parent's waiting list draw the same card for a
// chore, a reward purchase, a money adjustment, a transfer or a bonus request, so the card and its
// data live apart from both screens.
// Run by: KidHome.tsx and ParentHome.tsx (and parentHomeWaiting.ts for its card data). Pure
// presentation: it calls no API and holds no state.

import type { ReactNode } from 'react';
import { Tag } from '@carbon/react';
import { WarningAlt } from '@carbon/icons-react';
import type {
  HomeAdjustment,
  HomeBonusRequest,
  HomeItem,
  HomePurchase,
  HomeTransfer,
} from '../../api';
import { Card } from '../../components/Card';
import { adjustmentCategoryMeta, bonusCategoryMeta, type CategoryMeta } from '../../lib/categories';
import { iconBadge } from '../../components/IconBadge';
import { hasRewardMedia, RewardMedia } from '../../components/RewardMedia';
import type { DuplicateFlag } from '../../lib/duplicateChores';
import { formatChorePeriod, formatDateTime, formatDollars } from '../../lib/format';

// The parent's note on a decision. `author` is who wrote it, shown as "<author> comments:". Left
// out, the note shows bare, which is how an adjustment's note reads (it is not a comment).
export interface ParentNote {
  text: string;
  author?: string;
}

// What every Home card needs, so the kid's list and the parent's list share one card. `kind` says
// which of a chore, a reward purchase, a money adjustment, a transfer or a bonus request it is, and
// carries only the fields that kind uses.
interface HomeCardBase {
  // The chore or reward name, or the reason for an adjustment.
  title: string;
  // What the chore pays, or what the reward costs. For an adjustment, transfer or bonus, the
  // signed change.
  amountCents: number;
  icon: string | null;
  // The line under the title: the day or period of a chore, or when a request was made.
  description: string;
  // Where it stands: waiting for a parent, approved or turned down. An adjustment has none: it
  // is already done when it is listed.
  status?: 'pending' | 'approved' | 'rejected';
  parentNote?: ParentNote;
  // What the kid wrote when sending it, shown under the label "<kid> comments:".
  kidComment?: string | null;
  // Who wrote the kid's comment, for example "Maya".
  kidName?: string;
  // Shown as a subtle tag when viewing the unified "All pending" queue across multiple kids (#27).
  kidBadgeName?: string;
}

export type HomeCardData = HomeCardBase &
  (
    | {
        kind: 'chore';
        // Selected size/effort tier label on a tiered chore submission (Issue #31).
        tierLabel?: string | null;
        // Set on parent review chore cards when the same chore was submitted more than once for
        // the same day/period (either multiple pending or already approved earlier).
        duplicateFlag?: DuplicateFlag;
      }
    | {
        // A reward purchase carries a "Reward" tag so it reads differently from a chore. The id
        // and image version let RewardMedia show an attached photo when present (ADR 0044).
        kind: 'reward';
        rewardId?: number;
        imageVersion?: number | null;
      }
    | {
        // An adjustment carries an "Adjustment" tag and a signed amount (+$5.00 or -$1.00), in
        // green or red, because it adds or takes money instead of paying or costing it (ADR 0020).
        // `categoryMeta` is the optional preset category badge (ADR 0031).
        kind: 'adjustment';
        categoryMeta: CategoryMeta | null;
      }
    | {
        // A transfer between kids carries a "Transfer" tag and a signed amount like an adjustment:
        // negative for the sender, positive for the receiver (ADR 0021).
        kind: 'transfer';
      }
    | {
        // An ad-hoc bonus request carries a "Bonus" tag and a positive signed amount (+$2.50).
        kind: 'bonus';
        categoryMeta: CategoryMeta | null;
      }
  );

// The tag text and colour for each state, so the three states read the same on every card.
const STATUS_TAG = {
  pending: { text: 'Awaiting approval', type: 'blue' },
  approved: { text: 'Approved', type: 'green' },
  rejected: { text: 'Not approved', type: 'red' },
} as const;

// The grey tag a kind carries. A chore has none: it is the plain card.
const KIND_TAG = {
  reward: 'Reward',
  adjustment: 'Adjustment',
  transfer: 'Transfer',
  bonus: 'Bonus',
} as const;

// A signed change as text, for example +$5.00 or -$1.00.
function formatSigned(cents: number): string {
  return `${cents < 0 ? '-' : '+'}${formatDollars(Math.abs(cents))}`;
}

// A parent's note on a decision, labelled with who wrote it ("Parent" when the name is unknown).
// No note, or an empty one, gives nothing to show.
export function decisionNote(
  comment: string | null | undefined,
  reviewerName: string | null | undefined,
): ParentNote | undefined {
  return comment ? { text: comment, author: reviewerName ?? 'Parent' } : undefined;
}

/**
 * One chore, purchase, adjustment, transfer or bonus request on Home: icon, title and day on top,
 * the amount and its state in the body, and the screen's buttons in the footer when it has any.
 */
export function HomeCard({
  item,
  actions,
  selectControl,
}: {
  item: HomeCardData;
  actions?: ReactNode;
  selectControl?: ReactNode;
}) {
  const tag = item.status ? STATUS_TAG[item.status] : null;
  const signed = item.kind === 'adjustment' || item.kind === 'transfer' || item.kind === 'bonus';
  const kindTag = item.kind === 'chore' ? null : KIND_TAG[item.kind];
  const categoryMeta =
    item.kind === 'adjustment' || item.kind === 'bonus' ? item.categoryMeta : null;
  const duplicateFlag = item.kind === 'chore' ? item.duplicateFlag : undefined;
  const cardClass = duplicateFlag
    ? duplicateFlag.severity === 'duplicate'
      ? 'card-flagged-duplicate'
      : 'card-flagged-repeat'
    : undefined;
  return (
    <Card className={cardClass}>
      <Card.Header>
        <div className="home-card-header-row">
          {selectControl && <div className="home-card-select">{selectControl}</div>}
          <Card.Title
            titleMedia={
              item.kind === 'reward' &&
              item.rewardId !== undefined &&
              hasRewardMedia(item.icon, item.imageVersion) ? (
                <RewardMedia
                  rewardId={item.rewardId}
                  icon={item.icon}
                  imageVersion={item.imageVersion}
                />
              ) : (
                iconBadge(item.icon)
              )
            }
            description={item.description}
          >
            {item.title}
          </Card.Title>
        </div>
      </Card.Header>
      <Card.Body>
        <div className="card-meta">
          {item.kidBadgeName && (
            <Tag size="sm" type="purple">
              {item.kidBadgeName}
            </Tag>
          )}
          <Tag
            size="sm"
            type={signed && item.amountCents < 0 ? 'red' : 'green'}
            className="chore-price"
          >
            {signed ? formatSigned(item.amountCents) : formatDollars(item.amountCents)}
          </Tag>
          {item.kind === 'chore' && item.tierLabel && (
            <Tag size="sm" type="cyan">
              {item.tierLabel}
            </Tag>
          )}
          {kindTag && (
            <Tag size="sm" type="gray">
              {kindTag}
            </Tag>
          )}
          {categoryMeta && (
            <Tag size="sm" type={categoryMeta.tagType}>
              {categoryMeta.label}
            </Tag>
          )}
          {tag && (
            <Tag size="sm" type={tag.type}>
              {tag.text}
            </Tag>
          )}
          {duplicateFlag && (
            <Tag
              size="sm"
              type={duplicateFlag.severity === 'duplicate' ? 'red' : 'magenta'}
              renderIcon={WarningAlt}
            >
              {duplicateFlag.tagLabel}
            </Tag>
          )}
        </div>
        {duplicateFlag && (
          <div
            className={
              duplicateFlag.severity === 'duplicate'
                ? 'duplicate-callout duplicate-callout-strong'
                : 'duplicate-callout'
            }
          >
            {duplicateFlag.detail}
          </div>
        )}
        {item.parentNote && (
          <div className="card-text chore-note">
            {item.parentNote.author === undefined ? '' : `${item.parentNote.author} comments: `}
            {item.parentNote.text}
          </div>
        )}
        {item.kidComment && (
          <div className="card-text chore-note">
            {item.kidName ? `${item.kidName} comments: ` : ''}
            {item.kidComment}
          </div>
        )}
      </Card.Body>
      {actions && <Card.Footer>{actions}</Card.Footer>}
    </Card>
  );
}

// A chore on Home as card data. `kidName` labels the kid's comment.
export function choreCard(item: HomeItem, kidName: string): HomeCardData {
  return {
    kind: 'chore',
    title: item.choreTitle,
    amountCents: item.valueCents,
    tierLabel: item.tierLabel,
    icon: item.icon,
    description: formatChorePeriod(item.periodKey, item.dueOn),
    status: item.status,
    parentNote: decisionNote(item.reviewComment, item.reviewerName),
    kidComment: item.kidComment,
    kidName,
  };
}

// A reward purchase on the kid's Home as card data.
export function purchaseCard(item: HomePurchase, kidName: string): HomeCardData {
  return {
    kind: 'reward',
    title: item.rewardTitle,
    amountCents: item.costCents,
    icon: item.icon,
    rewardId: item.rewardId,
    imageVersion: item.imageVersion,
    description: formatDateTime(item.at),
    status: item.status,
    parentNote: decisionNote(item.reviewComment, item.reviewerName),
    kidComment: item.kidComment,
    kidName,
  };
}

// A money adjustment on the kid's Home as card data. The reason is the title, so the kid sees why.
// Its note carries no author: it is detail, not a comment.
export function adjustmentCard(item: HomeAdjustment): HomeCardData {
  return {
    kind: 'adjustment',
    title: item.reason,
    amountCents: item.deltaCents,
    icon: null,
    description: formatDateTime(item.at),
    categoryMeta: adjustmentCategoryMeta(item.category),
    parentNote: item.note ? { text: item.note } : undefined,
  };
}

// A transfer on the kid's Home as card data. The other kid's name is all the kid learns about them.
// The sender's amount is negative and the receiver's positive. The comment is the sender's, so it
// reads as a quote; the parent's note shows for the sender only (the Worker sends it to no one else).
export function transferCard(item: HomeTransfer, kidName: string): HomeCardData {
  const sent = item.direction === 'sent';
  return {
    kind: 'transfer',
    title: sent ? `Sent to ${item.otherName}` : `Received from ${item.otherName}`,
    amountCents: sent ? -item.amountCents : item.amountCents,
    icon: null,
    description: formatDateTime(item.at),
    status: item.status,
    kidComment: item.comment,
    kidName: sent ? kidName : item.otherName,
    parentNote: decisionNote(item.reviewComment, item.reviewerName),
  };
}

// An ad-hoc bonus request on the kid's Home as card data.
export function bonusRequestCard(item: HomeBonusRequest, kidName: string): HomeCardData {
  return {
    kind: 'bonus',
    title: 'Bonus request',
    amountCents: item.amountCents,
    icon: null,
    description: formatDateTime(item.at),
    categoryMeta: bonusCategoryMeta(item.category),
    status: item.status,
    kidComment: item.comment,
    kidName,
    parentNote: decisionNote(item.reviewComment, item.reviewerName),
  };
}
