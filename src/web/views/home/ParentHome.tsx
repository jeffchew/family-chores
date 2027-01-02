// The parent's Home (ADR 0016, 0017, 0019, 0021): one kid at a time (a switcher picks between kids,
// plus an "All" tab once two kids have something waiting), with their money and the chores, reward
// requests, transfers and bonus requests of theirs waiting for approval, oldest first. Each card
// shows the kid's comment and has Approve, Adjust (chores and bonuses) and Reject (Reject asks for
// an optional note). Approving a purchase can be refused when the kid no longer has the money; the
// request then stays waiting. Beside the balance, two icon buttons add or deduct money
// (AdjustMoneyModal, ADR 0020), and a third gifts the kid a Time Vault (GiftTimeVaultModal,
// ADR 0045). A kid's money transfer to the other kid and a kid's ad-hoc bonus
// request also wait here, under the sender (spec 5.9, ADR 0021). Several waiting items can be
// approved at once (#27).
// Each item is a preview Card (homeCards.tsx), like the chore and reward lists. The dialogs that
// collect a note or an amount are in ParentHomeModals.tsx.
// Run by: App.tsx, for a parent. The Worker scopes every read and write (GET /api/admin/home,
// POST /api/admin/submissions/:id/approve|reject, POST /api/admin/kids/:id/adjustments,
// POST /api/admin/transfers/:id/approve|reject, POST /api/admin/bonus-requests/:id/approve|reject,
// ADR 0022), so hiding things here is not the security.

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Button,
  Checkbox,
  ContentSwitcher,
  IconButton,
  InlineLoading,
  InlineNotification,
  Switch,
  preview__BigNumber as BigNumber,
} from '@carbon/react';
import { Add, CheckmarkOutline, Gift, Subtract, Trophy } from '@carbon/icons-react';
import {
  api,
  batchApproveReview,
  type BatchApproveItem,
  type HomeKid,
  type HouseholdProfileSummary,
} from '../../api';
import { Avatar } from '../../components/Avatar';
import { Card } from '../../components/Card';
import { buildDuplicateFlags } from '../../lib/duplicateChores';
import { formatDollars } from '../../lib/format';
import { usePolling } from '../../hooks/useStaleRefresh';
import { AdjustMoneyModal } from './AdjustMoneyModal';
import { GiftTimeVaultModal } from '../investments/GiftTimeVaultModal';
import { HomeCard } from '../../components/homeCards';
import { AdjustApproveModal, BatchApproveModal, RejectModal } from './ParentHomeModals';
import {
  ALL_KIDS_SELECTION,
  decisionErrorMessage,
  kidPendingCount,
  waitingBonus,
  waitingChore,
  waitingReward,
  waitingTransfer,
  type Waiting,
} from './parentHomeWaiting';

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
  // The item being rejected, in a dialog that waits for an optional note.
  const [rejecting, setRejecting] = useState<Waiting | null>(null);
  // The chore or bonus being approved with an adjusted amount (#27).
  const [adjustApproving, setAdjustApproving] = useState<Waiting | null>(null);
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
                        onClick={() => setAdjustApproving(w)}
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
                      onClick={() => setRejecting(w)}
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

      {adjustApproving && (
        <AdjustApproveModal
          item={adjustApproving}
          onClose={() => setAdjustApproving(null)}
          onApprove={(amountCents, note) => {
            void decide(adjustApproving, 'approve', note, amountCents);
            setAdjustApproving(null);
          }}
        />
      )}

      {confirmBatch && (
        <BatchApproveModal
          items={confirmBatch}
          busy={batchBusy}
          onClose={() => setConfirmBatch(null)}
          onApprove={() => void runBatchApprove(confirmBatch)}
        />
      )}

      {rejecting && (
        <RejectModal
          item={rejecting}
          onClose={() => setRejecting(null)}
          onReject={(note) => {
            void decide(rejecting, 'reject', note);
            setRejecting(null);
          }}
        />
      )}
    </section>
  );
}
