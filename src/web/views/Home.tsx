// "Home" screens. Permanent. What needs attention right now (ADR 0016, ADR 0017).
// Why they exist: before this, a kid had to open Chores to learn a parent had decided on a chore,
// and a parent had to open a separate Review screen to learn anything was waiting. Home puts that
// first, and since ADR 0017 it is also where a parent decides, so Review no longer exists.
// - KidHome: the kid's history: chores, reward purchases, transfers and bonus requests waiting for
//   a parent first, then the ones a parent approved or turned down in the last 30 days (with the
//   parent's note), newest first (ADR 0019). Money a parent added or took away shows in the same
//   list (ADR 0020). The list is paged in the browser with the Carbon Pagination component
//   (ADR 0018). A refusal goes away when the kid sends the chore again. A parent previewing a kid
//   sees exactly the same list.
// - ParentHome: one kid at a time (a switcher picks between kids), with their money and the
//   chores, reward requests, transfers and bonus requests of theirs waiting for approval, oldest
//   first. Each card shows the kid's comment and has Approve and Reject (Reject asks for an
//   optional note). Approving a purchase can be refused when the kid no longer has the money; the
//   request then stays waiting.
//   Beside the balance, two icon buttons add or deduct money (AdjustMoneyModal, ADR 0020), and a
//   third gifts the kid a Time Vault (GiftTimeVaultModal, ADR 0045).
//   A kid's money transfer to the other kid also waits here, under the sender, with Approve and
//   Reject (spec 5.9, ADR 0021). On the kid's side, a transfer shows as "Sent to" or "Received
//   from" the other kid's name, and the sender can cancel it while it waits.
//   A kid's ad-hoc bonus request also waits here with Approve and Reject, and on the kid's side
//   the kid can cancel it while it waits.
// Each item is a preview Card, like the chore and reward lists.
// Run by: KidScreens.tsx (KidHome, for a kid and for a parent's "View as kid" preview) and
// App.tsx (ParentHome, for a parent). The Worker scopes every read and write (GET /api/me/home,
// GET /api/admin/kids/:id/home, GET /api/admin/home,
// POST /api/admin/submissions/:id/approve|reject, POST /api/admin/kids/:id/adjustments,
// POST /api/admin/transfers/:id/approve|reject, POST /api/admin/bonus-requests/:id/approve|reject,
// POST /api/me/transfers/:id/cancel, POST /api/me/bonus-requests/:id/cancel, and in a preview the
// /api/admin/kids/:id/... twins, ADR 0022), so hiding things here is not the security.

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  Button,
  Checkbox,
  ContentSwitcher,
  IconButton,
  InlineLoading,
  InlineNotification,
  Modal,
  Pagination,
  Switch,
  Tag,
  TextInput,
  preview__BigNumber as BigNumber,
} from '@carbon/react';
import { Add, CheckmarkOutline, Gift, Subtract, Trophy, WarningAlt } from '@carbon/icons-react';
import {
  api,
  ApiError,
  batchApproveReview,
  type BatchApproveItem,
  type HomeAdjustment,
  type HomeBonusRequest,
  type HomeGiftedVault,
  type HomeItem,
  type HomeKid,
  type HomePurchase,
  type HomeTransfer,
  type HouseholdProfileSummary,
  type PendingBonusRequest,
  type PendingRedemption,
  type PendingTransfer,
  type PendingSubmission,
} from '../api';
import { Card } from '../Card';
import { adjustmentCategoryMeta, bonusCategoryMeta, type CategoryMeta } from '../categories';
import { IconBadge } from '../IconBadge';
import { iconChoice } from '../icons';
import { hasRewardMedia, RewardMedia } from '../RewardMedia';
import { buildDuplicateFlags, type DuplicateFlag } from '../duplicateChores';
import {
  formatChorePeriod,
  formatDateTime,
  formatDollars,
  formatPendingChoreDescription,
  parseDollars,
  suggestCentsFromDollarsTypo,
} from '../format';
import { AdjustMoneyModal } from './AdjustMoneyModal';
import { GiftTimeVaultModal } from './GiftTimeVaultModal';
import { KidHomeGiftBanner } from './KidHomeGiftBanner';
import { KidHomeGoalCard } from './KidHomeGoalCard';
import { KidHomeHabitsBanner } from './KidHomeHabitsBanner';
import { KidHomeInterestTile } from './KidHomeInterestTile';
import { Avatar } from '../Avatar';
import type { PreviewKid } from './ViewAsKid';
import { usePolling } from '../useStaleRefresh';

// What every Home card needs, so the kid's list and the parent's list share one card, whether the
// card is a chore, a reward purchase, a money adjustment, a transfer or a bonus request.
interface HomeCardData {
  // The chore or reward name, or the reason for an adjustment.
  title: string;
  // What the chore pays, or what the reward costs. For an adjustment, transfer or bonus, the
  // signed change.
  amountCents: number;
  icon: string | null;
  // Set on reward cards so RewardMedia can show an attached photo when present (ADR 0044).
  rewardId?: number;
  imageVersion?: number | null;
  // The line under the title: the day or period of a chore, or when a request was made.
  description: string;
  // A reward purchase carries a "Reward" tag so it reads differently from a chore.
  isReward?: boolean;
  // An adjustment carries an "Adjustment" tag and a signed amount (+$5.00 or -$1.00), in green or
  // red, because it adds or takes money instead of paying or costing it (ADR 0020).
  isAdjustment?: boolean;
  // A transfer between kids carries a "Transfer" tag and a signed amount like an adjustment:
  // negative for the sender, positive for the receiver (ADR 0021).
  isTransfer?: boolean;
  // An ad-hoc bonus request carries a "Bonus" tag and a positive signed amount (+$2.50).
  isBonus?: boolean;
  // Optional preset category badge for bonus requests and parent adjustments (ADR 0031).
  categoryMeta?: CategoryMeta | null;
  // Where it stands: waiting for a parent, approved or turned down. An adjustment has none: it
  // is already done when it is listed.
  status?: 'pending' | 'approved' | 'rejected';
  // The parent's note on a decision, shown under the label "<parent> comments:" when there is one.
  parentNote?: string | null;
  // Who wrote the parent's note, for example "Alex". Left out for an adjustment, whose note is
  // not a comment.
  parentName?: string | null;
  // What the kid wrote when sending it, shown under the label "<kid> comments:".
  kidComment?: string | null;
  // Who wrote the kid's comment, for example "Maya".
  kidName?: string;
  // Set on parent review chore cards when the same chore was submitted more than once for the
  // same day/period (either multiple pending or already approved earlier).
  duplicateFlag?: DuplicateFlag;
  // Shown as a subtle tag when viewing the unified "All pending" queue across multiple kids (#27).
  kidBadgeName?: string;
  // Selected size/effort tier label on a tiered chore submission (Issue #31).
  tierLabel?: string | null;
}

// The tag text and colour for each state, so the three states read the same on every card.
const STATUS_TAG = {
  pending: { text: 'Awaiting approval', type: 'blue' },
  approved: { text: 'Approved', type: 'green' },
  rejected: { text: 'Not approved', type: 'red' },
} as const;

// A signed change as text, for example +$5.00 or -$1.00.
function formatSigned(cents: number): string {
  return `${cents < 0 ? '-' : '+'}${formatDollars(Math.abs(cents))}`;
}

/**
 * One chore, purchase, adjustment, transfer or bonus request on Home: icon, title and day on top,
 * the amount and its state in the body, and the screen's buttons in the footer when it has any.
 */
function HomeCard({
  item,
  actions,
  selectControl,
}: {
  item: HomeCardData;
  actions?: ReactNode;
  selectControl?: ReactNode;
}) {
  const tag = item.status ? STATUS_TAG[item.status] : null;
  const signed = item.isAdjustment || item.isTransfer || item.isBonus;
  const cardClass = item.duplicateFlag
    ? item.duplicateFlag.severity === 'duplicate'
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
              item.rewardId !== undefined && hasRewardMedia(item.icon, item.imageVersion) ? (
                <RewardMedia
                  rewardId={item.rewardId}
                  icon={item.icon}
                  imageVersion={item.imageVersion}
                />
              ) : iconChoice(item.icon) ? (
                <IconBadge iconKey={item.icon} />
              ) : undefined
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
          {item.tierLabel && (
            <Tag size="sm" type="cyan">
              {item.tierLabel}
            </Tag>
          )}
          {item.isReward && (
            <Tag size="sm" type="gray">
              Reward
            </Tag>
          )}
          {item.isAdjustment && (
            <Tag size="sm" type="gray">
              Adjustment
            </Tag>
          )}
          {item.isTransfer && (
            <Tag size="sm" type="gray">
              Transfer
            </Tag>
          )}
          {item.isBonus && (
            <Tag size="sm" type="gray">
              Bonus
            </Tag>
          )}
          {item.categoryMeta && (
            <Tag size="sm" type={item.categoryMeta.tagType}>
              {item.categoryMeta.label}
            </Tag>
          )}
          {tag && (
            <Tag size="sm" type={tag.type}>
              {tag.text}
            </Tag>
          )}
          {item.duplicateFlag && (
            <Tag
              size="sm"
              type={item.duplicateFlag.severity === 'duplicate' ? 'red' : 'magenta'}
              renderIcon={WarningAlt}
            >
              {item.duplicateFlag.tagLabel}
            </Tag>
          )}
        </div>
        {item.duplicateFlag && (
          <div
            className={
              item.duplicateFlag.severity === 'duplicate'
                ? 'duplicate-callout duplicate-callout-strong'
                : 'duplicate-callout'
            }
          >
            {item.duplicateFlag.detail}
          </div>
        )}
        {item.parentNote && (
          <div className="card-text chore-note">
            {item.parentName === undefined ? '' : `${item.parentName ?? 'Parent'} comments: `}
            {item.parentNote}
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
function choreCard(item: HomeItem, kidName: string): HomeCardData {
  return {
    title: item.choreTitle,
    amountCents: item.valueCents,
    tierLabel: item.tierLabel,
    icon: item.icon,
    description: formatChorePeriod(item.periodKey, item.dueOn),
    status: item.status,
    parentNote: item.reviewComment,
    parentName: item.reviewerName,
    kidComment: item.kidComment,
    kidName,
  };
}

// A reward purchase on the kid's Home as card data.
function purchaseCard(item: HomePurchase, kidName: string): HomeCardData {
  return {
    title: item.rewardTitle,
    amountCents: item.costCents,
    icon: item.icon,
    rewardId: item.rewardId,
    imageVersion: item.imageVersion,
    description: formatDateTime(item.at),
    isReward: true,
    status: item.status,
    parentNote: item.reviewComment,
    parentName: item.reviewerName,
    kidComment: item.kidComment,
    kidName,
  };
}

// A money adjustment on the kid's Home as card data. The reason is the title, so the kid sees why.
function adjustmentCard(item: HomeAdjustment): HomeCardData {
  return {
    title: item.reason,
    amountCents: item.deltaCents,
    icon: null,
    description: formatDateTime(item.at),
    isAdjustment: true,
    categoryMeta: adjustmentCategoryMeta(item.category),
    parentNote: item.note,
  };
}

// A transfer on the kid's Home as card data. The other kid's name is all the kid learns about them.
// The sender's amount is negative and the receiver's positive. The comment is the sender's, so it
// reads as a quote; the parent's note shows for the sender only (the Worker sends it to no one else).
function transferCard(item: HomeTransfer, kidName: string): HomeCardData {
  const sent = item.direction === 'sent';
  return {
    title: sent ? `Sent to ${item.otherName}` : `Received from ${item.otherName}`,
    amountCents: sent ? -item.amountCents : item.amountCents,
    icon: null,
    description: formatDateTime(item.at),
    isTransfer: true,
    status: item.status,
    kidComment: item.comment,
    kidName: sent ? kidName : item.otherName,
    parentNote: item.reviewComment,
    parentName: item.reviewerName,
  };
}

// An ad-hoc bonus request on the kid's Home as card data.
function bonusRequestCard(item: HomeBonusRequest, kidName: string): HomeCardData {
  return {
    title: 'Bonus request',
    amountCents: item.amountCents,
    icon: null,
    description: formatDateTime(item.at),
    isBonus: true,
    categoryMeta: bonusCategoryMeta(item.category),
    status: item.status,
    kidComment: item.comment,
    kidName,
    parentNote: item.reviewComment,
    parentName: item.reviewerName,
  };
}

// One row of the kid's merged history: a chore, purchase, adjustment, transfer or bonus request,
// with what is needed to order it.
interface HistoryRow {
  // Ids overlap across tables, so the key says which table the id is from.
  key: string;
  // An adjustment is already done, so it ranks with the decided rows.
  status: 'pending' | 'approved' | 'rejected';
  at: number;
  id: number;
  card: HomeCardData;
  // Set on a waiting transfer or bonus request that the kid may cancel.
  cancel?: { kind: 'transfer' | 'bonus'; id: number };
}

// Puts chores, purchases, adjustments, transfers and bonus requests in one list: waiting first,
// then decided, newest first inside each, the same rule the Worker uses for each list on its own
// (ADR 0018, 0019, 0020, 0021).
function mergeHistory(
  items: HomeItem[],
  purchases: HomePurchase[],
  adjustments: HomeAdjustment[],
  transfers: HomeTransfer[],
  bonusRequests: HomeBonusRequest[],
  kidName: string,
): HistoryRow[] {
  const rows: HistoryRow[] = [
    ...items.map((i) => ({
      key: `chore-${i.id}`,
      status: i.status,
      at: i.at,
      id: i.id,
      card: choreCard(i, kidName),
    })),
    ...purchases.map((p) => ({
      key: `reward-${p.id}`,
      status: p.status,
      at: p.at,
      id: p.id,
      card: purchaseCard(p, kidName),
    })),
    ...adjustments.map((a) => ({
      key: `adjustment-${a.id}`,
      status: 'approved' as const,
      at: a.at,
      id: a.id,
      card: adjustmentCard(a),
    })),
    ...transfers.map((t) => ({
      key: `transfer-${t.id}`,
      status: t.status,
      at: t.at,
      id: t.id,
      card: transferCard(t, kidName),
      cancel:
        t.direction === 'sent' && t.status === 'pending'
          ? { kind: 'transfer' as const, id: t.id }
          : undefined,
    })),
    ...bonusRequests.map((b) => ({
      key: `bonus-${b.id}`,
      status: b.status,
      at: b.at,
      id: b.id,
      card: bonusRequestCard(b, kidName),
      cancel: b.status === 'pending' ? { kind: 'bonus' as const, id: b.id } : undefined,
    })),
  ];
  const rank = (r: HistoryRow) => (r.status === 'pending' ? 0 : 1);
  return rows.sort((a, b) => rank(a) - rank(b) || b.at - a.at || b.id - a.id);
}

// How many cards a page of the kid's history can hold, and the default. Small, because a card is tall.
const PAGE_SIZES = [10, 20, 50];

/**
 * The kid's Home history, paged. With `preview` set it reads the parent-only copy for that kid, so
 * a parent sees exactly what the kid sees. Waiting items come first, then decided ones, newest
 * first. The Worker sends the last 30 days at once and this screen merges them and pages them
 * (ADR 0018, 0019, 0020), so there is no lazy loading to get wrong.
 */
export function KidHome({
  preview,
  kidName,
  refresh = 0,
  onChanged,
  onOpenAchievements,
  onOpenVaults,
  interestReady,
  goalCard,
}: {
  preview?: PreviewKid;
  /** The kid's display name, which labels their comments on the cards. */
  kidName: string;
  /** Changes when the screen above wants the list read again (after Send money or Request bonus). */
  refresh?: number;
  /** Called after the kid cancels a request or claims a habit/badge/interest bonus, refreshing balance. */
  onChanged?: () => void;
  /** Opens My progress directly to the Achievements tab (ADR 0036). */
  onOpenAchievements?: () => void;
  /** Opens Investments directly to the Time vaults pane (ADR 0045). */
  onOpenVaults?: () => void;
  /** Unclaimed weekly Savings interest already read by KidScreens (ADR 0035). */
  interestReady?: {
    cents: number;
    weeksCount: number;
  };
  /**
   * Turns on the weekly goal card (ADR 0041 section 5a) at the top of Home. Left out, no card is
   * shown. `kidKey` says whose "Dismiss" it is, and the handlers move to the screen it points at.
   */
  goalCard?: {
    kidKey: string;
    onSeeGoal: () => void;
    onOpenChores: () => void;
    onOpenRewards: () => void;
  };
}) {
  const [rows, setRows] = useState<HistoryRow[] | null>(null);
  const [giftedVaults, setGiftedVaults] = useState<HomeGiftedVault[]>([]);
  const [error, setError] = useState<string | null>(null);
  // Carbon Pagination speaks in a 1-based page and a page size.
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(PAGE_SIZES[0] ?? 10);
  const previewId = preview?.id;
  // Row keys with a cancel in flight, so a double tap cannot send twice.
  const [cancelling, setCancelling] = useState<ReadonlySet<string>>(new Set());
  // Why a cancel failed, shown above the list.
  const [cancelError, setCancelError] = useState<string | null>(null);
  // Bumped after a cancel, so the list is read again.
  const [reload, setReload] = useState(0);

  // Loads the list on open, when a parent switches to another kid's preview, and when the screen
  // above or a cancel asks for a fresh read.
  useEffect(() => {
    // Set when this effect is replaced or the screen closes, so a slow older answer cannot
    // overwrite a newer one (for example after a parent switches kid in preview).
    let cancelled = false;
    const path = previewId ? `/api/admin/kids/${previewId}/home` : '/api/me/home';
    api<{
      items: HomeItem[];
      purchases: HomePurchase[];
      adjustments: HomeAdjustment[];
      transfers: HomeTransfer[];
      bonusRequests?: HomeBonusRequest[];
      giftedVaults?: HomeGiftedVault[];
    }>('GET', path).then(
      (data) => {
        if (cancelled) return;
        setError(null);
        setGiftedVaults(data.giftedVaults ?? []);
        setRows(
          mergeHistory(
            data.items,
            data.purchases,
            data.adjustments,
            data.transfers,
            data.bonusRequests ?? [],
            kidName,
          ),
        );
      },
      () => {
        if (!cancelled) setError('Could not load Home. Try again.');
      },
    );
    return () => {
      cancelled = true;
    };
  }, [previewId, refresh, reload, kidName]);

  // Reads the list again now and then, so a parent's decision shows up without a refresh.
  usePolling(() => setReload((n) => n + 1));

  // Takes back one of the kid's own waiting transfers or bonus requests. A refusal (a parent
  // decided it first) also reloads, so the card shows what is true now.
  async function cancelRequest(rowKey: string, target: { kind: 'transfer' | 'bonus'; id: number }) {
    setCancelError(null);
    setCancelling((s) => new Set(s).add(rowKey));
    const resource = target.kind === 'transfer' ? 'transfers' : 'bonus-requests';
    try {
      // A parent previewing the kid cancels through the parent-only twin (ADR 0022).
      await api(
        'POST',
        previewId
          ? `/api/admin/kids/${previewId}/${resource}/${target.id}/cancel`
          : `/api/me/${resource}/${target.id}/cancel`,
      );
    } catch (e) {
      setCancelError(
        e instanceof ApiError && e.code === 'not_pending'
          ? 'A parent already decided that one. The list is up to date now.'
          : 'Could not cancel that. Try again.',
      );
    } finally {
      setCancelling((s) => {
        const next = new Set(s);
        next.delete(rowKey);
        return next;
      });
    }
    setReload((n) => n + 1);
    onChanged?.();
  }

  if (rows === null) {
    return error ? (
      <InlineNotification kind="error" lowContrast hideCloseButton title={error} />
    ) : (
      <InlineLoading description="Loading" />
    );
  }

  // A failed refresh keeps the old list on screen and says so above it.
  const loadErrorBanner = error && (
    <InlineNotification kind="error" lowContrast hideCloseButton title={error} />
  );

  const giftVaultBanners = (
    <KidHomeGiftBanner
      previewId={previewId}
      gifts={giftedVaults}
      onDismissed={() => setReload((n) => n + 1)}
      onOpenVaults={onOpenVaults}
    />
  );

  const goalNudgeCard = goalCard && (
    <KidHomeGoalCard
      preview={preview}
      kidKey={goalCard.kidKey}
      refresh={refresh + reload}
      onChanged={() => {
        setReload((n) => n + 1);
        onChanged?.();
      }}
      onSeeGoal={goalCard.onSeeGoal}
      onOpenChores={goalCard.onOpenChores}
      onOpenRewards={goalCard.onOpenRewards}
    />
  );

  const interestClaimTile = interestReady && (
    <KidHomeInterestTile
      previewId={previewId}
      unclaimedInterestCents={interestReady.cents}
      unclaimedWeeksCount={interestReady.weeksCount}
      onClaimed={() => {
        setReload((n) => n + 1);
        onChanged?.();
      }}
    />
  );

  const habitsBanner = (
    <KidHomeHabitsBanner
      previewId={previewId}
      refresh={refresh + reload}
      onClaimed={() => {
        setReload((n) => n + 1);
        onChanged?.();
      }}
      onOpenAchievements={onOpenAchievements}
    />
  );

  if (rows.length === 0) {
    return (
      <>
        {loadErrorBanner}
        {giftVaultBanners}
        {goalNudgeCard}
        {interestClaimTile}
        {habitsBanner}
        <p className="chore-empty">All caught up. Nothing new right now.</p>
      </>
    );
  }

  // The slice for the current page. A page past the end (after a size change) falls back to the
  // last real page.
  const lastPage = Math.max(1, Math.ceil(rows.length / pageSize));
  const shownPage = Math.min(page, lastPage);
  const shown = rows.slice((shownPage - 1) * pageSize, shownPage * pageSize);

  return (
    <>
      {loadErrorBanner}
      {giftVaultBanners}
      {goalNudgeCard}
      {interestClaimTile}
      {habitsBanner}
      {cancelError && (
        <InlineNotification kind="error" lowContrast hideCloseButton title={cancelError} />
      )}
      <div className="card-list">
        {shown.map((row) => (
          <HomeCard
            key={row.key}
            item={row.card}
            actions={
              // Only the kid who sent the transfer or bonus request may cancel it, in preview too
              // (ADR 0022).
              row.cancel ? (
                <Card.Action>
                  <Button
                    size="lg"
                    kind="tertiary"
                    disabled={cancelling.has(row.key)}
                    onClick={() => row.cancel && void cancelRequest(row.key, row.cancel)}
                  >
                    Cancel
                  </Button>
                </Card.Action>
              ) : undefined
            }
          />
        ))}
      </div>
      <Pagination
        className="home-pagination"
        page={shownPage}
        pageSize={pageSize}
        pageSizes={PAGE_SIZES}
        totalItems={rows.length}
        onChange={({ page: nextPage, pageSize: nextSize }) => {
          setPage(nextPage);
          setPageSize(nextSize);
        }}
      />
    </>
  );
}

// What to say when a decision is refused. not_pending means somebody already decided it.
// insufficient means the kid no longer has the money for a purchase (ADR 0019).
function decisionErrorMessage(e: unknown): string {
  if (e instanceof ApiError && e.code === 'insufficient') {
    return 'The balance no longer covers that. You can still reject the request.';
  }
  if (e instanceof ApiError && (e.code === 'not_pending' || e.code === 'not_found')) {
    return 'That one was already decided. The list is up to date now.';
  }
  return 'Could not save that. Try again.';
}

// One thing waiting for a decision (chore, reward, transfer or bonus request), with what the
// buttons and the dialog need. The key says which table the id is from, because ids overlap.
interface Waiting {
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

const MAX_ADJUST_APPROVE_CENTS = 100_000;
const ALL_KIDS_SELECTION = -1;

// A chore a kid sent, as a waiting item.
function waitingChore(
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
function waitingReward(r: PendingRedemption, showKidBadge = false): Waiting {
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
      title: r.rewardTitle,
      amountCents: r.costCents,
      icon: r.icon,
      rewardId: r.rewardId,
      imageVersion: r.imageVersion,
      description: formatDateTime(r.requestedAt),
      isReward: true,
      status: 'pending',
      kidComment: r.kidComment,
      kidName: r.kidName,
      kidBadgeName: showKidBadge ? r.kidName : undefined,
    },
  };
}

// A transfer a kid sent to the other kid, as a waiting item under the sender.
function waitingTransfer(t: PendingTransfer, showKidBadge = false): Waiting {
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
      title: `Send to ${t.toKidName}`,
      amountCents: -t.amountCents,
      icon: null,
      description: formatDateTime(t.requestedAt),
      isTransfer: true,
      status: 'pending',
      kidComment: t.comment,
      kidName: t.kidName,
      kidBadgeName: showKidBadge ? t.kidName : undefined,
    },
  };
}

// An ad-hoc bonus request a kid made, as a waiting item under that kid.
function waitingBonus(b: PendingBonusRequest, showKidBadge = false): Waiting {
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
      title: 'Bonus request',
      amountCents: b.amountCents,
      icon: null,
      description: formatDateTime(b.requestedAt),
      isBonus: true,
      categoryMeta: bonusCategoryMeta(b.category),
      status: 'pending',
      kidComment: b.comment,
      kidName: b.kidName,
      kidBadgeName: showKidBadge ? b.kidName : undefined,
    },
  };
}

function kidPendingCount(k: HomeKid): number {
  return (
    k.pending.length +
    k.pendingRedemptions.length +
    k.pendingTransfers.length +
    (k.pendingBonusRequests?.length ?? 0)
  );
}

function summarizeBatchItems(items: Waiting[]): string {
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

/**
 * The parent's Home: a switcher between kids, then the chosen kid's money and the chores, reward
 * requests, transfers and bonus requests waiting for approval, each with Approve and Reject.
 */
export function ParentHome({
  onViewHistory,
  kidProfiles = [],
  onOpenProfile,
}: {
  onViewHistory?: (kidId: number) => void;
  kidProfiles?: HouseholdProfileSummary[];
  onOpenProfile?: (kidId: number) => void;
} = {}) {
  const [kids, setKids] = useState<HomeKid[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The chosen kid's id. Kept as an id, not a position, so a poll that reorders or changes the
  // list does not move the selection to a different kid. Null means the first kid.
  const [selectedId, setSelectedId] = useState<number | null>(null);
  // The item being rejected, waiting for an optional note, and the note typed so far.
  const [rejecting, setRejecting] = useState<Waiting | null>(null);
  const [note, setNote] = useState('');
  // The chore or bonus being approved with an adjusted amount (#27).
  const [adjustApproving, setAdjustApproving] = useState<Waiting | null>(null);
  const [adjustAmount, setAdjustAmount] = useState('');
  const [adjustNote, setAdjustNote] = useState('');
  // Multi-select batch approval state (#27).
  const [selectMode, setSelectMode] = useState(false);
  const [selectedKeys, setSelectedKeys] = useState<ReadonlySet<string>>(new Set());
  const [confirmBatch, setConfirmBatch] = useState<Waiting[] | null>(null);
  const [batchBusy, setBatchBusy] = useState(false);
  const [batchNotice, setBatchNotice] = useState<string | null>(null);
  // Keys with a decision in flight, so a double tap cannot send twice from this screen.
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  // Which money dialog is open, or null. The dialog is mounted only while open, so it starts empty.
  const [adjusting, setAdjusting] = useState<'add' | 'deduct' | null>(null);
  // Whether the "Gift a Time Vault" dialog is open (ADR 0045).
  const [gifting, setGifting] = useState(false);
  // Lets the parent focus only on duplicate/repeated chores when reviewing a busy queue.
  const [showFlaggedOnly, setShowFlaggedOnly] = useState(false);

  // Numbers every read of the kids, so only the newest answer is used. Without it a slow older
  // poll could land after a decision's reload and bring back an item that was just decided.
  const readSeq = useRef(0);

  // Loads every kid's money and waiting items. Called on open and after every decision, so the
  // balance and the list match the server.
  const load = useCallback(async () => {
    const seq = ++readSeq.current;
    try {
      const data = await api<{ kids: HomeKid[] }>('GET', '/api/admin/home');
      if (seq === readSeq.current) setKids(data.kids);
    } catch {
      if (seq === readSeq.current) setError('Could not load Home. Try again.');
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  // Reads again now and then, so a kid's new request shows up without a refresh. A failed read is
  // ignored here, so a blip in the signal does not put an error over a list that is still fine.
  usePolling(() => {
    const seq = ++readSeq.current;
    api<{ kids: HomeKid[] }>('GET', '/api/admin/home').then(
      (data) => {
        if (seq === readSeq.current) setKids(data.kids);
      },
      () => undefined,
    );
  });

  // Sends one decision, then reloads. A refusal (already decided, or not enough money) also
  // reloads, so the card shows what is true now.
  async function decide(
    item: Waiting,
    action: 'approve' | 'reject',
    comment: string,
    adjustedAmountCents?: number,
  ) {
    setError(null);
    setBatchNotice(null);
    setBusy((s) => new Set(s).add(item.key));
    const base =
      item.kind === 'chore'
        ? 'submissions'
        : item.kind === 'reward'
          ? 'redemptions'
          : item.kind === 'transfer'
            ? 'transfers'
            : 'bonus-requests';
    try {
      const payload: { comment?: string; amountCents?: number } = {};
      if (comment.trim() !== '') payload.comment = comment.trim();
      if (action === 'approve' && adjustedAmountCents !== undefined) {
        payload.amountCents = adjustedAmountCents;
      }
      await api('POST', `/api/admin/${base}/${item.id}/${action}`, payload);
    } catch (e) {
      setError(decisionErrorMessage(e));
    } finally {
      setBusy((s) => {
        const next = new Set(s);
        next.delete(item.key);
        return next;
      });
    }
    await load();
  }

  async function runBatchApprove(items: Waiting[]) {
    if (items.length === 0 || batchBusy) return;
    setBatchBusy(true);
    setError(null);
    setBatchNotice(null);
    const payload: BatchApproveItem[] = items.map((i) => ({ kind: i.kind, id: i.id }));
    try {
      const res = await batchApproveReview(payload);
      const summaryParts: string[] = [];
      if (res.earnedCents > 0) summaryParts.push(`+${formatDollars(res.earnedCents)} earned`);
      if (res.spentCents > 0) summaryParts.push(`-${formatDollars(res.spentCents)} spent`);
      if (res.autoSavedCents > 0) {
        summaryParts.push(`${formatDollars(res.autoSavedCents)} auto-saved`);
      }
      const skippedText = res.skippedCount > 0 ? ` (${res.skippedCount} skipped)` : '';
      setBatchNotice(
        `Approved ${res.approvedCount} ${res.approvedCount === 1 ? 'item' : 'items'}${
          summaryParts.length > 0 ? `: ${summaryParts.join(' · ')}` : ''
        }${skippedText}.`,
      );
      setSelectMode(false);
      setSelectedKeys(new Set());
      setConfirmBatch(null);
    } catch {
      setError('Could not complete batch approval. Try again.');
      setConfirmBatch(null);
    } finally {
      setBatchBusy(false);
    }
    await load();
  }

  if (kids === null) {
    return (
      <section>
        <h1>Home</h1>
        {error ? (
          <InlineNotification kind="error" lowContrast hideCloseButton title={error} />
        ) : (
          <InlineLoading description="Loading" />
        )}
      </section>
    );
  }
  const kidsWithPending = kids.filter((k) => kidPendingCount(k) > 0);
  const totalPendingAllKids = kids.reduce((acc, k) => acc + kidPendingCount(k), 0);
  const showAllPendingTab = kidsWithPending.length >= 2;
  const viewingAllKids = showAllPendingTab && selectedId === ALL_KIDS_SELECTION;
  const kid = kids.find((k) => k.id === selectedId) ?? kids[0];
  if (!kid) {
    return (
      <section>
        <h1>Home</h1>
        <p className="chore-empty">No kids yet. Add one in Manage people.</p>
      </section>
    );
  }

  // Flag chores submitted more than once for the same day/period (pending duplicates or repeats
  // after an earlier approval), then merge all waiting items oldest first.
  const activeKidsScope = viewingAllKids ? kids : [kid];
  const allPendingChores = activeKidsScope.flatMap((k) => k.pending);
  const { flags: duplicateFlags, groups: duplicateGroups } = buildDuplicateFlags(allPendingChores);
  const waiting = activeKidsScope
    .flatMap((k) => [
      ...k.pending.map((p) => waitingChore(p, duplicateFlags.get(p.id), viewingAllKids)),
      ...k.pendingRedemptions.map((r) => waitingReward(r, viewingAllKids)),
      ...k.pendingTransfers.map((t) => waitingTransfer(t, viewingAllKids)),
      ...(k.pendingBonusRequests ?? []).map((b) => waitingBonus(b, viewingAllKids)),
    ])
    .sort((a, b) => a.at - b.at || a.key.localeCompare(b.key));
  const flaggedWaiting = waiting.filter((w) => w.flagged);
  const canFilterFlagged = flaggedWaiting.length > 0 && flaggedWaiting.length < waiting.length;
  const visibleWaiting = showFlaggedOnly && canFilterFlagged ? flaggedWaiting : waiting;
  const unflaggedVisible = visibleWaiting.filter((w) => !w.flagged);
  const selectedWaiting = visibleWaiting.filter((w) => selectedKeys.has(w.key));
  const allVisibleSelected =
    visibleWaiting.length > 0 && selectedWaiting.length === visibleWaiting.length;

  const adjustMinCents = adjustApproving?.kind === 'bonus' ? 1 : 0;
  const parsedAdjustCents = parseDollars(adjustAmount);
  const adjustAmountValid =
    parsedAdjustCents !== null &&
    parsedAdjustCents >= adjustMinCents &&
    parsedAdjustCents <= MAX_ADJUST_APPROVE_CENTS;
  const adjustSuggestedCents =
    adjustApproving && adjustApproving.kind === 'bonus'
      ? suggestCentsFromDollarsTypo(adjustApproving.amountCents)
      : null;

  const switcherIndex = viewingAllKids ? kids.length : kids.indexOf(kid);
  const kidSwitches = [
    ...kids.map((k) => <Switch key={k.id} name={String(k.id)} text={k.displayName} />),
    ...(showAllPendingTab
      ? [<Switch key="all" name="all" text={`All (${totalPendingAllKids})`} />]
      : []),
  ];

  return (
    <section>
      {/* section-header gives the heading the same gap under it as Chores and Rewards. */}
      <div className="section-header">
        <h1>Home</h1>
        {onViewHistory && !viewingAllKids && (
          <Button
            kind="tertiary"
            size="sm"
            aria-label={`View history for ${kid.displayName}`}
            onClick={() => onViewHistory(kid.id)}
          >
            View history
          </Button>
        )}
      </div>
      <div className="kid-bar">
        <ContentSwitcher
          className="kid-switcher"
          size="sm"
          selectedIndex={switcherIndex}
          onChange={({ index }) => {
            if (showAllPendingTab && index === kids.length) {
              setSelectedId(ALL_KIDS_SELECTION);
            } else {
              setSelectedId(kids[index ?? 0]?.id ?? null);
            }
            setShowFlaggedOnly(false);
            setSelectMode(false);
            setSelectedKeys(new Set());
            setBatchNotice(null);
            setError(null);
          }}
        >
          {kidSwitches}
        </ContentSwitcher>
        {/* The balance with Add and Deduct beside it. Shown when viewing a single kid. */}
        {!viewingAllKids && (
          <div className="kid-balance-row">
            <Avatar person={kid} size="xl" />
            <div className="kid-balance-group">
              <BigNumber
                className="kid-balance"
                label="Balance ($)"
                size="lg"
                fractionDigits={2}
                value={kid.balanceCents / 100}
              />
              {((kid.savingsCents ?? 0) > 0 || (kid.investingCents ?? 0) > 0) && (
                <div className="kid-investing-sub">
                  {(kid.savingsCents ?? 0) > 0 && (
                    <span>
                      Savings: <strong>{formatDollars(kid.savingsCents ?? 0)}</strong>
                    </span>
                  )}
                  {(kid.savingsCents ?? 0) > 0 && (kid.investingCents ?? 0) > 0 && ' · '}
                  {(kid.investingCents ?? 0) > 0 && (
                    <span>
                      Time Vaults: <strong>{formatDollars(kid.investingCents ?? 0)}</strong>
                    </span>
                  )}
                </div>
              )}
              {(() => {
                const title = kidProfiles.find((p) => p.id === kid.id)?.featuredTitle ?? null;
                if (!title) return null;
                return onOpenProfile ? (
                  <button
                    type="button"
                    className="kid-title-chip"
                    onClick={() => onOpenProfile(kid.id)}
                  >
                    <Trophy size={14} aria-hidden="true" />
                    <span>{title}</span>
                  </button>
                ) : (
                  <span className="kid-title-chip">
                    <Trophy size={14} aria-hidden="true" />
                    <span>{title}</span>
                  </span>
                );
              })()}
            </div>
            <div className="kid-balance-actions">
              <IconButton
                kind="tertiary"
                size="lg"
                label="Add money"
                align="bottom"
                onClick={() => setAdjusting('add')}
              >
                <Add />
              </IconButton>
              <IconButton
                kind="tertiary"
                size="lg"
                label="Deduct money"
                align="bottom"
                onClick={() => setAdjusting('deduct')}
              >
                <Subtract />
              </IconButton>
              <IconButton
                kind="tertiary"
                size="lg"
                label="Gift Time Vault"
                align="bottom"
                onClick={() => setGifting(true)}
              >
                <Gift />
              </IconButton>
            </div>
          </div>
        )}
      </div>
      {gifting && !viewingAllKids && (
        <GiftTimeVaultModal
          kidId={kid.id}
          kidName={kid.displayName}
          onClose={() => setGifting(false)}
          onDone={(result) => {
            setGifting(false);
            setBatchNotice(
              `Gifted ${formatDollars(result.principalCents)} ${result.durationDays}-day Time Vault to ${kid.displayName}.`,
            );
            void load();
          }}
        />
      )}
      {adjusting && !viewingAllKids && (
        <AdjustMoneyModal
          kidId={kid.id}
          kidName={kid.displayName}
          direction={adjusting}
          onClose={() => setAdjusting(null)}
          onDone={() => {
            setAdjusting(null);
            void load();
          }}
        />
      )}
      {error && <InlineNotification kind="error" lowContrast hideCloseButton title={error} />}
      {batchNotice && (
        <InlineNotification
          className="offline-notice"
          kind="success"
          lowContrast
          title={batchNotice}
          onClose={() => {
            setBatchNotice(null);
            return false;
          }}
        />
      )}
      {duplicateGroups.length > 0 && (
        <InlineNotification
          kind="warning"
          lowContrast
          hideCloseButton
          className="duplicate-summary"
          title={
            duplicateGroups.length === 1
              ? '1 chore submitted more than once'
              : `${duplicateGroups.length} chores submitted more than once`
          }
          subtitle={duplicateGroups.map((g) => g.summaryText).join(' · ')}
        />
      )}
      {canFilterFlagged && (
        <ContentSwitcher
          className="review-filter"
          size="sm"
          selectedIndex={showFlaggedOnly ? 1 : 0}
          onChange={({ index }) => {
            setShowFlaggedOnly(index === 1);
            setSelectedKeys(new Set());
          }}
        >
          <Switch name="all" text={`All (${waiting.length})`} />
          <Switch name="flagged" text={`Flagged (${flaggedWaiting.length})`} />
        </ContentSwitcher>
      )}
      {visibleWaiting.length >= 2 && (
        <div className="review-batch-bar">
          {!selectMode ? (
            <>
              {unflaggedVisible.length >= 2 && (
                <Button
                  kind="primary"
                  size="sm"
                  renderIcon={CheckmarkOutline}
                  disabled={batchBusy}
                  onClick={() => setConfirmBatch(unflaggedVisible)}
                >
                  Approve all ({unflaggedVisible.length})
                </Button>
              )}
              <Button
                kind="ghost"
                size="sm"
                disabled={batchBusy}
                onClick={() => {
                  setSelectMode(true);
                  setSelectedKeys(new Set());
                }}
              >
                Select items
              </Button>
            </>
          ) : (
            <>
              <Checkbox
                id="review-select-all"
                labelText={
                  allVisibleSelected ? 'Clear all' : `Select all (${visibleWaiting.length})`
                }
                checked={allVisibleSelected}
                indeterminate={selectedWaiting.length > 0 && !allVisibleSelected}
                onChange={(_, { checked }) => {
                  setSelectedKeys(checked ? new Set(visibleWaiting.map((w) => w.key)) : new Set());
                }}
              />
              <div className="review-batch-actions">
                <Button
                  kind="primary"
                  size="sm"
                  renderIcon={CheckmarkOutline}
                  disabled={selectedWaiting.length === 0 || batchBusy}
                  onClick={() => setConfirmBatch(selectedWaiting)}
                >
                  Approve selected ({selectedWaiting.length})
                </Button>
                <Button
                  kind="ghost"
                  size="sm"
                  disabled={batchBusy}
                  onClick={() => {
                    setSelectMode(false);
                    setSelectedKeys(new Set());
                  }}
                >
                  Done
                </Button>
              </div>
            </>
          )}
        </div>
      )}
      {waiting.length === 0 ? (
        <p className="chore-empty">
          {viewingAllKids
            ? 'Nothing waiting across the household.'
            : `Nothing waiting for ${kid.displayName}.`}
        </p>
      ) : (
        <div className="card-list">
          {visibleWaiting.map((w) => (
            <HomeCard
              key={w.key}
              item={w.card}
              selectControl={
                selectMode ? (
                  <Checkbox
                    id={`select-${w.key}`}
                    labelText={`Select ${w.title} for ${w.kidName}`}
                    hideLabel
                    checked={selectedKeys.has(w.key)}
                    onChange={(_, { checked }) => {
                      setSelectedKeys((prev) => {
                        const next = new Set(prev);
                        if (checked) next.add(w.key);
                        else next.delete(w.key);
                        return next;
                      });
                    }}
                  />
                ) : undefined
              }
              actions={
                <>
                  <Card.Action>
                    <Button
                      kind="primary"
                      size="lg"
                      disabled={busy.has(w.key) || batchBusy}
                      onClick={() => void decide(w, 'approve', '')}
                    >
                      Approve
                    </Button>
                  </Card.Action>
                  {(w.kind === 'bonus' || w.kind === 'chore') && (
                    <Card.Action>
                      <Button
                        size="lg"
                        kind="ghost"
                        disabled={busy.has(w.key) || batchBusy}
                        onClick={() => {
                          setAdjustAmount((w.amountCents / 100).toFixed(2));
                          setAdjustNote('');
                          setAdjustApproving(w);
                        }}
                      >
                        Adjust
                      </Button>
                    </Card.Action>
                  )}
                  <Card.Action>
                    <Button
                      size="lg"
                      kind="tertiary"
                      disabled={busy.has(w.key) || batchBusy}
                      onClick={() => {
                        setNote('');
                        setRejecting(w);
                      }}
                    >
                      Reject
                    </Button>
                  </Card.Action>
                </>
              }
            />
          ))}
        </div>
      )}

      <Modal
        open={adjustApproving !== null}
        size="xs"
        modalHeading={
          adjustApproving?.kind === 'bonus' ? 'Adjust & approve bonus' : 'Adjust & approve chore'
        }
        primaryButtonText={
          adjustAmountValid && parsedAdjustCents !== null
            ? `Approve ${formatDollars(parsedAdjustCents)}`
            : 'Approve'
        }
        primaryButtonDisabled={!adjustAmountValid}
        secondaryButtonText="Cancel"
        onRequestClose={() => setAdjustApproving(null)}
        onRequestSubmit={() => {
          if (adjustApproving && adjustAmountValid && parsedAdjustCents !== null) {
            void decide(adjustApproving, 'approve', adjustNote, parsedAdjustCents);
            setAdjustApproving(null);
          }
        }}
      >
        {adjustApproving && (
          <div className="invest-modal-body">
            <p>
              {adjustApproving.kind === 'bonus'
                ? `${adjustApproving.kidName} requested ${formatDollars(adjustApproving.amountCents)}.`
                : `Standard pay for ${adjustApproving.title}: ${formatDollars(adjustApproving.amountCents)}.`}
            </p>
            {adjustApproving.card.kidComment && (
              <p className="chore-meta">
                {adjustApproving.kidName} wrote: &ldquo;{adjustApproving.card.kidComment}&rdquo;
              </p>
            )}
            {adjustSuggestedCents !== null && (
              <Button
                type="button"
                kind="tertiary"
                size="sm"
                onClick={() => setAdjustAmount((adjustSuggestedCents / 100).toFixed(2))}
              >
                Fix decimal to {formatDollars(adjustSuggestedCents)} ({adjustSuggestedCents}¢)
              </Button>
            )}
            <TextInput
              id="adjust-approve-amount"
              labelText="Approved amount ($)"
              inputMode="decimal"
              placeholder="0.00"
              value={adjustAmount}
              helperText={
                adjustAmountValid && parsedAdjustCents !== null
                  ? `Will pay ${parsedAdjustCents.toLocaleString()} ${parsedAdjustCents === 1 ? 'pt' : 'pts'} (${formatDollars(parsedAdjustCents)})`
                  : undefined
              }
              invalid={adjustAmount.trim() !== '' && !adjustAmountValid}
              invalidText={
                adjustMinCents === 0
                  ? 'Enter an amount from $0.00 to $1,000.00.'
                  : 'Enter an amount from $0.01 to $1,000.00.'
              }
              onChange={(e) => setAdjustAmount(e.target.value)}
            />
            <TextInput
              id="adjust-approve-note"
              labelText="Note for the kid (optional)"
              maxLength={500}
              value={adjustNote}
              onChange={(e) => setAdjustNote(e.target.value)}
            />
          </div>
        )}
      </Modal>

      <Modal
        open={confirmBatch !== null}
        size="sm"
        modalHeading={
          confirmBatch
            ? `Approve ${confirmBatch.length} ${confirmBatch.length === 1 ? 'item' : 'items'}?`
            : 'Batch approve'
        }
        primaryButtonText={
          batchBusy
            ? 'Approving...'
            : `Approve ${confirmBatch?.length ?? 0} ${confirmBatch?.length === 1 ? 'item' : 'items'}`
        }
        primaryButtonDisabled={batchBusy || !confirmBatch || confirmBatch.length === 0}
        secondaryButtonText="Cancel"
        onRequestClose={() => {
          if (!batchBusy) setConfirmBatch(null);
        }}
        onRequestSubmit={() => {
          if (confirmBatch) void runBatchApprove(confirmBatch);
        }}
      >
        {confirmBatch && (
          <div className="invest-modal-body">
            <p>{summarizeBatchItems(confirmBatch)}</p>
            {confirmBatch.some((w) => w.flagged) && (
              <InlineNotification
                kind="warning"
                lowContrast
                hideCloseButton
                title="Includes duplicate-flagged chore(s)"
                subtitle="Double-check that you meant to approve repeated submissions for the same day."
              />
            )}
            <p className="chore-meta">
              Each kid will receive one summary notification instead of separate alerts.
            </p>
          </div>
        )}
      </Modal>

      <Modal
        open={rejecting !== null}
        size="xs"
        modalHeading={
          rejecting?.kind === 'reward'
            ? 'Reject this reward?'
            : rejecting?.kind === 'transfer'
              ? 'Reject this transfer?'
              : rejecting?.kind === 'bonus'
                ? 'Reject this bonus request?'
                : 'Reject this chore?'
        }
        primaryButtonText="Reject"
        secondaryButtonText="Cancel"
        onRequestClose={() => setRejecting(null)}
        onRequestSubmit={() => {
          if (rejecting) void decide(rejecting, 'reject', note);
          setRejecting(null);
        }}
      >
        <p>
          {rejecting?.kind === 'reward'
            ? `${rejecting.kidName} is not charged for ${rejecting.title} and keeps the money.`
            : rejecting?.kind === 'transfer'
              ? `${rejecting.kidName} keeps the money and nothing is sent. The other kid is not told.`
              : rejecting?.kind === 'bonus'
                ? `${rejecting.kidName} is not paid for this bonus request.`
                : `${rejecting?.kidName} is not paid for ${rejecting?.title} and can try again.`}
        </p>
        <TextInput
          id="reject-note"
          labelText="Note for the kid (optional)"
          maxLength={500}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </Modal>
    </section>
  );
}
