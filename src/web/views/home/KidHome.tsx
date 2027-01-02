// The kid's Home history (ADR 0016, 0018, 0019, 0020, 0021): chores, reward purchases, transfers
// and bonus requests waiting for a parent first, then the ones a parent approved or turned down in
// the last 30 days (with the parent's note), newest first. Money a parent added or took away shows
// in the same list. The list is paged in the browser with the Carbon Pagination component. A
// refusal goes away when the kid sends the chore again. A parent previewing a kid sees exactly the
// same list. A kid's transfer shows as "Sent to" or "Received from" the other kid's name, and the
// sender can cancel it, or a bonus request, while it waits.
// Each item is a preview Card (homeCards.tsx), like the chore and reward lists.
// Run by: KidScreens.tsx, for a kid and for a parent's "View as kid" preview. The Worker scopes
// every read and write (GET /api/me/home, GET /api/admin/kids/:id/home,
// POST /api/me/transfers/:id/cancel, POST /api/me/bonus-requests/:id/cancel, and in a preview the
// /api/admin/kids/:id/... twins, ADR 0022), so hiding things here is not the security.

import { useEffect, useState } from 'react';
import { Button, InlineLoading, InlineNotification, Pagination } from '@carbon/react';
import {
  api,
  ApiError,
  type HomeAdjustment,
  type HomeBonusRequest,
  type HomeGiftedVault,
  type HomeItem,
  type HomePurchase,
  type HomeTransfer,
} from '../../api';
import { Card } from '../../components/Card';
import { usePolling } from '../../hooks/useStaleRefresh';
import {
  adjustmentCard,
  bonusRequestCard,
  choreCard,
  HomeCard,
  purchaseCard,
  transferCard,
  type HomeCardData,
} from '../../components/homeCards';
import { KidHomeGiftBanner } from './KidHomeGiftBanner';
import { KidHomeGoalCard } from './KidHomeGoalCard';
import { KidHomeHabitsBanner } from './KidHomeHabitsBanner';
import { KidHomeInterestTile } from './KidHomeInterestTile';
import type { PreviewKid } from '../../hooks/useActiveKids';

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
