// "Shop" view, kids. Permanent. The rewards offered to a kid, with prices, and the Buy button.
// Why it exists: kids need to see what they can spend their money on and to ask for it (spec 5.7,
// ADR 0010, ADR 0019). Buying sends a request: the price is reserved at once so it cannot be spent
// twice, a parent approves or refuses it on Home, and the kid can Cancel while it waits.
// Since ADR 0022 a "Today" button and a date picker (like the Chores screen) let the kid look back
// up to 30 days and buy for a day up to 7 back, for something they bought and forgot to ask for.
// Each day shows its own waiting and bought tags and counts against that day's daily limit.
// Run by: App.tsx when the signed-in role is kid. The Worker scopes the list to the signed-in
// kid (GET /api/me/rewards), so one kid can never see a reward offered only to a sibling.
// Also run for a parent's "View as kid" preview (ADR 0007), with `preview` set. That reads the
// parent-only GET /api/admin/kids/:id/rewards and buys or cancels through the parent-only
// routes, which record who acted (ADR 0013, 0019). The parent still approves on Home.
// Each reward is a preview Card: icon, title and limit on top, tags in the body, buttons in the footer.
// Carbon Tabs split the list: Available (Buy), Pending (Cancel only), Received (read only).

import { Fragment, lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import {
  Button,
  InlineLoading,
  InlineNotification,
  Layer,
  preview__DatePicker as NextDatePicker,
  Modal,
  Tab,
  TabList,
  TabPanel,
  TabPanels,
  Tabs,
  Tag,
  TextArea,
} from '@carbon/react';
import { PiggyBank } from '@carbon/icons-react';
import {
  api,
  ApiError,
  getKidGoal,
  isDefiniteRefusal,
  type KidGoalPayload,
  type KidReward,
  type KidShopResponse,
} from '../api';
import { useAppRefresh } from '../useStaleRefresh';
import { useCalendarPendingMarks } from '../useCalendarPendingMarks';
import { Card } from '../Card';
import { hasRewardMedia, hasRewardPhoto, RewardMedia } from '../RewardMedia';
import { formatMaturityDateTime } from '../investments';
import { playSound } from '../sounds';
import { LazyViewErrorBoundary } from '../AppErrorBoundary';
import {
  formatDollars,
  formatLongDate,
  fromPickerDate,
  householdToday,
  toPickerDate,
} from '../format';

const BuyInvestmentModal = lazy(() =>
  import('./BuyInvestmentModal').then((m) => ({ default: m.BuyInvestmentModal })),
);
const GoalSetDialog = lazy(() =>
  import('./GoalSetDialog').then((m) => ({ default: m.GoalSetDialog })),
);

// The longest note a kid can add when asking to buy. Must match the Worker (500).
const COMMENT_MAX = 500;

// The most a reward can cost and still be a savings goal. Must match MAX_GOAL_CENTS in the Worker.
const MAX_GOAL_CENTS = 1_000_000;

// The tabs, in order. Available can be bought, Pending can only be cancelled, Received is read only.
type RewardTab = 'available' | 'pending' | 'received';
const REWARD_TABS: RewardTab[] = ['available', 'pending', 'received'];

// What a tab says when it has no rewards. Available has its own wording in the panel.
const EMPTY_TEXT: Record<RewardTab, string> = {
  available: 'Nothing left to buy for this day.',
  pending: 'Nothing is waiting for a parent.',
  received: 'No rewards received yet.',
};

// How far back the picker goes. Must match LOOKBACK_DAYS in the Worker (ADR 0012, ADR 0022).
const LOOKBACK_DAYS = 30;

// How far back a purchase can still be requested. Must match LATE_SEND_DAYS in the Worker (ADR 0022).
const LATE_SEND_DAYS = 7;

// The date is picked from the calendar, so the phone keyboard stays hidden (same as MyChores).
const NO_KEYBOARD = { inputMode: 'none' };

// Shown when the shop cannot be read. A successful reload clears this one, and no other message.
const LOAD_ERROR = 'Could not load the shop. Try again.';

// What to say when a purchase is refused. 409 codes come from requestRedemption on the Worker.
// `onToday` is false when the kid is buying for an earlier day.
function buyErrorMessage(e: unknown, onToday: boolean): string {
  if (e instanceof ApiError && e.code === 'insufficient') {
    return 'You do not have enough money for that right now.';
  }
  if (e instanceof ApiError && e.code === 'limit_reached') {
    return `You already bought that as many times as allowed ${onToday ? 'today' : 'on that day'}.`;
  }
  if (e instanceof ApiError && e.code === 'already_purchased') {
    return 'You already requested or bought this one-time reward.';
  }
  if (e instanceof ApiError && e.code === 'shop_closed') return 'The shop is closed right now.';
  if (e instanceof ApiError && e.status === 404) return 'That reward is no longer offered.';
  return 'Could not send that. Try again.';
}

// What to say when Cancel is refused. A parent may have decided it a moment ago.
function cancelErrorMessage(e: unknown): string {
  if (e instanceof ApiError && e.code === 'not_pending') {
    return 'A parent already decided that one, so it cannot be cancelled.';
  }
  return 'Could not cancel that. Try again.';
}

/**
 * The rewards on offer, A to Z, each with its price and a Buy button. When the parent has closed
 * the shop it says so instead of hiding the list, so kids can still see what they are saving for.
 * With `preview` (a parent looking at a kid) it shows that kid's shop under their name.
 * The caller should give it a `key` of the kid id so switching kids loads fresh data.
 */
export function Shop({
  preview,
  savingsCents = 0,
  onChanged,
}: {
  preview?: { id: number; displayName: string; avatarVersion: number | null };
  savingsCents?: number;
  onChanged?: () => void;
}) {
  const [shop, setShop] = useState<KidShopResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const pickerRef = useCalendarPendingMarks(shop?.pendingDates);
  // Bumped after a buy, cancel, or app-level refresh signal so the list reloads in place.
  const [reload, setReload] = useState(0);
  useAppRefresh(() => setReload((n) => n + 1));
  // Time Vault (CD) buy modal launched from the featured card on Available (ADR 0034).
  const [investingOpen, setInvestingOpen] = useState(false);
  const [vaultOpenedMsg, setVaultOpenedMsg] = useState<string | null>(null);
  // The kid's goal, read once so "Save for this" can hide while a goal is active (ADR 0041). A
  // failed read leaves it null, which simply hides the button. `savingFor` is the reward whose goal
  // dialog is open.
  const [goalData, setGoalData] = useState<KidGoalPayload | null>(null);
  const [savingFor, setSavingFor] = useState<KidReward | null>(null);
  const [goalSetMsg, setGoalSetMsg] = useState<string | null>(null);
  // The day being shown, in the household's time zone as the Worker works it out.
  // Keeping `null` for Today means leaving the app open past midnight ET rolls over automatically.
  const today = householdToday();
  const [pickedDay, setPickedDay] = useState<string | null>(null);
  const day = pickedDay ?? today;
  const isToday = pickedDay === null || pickedDay === today;
  // The open tab. Kept here so a reload after buying or cancelling does not jump back to the first.
  const [tab, setTab] = useState<RewardTab>('available');
  // A day older than a week can be looked at but not bought for (ADR 0022).
  const canBuyOnDay = day >= householdToday(-LATE_SEND_DAYS);
  // The day on screen, readable from the picker callback without making it change every render.
  const dayRef = useRef(day);
  useEffect(() => {
    dayRef.current = day;
  }, [day]);

  // Depend on the id, not the object, so a re-render with an equal preview does not refetch.
  const previewId = preview?.id;

  // Rewards being bought and requests being cancelled right now, so a double tap cannot send twice.
  const [buying, setBuying] = useState<ReadonlySet<number>>(new Set());
  const [cancelling, setCancelling] = useState<ReadonlySet<number>>(new Set());
  // One id per reward until its buy succeeds. A retry after a lost answer reuses it, so the Worker
  // applies it once (the clientId in spec section 6). A new tap after success makes a new id.
  const clientIds = useRef(new Map<number, string>());
  // The reward the kid is about to ask for, waiting for the optional note in the dialog, and the note.
  const [composing, setComposing] = useState<KidReward | null>(null);
  const [note, setNote] = useState('');

  useEffect(() => {
    const base = previewId ? `/api/admin/kids/${previewId}/rewards` : '/api/me/rewards';
    // Today needs no date. Only an earlier day is asked for by name.
    const path = isToday ? base : `${base}?date=${day}`;
    let cancelled = false;
    api<KidShopResponse>('GET', path)
      .then((data) => {
        if (!cancelled) {
          setShop(data);
          // Clear only an earlier load failure. A buy or cancel refusal must survive the reload
          // that follows it, or the kid never sees why it failed.
          setError((prev) => (prev === LOAD_ERROR ? null : prev));
        }
      })
      .catch(() => {
        if (!cancelled) setError(LOAD_ERROR);
      });
    return () => {
      cancelled = true;
    };
  }, [previewId, day, isToday, reload]);

  useEffect(() => {
    let cancelled = false;
    getKidGoal(previewId)
      .then((data) => {
        if (!cancelled) setGoalData(data);
      })
      .catch(() => {
        if (!cancelled) setGoalData(null);
      });
    return () => {
      cancelled = true;
    };
  }, [previewId, reload]);

  // The picker reports a Date at local midnight of the chosen day. Stable, because the picker
  // lists it as an effect dependency.
  const pick = useCallback((dates: Date[]) => {
    const chosen = dates[0];
    if (!chosen) return;
    const next = fromPickerDate(chosen);
    // The picker also reports its starting value when it appears. Nothing to do then.
    if (next === dayRef.current) return;
    // Any pending retry clientId belonged to the previous day, not the newly picked day.
    clientIds.current.clear();
    setShop(null);
    setError(null);
    setPickedDay(next === householdToday() ? null : next);
  }, []);

  const goToToday = () => {
    clientIds.current.clear();
    setShop(null);
    setError(null);
    setPickedDay(null);
  };

  // Asks a parent for one reward. The list reloads either way, so the money and the waiting tags
  // always match the Worker.
  const buy = (reward: KidReward, comment: string) => {
    const rewardId = reward.id;
    const clientId = clientIds.current.get(rewardId) ?? crypto.randomUUID();
    clientIds.current.set(rewardId, clientId);
    setBuying((prev) => new Set(prev).add(rewardId));
    setError(null);
    // A parent previewing a kid buys through the parent-only route, which records who acted.
    const url = previewId
      ? `/api/admin/kids/${previewId}/rewards/${rewardId}/request`
      : `/api/me/rewards/${rewardId}/request`;
    // An earlier day is sent by name. Today needs no date.
    api('POST', url, {
      clientId,
      comment: comment === '' ? undefined : comment,
      date: isToday ? undefined : day,
    })
      .then(() => {
        clientIds.current.delete(rewardId);
        // The parent picked this sound for the reward. It plays once the request is accepted.
        playSound(reward.sound);
      })
      .catch((e: unknown) => {
        // A 4xx refusal is final, so the next tap is a fresh attempt. A network failure or 5xx
        // keeps the id so retrying cannot apply twice if the Worker committed before failing.
        if (isDefiniteRefusal(e)) clientIds.current.delete(rewardId);
        setError(buyErrorMessage(e, isToday));
      })
      .finally(() => {
        setReload((n) => n + 1);
        setBuying((prev) => {
          const next = new Set(prev);
          next.delete(rewardId);
          return next;
        });
      });
  };

  // Takes back one purchase that still waits for a parent, which frees the held money.
  const cancel = (redemptionId: number, rewardId: number) => {
    setCancelling((prev) => new Set(prev).add(redemptionId));
    setError(null);
    const url = previewId
      ? `/api/admin/kids/${previewId}/redemptions/${redemptionId}/cancel`
      : `/api/me/redemptions/${redemptionId}/cancel`;
    api('POST', url)
      .then(() => {
        // If a prior buy committed before a 5xx and was just cancelled, forget its clientId so a
        // fresh Buy does not replay the cancelled row.
        clientIds.current.delete(rewardId);
      })
      .catch((e: unknown) => setError(cancelErrorMessage(e)))
      .finally(() => {
        setReload((n) => n + 1);
        setCancelling((prev) => {
          const next = new Set(prev);
          next.delete(redemptionId);
          return next;
        });
      });
  };

  const rewards = shop?.rewards ?? null;
  const shopEnabled = shop?.shopEnabled ?? true;
  const availableCents = shop?.availableCents ?? 0;
  const reservedCents = shop?.reservedCents ?? 0;
  const waiting = shop?.pending ?? [];
  const boughtCounts = new Map((shop?.bought ?? []).map((b) => [b.rewardId, b.count]));
  const boughtNotesByReward = new Map((shop?.bought ?? []).map((b) => [b.rewardId, b.notes]));

  // Which rewards belong on a tab. A reward with a limit above one can sit on more than one: one
  // bought (Received), one waiting (Pending), one still to buy (Available). A reward nobody asked
  // for stays on Available even when it cannot be bought (shop closed, too old a day), so the kid
  // can still see what they are saving for.
  const inTab = (r: KidReward, which: RewardTab): boolean => {
    const waitingCount = waiting.filter((w) => w.rewardId === r.id).length;
    const boughtCount = boughtCounts.get(r.id) ?? 0;
    const maxCount = r.oneTime ? 1 : r.dailyLimit;
    if (which === 'pending') return waitingCount > 0;
    if (which === 'received') return boughtCount > 0;
    return waitingCount + boughtCount < maxCount;
  };

  // One reward as a Card. Available has Buy, Pending only Cancel, Received no buttons.
  const card = (r: KidReward, which: RewardTab) => {
    // Oldest first, so Cancel takes back the oldest request for this reward.
    const mine = waiting.filter((w) => w.rewardId === r.id);
    const oldest = mine[0];
    const boughtCount = boughtCounts.get(r.id) ?? 0;
    const boughtNotes = boughtNotesByReward.get(r.id) ?? [];
    const maxCount = r.oneTime ? 1 : r.dailyLimit;
    // The Worker counts waiting and approved buys against the daily limit (or 1 across all time
    // for a one-time reward).
    const atLimit = mine.length + boughtCount >= maxCount;
    const tooPricey = r.priceCents > availableCents;
    const canBuy = which === 'available' && shopEnabled && !atLimit && canBuyOnDay;
    const canCancel = which === 'pending' && oldest !== undefined;
    // A reward the kid cannot afford yet can become a goal, if they have no active goal (ADR 0041).
    const canSaveFor =
      which === 'available' &&
      tooPricey &&
      goalData !== null &&
      goalData.goal === null &&
      r.priceCents <= MAX_GOAL_CENTS;
    const hasPhoto = hasRewardPhoto(r.imageVersion);
    const description = r.oneTime
      ? 'One-time purchase'
      : r.dailyLimit === 1
        ? 'Once a day'
        : `Up to ${r.dailyLimit} a day`;
    const bodyContent = (
      <Card.Body>
        <div className="card-meta">
          <Tag size="sm" type="green" className="chore-price">
            {formatDollars(r.priceCents)}
          </Tag>
          {r.oneTime && (
            <Tag size="sm" type="purple">
              One-time
            </Tag>
          )}
          {mine.length > 0 && (
            <Tag size="sm" type="blue">
              {!r.oneTime && r.dailyLimit > 1
                ? `Awaiting approval x${mine.length}`
                : 'Awaiting approval'}
            </Tag>
          )}
          {boughtCount > 0 && (
            <Tag size="sm" type="green">
              {r.oneTime ? 'Purchased' : r.dailyLimit > 1 ? `Bought x${boughtCount}` : 'Bought'}
            </Tag>
          )}
        </div>
        {/* Notes: the kid's on each waiting request, and both sides' on each received one. */}
        {which === 'pending' &&
          mine.map(
            (w) =>
              w.kidComment && (
                <div key={w.id} className="card-text chore-note">
                  Your note: {w.kidComment}
                </div>
              ),
          )}
        {which === 'received' &&
          boughtNotes.map((n, i) => (
            <Fragment key={i}>
              {n.kidComment && (
                <div className="card-text chore-note">Your note: {n.kidComment}</div>
              )}
              {n.reviewComment && (
                <div className="card-text chore-note">Parent comments: {n.reviewComment}</div>
              )}
            </Fragment>
          ))}
        {r.description && <div className="card-text">{r.description}</div>}
        {canBuy && tooPricey && <div className="card-text chore-meta">Not enough money yet.</div>}
      </Card.Body>
    );
    return (
      <Card key={r.id}>
        {hasPhoto ? (
          <div className="reward-card-media-layout">
            <div className="reward-card-photo-col">
              <RewardMedia rewardId={r.id} icon={r.icon} imageVersion={r.imageVersion} size="xl" />
            </div>
            <div className="reward-card-content-col">
              <Card.Header>
                <Card.Title description={description}>{r.title}</Card.Title>
              </Card.Header>
              {bodyContent}
            </div>
          </div>
        ) : (
          <>
            <Card.Header>
              <Card.Title
                titleMedia={
                  hasRewardMedia(r.icon, r.imageVersion) ? (
                    <RewardMedia rewardId={r.id} icon={r.icon} imageVersion={r.imageVersion} />
                  ) : undefined
                }
                description={description}
              >
                {r.title}
              </Card.Title>
            </Card.Header>
            {bodyContent}
          </>
        )}
        {(canBuy || canCancel || canSaveFor) && (
          <Card.Footer>
            {canBuy && (
              <Card.Action>
                <Button
                  kind="primary"
                  size="lg"
                  disabled={tooPricey || buying.has(r.id)}
                  onClick={() => {
                    setNote('');
                    setComposing(r);
                  }}
                >
                  Buy
                </Button>
              </Card.Action>
            )}
            {canSaveFor && (
              <Card.Action>
                <Button kind="tertiary" size="md" onClick={() => setSavingFor(r)}>
                  Save for this
                </Button>
              </Card.Action>
            )}
            {canCancel && (
              <Card.Action>
                <Button
                  kind="ghost"
                  size="lg"
                  disabled={cancelling.has(oldest.id)}
                  onClick={() => cancel(oldest.id, r.id)}
                >
                  Cancel
                </Button>
              </Card.Action>
            )}
          </Card.Footer>
        )}
      </Card>
    );
  };

  // Time Vaults can be funded from either Spendable or Savings ($5.00 minimum in either bucket).
  const canInvest = Math.max(availableCents, savingsCents) >= 500;
  // Featured Time Vault (CD) card on Available so saving sits right beside spending (ADR 0034).
  // Always available even when the parent has closed the shop, with instant buy (no approval).
  const timeVaultCard = (
    <Card key="time-vault-cd" className="invest-featured-card">
      <Card.Header>
        <Card.Title
          titleMedia={
            <span className="icon-badge" aria-hidden="true">
              <PiggyBank size={20} />
            </span>
          }
          description="Guaranteed bonus at maturity · Always open"
        >
          Time Vault (CD)
        </Card.Title>
      </Card.Header>
      <Card.Body>
        <div className="card-meta">
          <Tag size="sm" type="teal">
            $5 · $10 · $20 · $50
          </Tag>
          <Tag size="sm" type="green">
            +4% to +35% bonus
          </Tag>
        </div>
        <div className="card-text">
          Lock money for 14, 30, or 90 days to grow your balance. Track countdowns and redeem on the
          Investments tab.
        </div>
        {!canInvest && (
          <div className="card-text chore-meta">Save up to $5.00 to open a Time Vault.</div>
        )}
      </Card.Body>
      <Card.Footer>
        <Card.Action>
          <Button
            kind="primary"
            size="lg"
            disabled={!canInvest}
            onClick={() => setInvestingOpen(true)}
          >
            Invest now
          </Button>
        </Card.Action>
      </Card.Footer>
    </Card>
  );

  // The cards of one tab, or a line saying why there are none.
  const panel = (which: RewardTab) => {
    const shown = (rewards ?? []).filter((r) => inTab(r, which));
    if (which === 'available') {
      return (
        <div className="card-list">
          {timeVaultCard}
          {shown.map((r) => card(r, which))}
          {shown.length === 0 && (
            <p className="chore-empty">
              {rewards?.length === 0 ? 'No rewards yet. Check back later.' : EMPTY_TEXT.available}
            </p>
          )}
        </div>
      );
    }
    if (shown.length === 0) {
      return <p className="chore-empty">{EMPTY_TEXT[which]}</p>;
    }
    return <div className="card-list">{shown.map((r) => card(r, which))}</div>;
  };

  return (
    <section>
      <div ref={pickerRef} className="day-nav">
        <Button kind="tertiary" size="md" disabled={isToday} onClick={goToToday}>
          Today
        </Button>
        {/* Keyed by the day so the Today button can move the picker back to today. */}
        <NextDatePicker.DatePicker
          key={day}
          className="day-nav-picker"
          datePickerType="single"
          dateFormat="m/d/Y"
          allowInput={false}
          minDate={toPickerDate(householdToday(-LOOKBACK_DAYS))}
          maxDate={toPickerDate(today)}
          onChange={pick}
        >
          <NextDatePicker.DatePickerInput
            id="shop-day"
            labelText="Date"
            hideLabel
            value={toPickerDate(day)}
            placeholder="mm/dd/yyyy"
            {...NO_KEYBOARD}
          />
        </NextDatePicker.DatePicker>
      </div>
      {!isToday && (
        <p className="chore-meta">
          {formatLongDate(day)}.{' '}
          {canBuyOnDay
            ? `Bought something and forgot to ask? You can still ask for it, up to ${LATE_SEND_DAYS} days back.`
            : `Days more than ${LATE_SEND_DAYS} days back can only be looked at.`}
        </p>
      )}
      {error && <InlineNotification kind="error" lowContrast hideCloseButton title={error} />}
      {vaultOpenedMsg && (
        <InlineNotification
          className="offline-notice"
          kind="success"
          lowContrast
          title={vaultOpenedMsg}
          subtitle="Track its live countdown on the Investments tab."
          onClose={() => {
            setVaultOpenedMsg(null);
            return false;
          }}
        />
      )}
      {goalSetMsg && (
        <InlineNotification
          className="offline-notice"
          kind="success"
          lowContrast
          title={goalSetMsg}
          subtitle="Track it on the Goal tab of Investments."
          onClose={() => {
            setGoalSetMsg(null);
            return false;
          }}
        />
      )}
      {rewards === null && !error && <InlineLoading description="Loading shop" />}
      {rewards && !shopEnabled && (
        <InlineNotification
          kind="info"
          lowContrast
          hideCloseButton
          title="The shop is closed right now"
          subtitle="You can still open a Time Vault to grow your balance."
        />
      )}
      {rewards && reservedCents > 0 && (
        <p className="chore-meta">
          You can spend {formatDollars(availableCents)} now. The rest is held for purchases and
          transfers waiting for a parent.
        </p>
      )}
      {rewards && (
        <Tabs
          selectedIndex={REWARD_TABS.indexOf(tab)}
          onChange={({ selectedIndex }) => setTab(REWARD_TABS[selectedIndex] ?? tab)}
        >
          <TabList aria-label="Reward lists" contained>
            <Tab>Available</Tab>
            <Tab>Pending</Tab>
            <Tab>Received</Tab>
          </TabList>
          {/* Only the open tab is built. The Layer lifts the Cards one step so they stand out from
              the contained panel behind them. */}
          <TabPanels>
            {REWARD_TABS.map((which) => (
              <TabPanel key={which}>
                {tab === which ? <Layer>{panel(which)}</Layer> : null}
              </TabPanel>
            ))}
          </TabPanels>
        </Tabs>
      )}

      {investingOpen && (
        <LazyViewErrorBoundary
          title="Could not open Time Vault dialog."
          offlineTitle="Opening a Time Vault needs a connection."
          backLabel="Close"
          onBack={() => setInvestingOpen(false)}
          overlay
          overlayLabel="Open a Time Vault"
        >
          <Suspense fallback={<InlineLoading description="Loading Time Vault dialog" />}>
            <BuyInvestmentModal
              availableCents={availableCents}
              savingsCents={savingsCents}
              preview={preview}
              onClose={() => setInvestingOpen(false)}
              onDone={(res) => {
                setInvestingOpen(false);
                setVaultOpenedMsg(
                  `Opened a ${formatDollars(res.principalCents)} Time Vault — matures ${formatMaturityDateTime(res.maturesAt)} for ${formatDollars(res.maturityCents)}.`,
                );
                setReload((n) => n + 1);
                onChanged?.();
              }}
            />
          </Suspense>
        </LazyViewErrorBoundary>
      )}

      {savingFor && goalData && (
        <LazyViewErrorBoundary
          title="Could not open goal dialog."
          offlineTitle="Setting a goal needs a connection."
          backLabel="Close"
          onBack={() => setSavingFor(null)}
          overlay
          overlayLabel="Set a savings goal"
        >
          <Suspense fallback={<InlineLoading description="Loading goal dialog" />}>
            <GoalSetDialog
              initialRewardId={savingFor.id}
              countedCents={goalData.countedCents}
              preview={preview}
              plannerInputs={goalData.plannerInputs ?? undefined}
              onClose={() => setSavingFor(null)}
              onDone={() => {
                setSavingFor(null);
                setGoalSetMsg(`Goal set: saving for ${savingFor.title}.`);
                setReload((n) => n + 1);
                onChanged?.();
              }}
            />
          </Suspense>
        </LazyViewErrorBoundary>
      )}

      <Modal
        open={composing !== null}
        size="xs"
        modalHeading={
          composing ? `Buy "${composing.title}" for ${formatDollars(composing.priceCents)}?` : ''
        }
        primaryButtonText="Send request"
        secondaryButtonText="Cancel"
        onRequestClose={() => setComposing(null)}
        onRequestSubmit={() => {
          if (composing) buy(composing, note.trim());
          setComposing(null);
        }}
      >
        <TextArea
          id="reward-note"
          labelText="Add a note (optional)"
          helperText={
            preview
              ? `Requested for ${preview.displayName}. The price is held until a parent decides.`
              : 'The price is held until a parent decides.'
          }
          maxCount={COMMENT_MAX}
          enableCounter
          rows={3}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </Modal>
    </section>
  );
}
