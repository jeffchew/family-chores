// "My chores" view, kids. Permanent. The list of chores a kid can do on a given day.
// Why it exists: kids need to see what they have to do and what each chore pays, to tell a parent
// "I did it" (spec 5.5), and to look back at recent days (ADR 0012). Since ADR 0014 the kid can
// also complete a chore they forgot on an earlier day (up to 30 days back), add an optional note
// when sending, send a repeatable chore again while tries are left, and Undo a send that a parent
// has not decided yet. A parent previewing a kid gets the same buttons (ADR 0013): they send or
// undo for that kid, and the parent still approves on Home.
// With no signal, a kid's own "I did it" is saved on the device and sent when the connection is
// back (spec section 6, ADR 0023). The card shows "Waiting to send" meanwhile. A parent's preview
// send never waits: it moves nothing until a parent approves, but it is not the kid's own tap.
// Run by: App.tsx when the signed-in role is kid. The Worker scopes the list to the signed-in
// kid (GET /api/me/chores), so one kid can never see a sibling's chores.
// Also run for a parent's "View as kid" preview (ADR 0007), with `preview` set. That reads the
// parent-only GET /api/admin/kids/:id/chores instead. Everything except sending and undoing is read only.
// A search box under the date row filters the list by title (kids asked for it, like the parents' list).
// Each chore is a preview Card: icon, title and due date on top, tags in the body, buttons in the footer.
// Carbon Tabs split the list: Available (send), Pending (Undo chores or Cancel bonus requests),
// Completed (read only).

import { useEffect, useRef, useState } from 'react';
import {
  Button,
  InlineLoading,
  InlineNotification,
  Layer,
  Search,
  SelectableTag,
  Tab,
  TabList,
  TabPanel,
  TabPanels,
  Tabs,
  Tag,
} from '@carbon/react';
import {
  api,
  ApiError,
  getKidAchievements,
  type HomeBonusRequest,
  isDefiniteRefusal,
  isNetworkError,
  SUBMIT_TIMEOUT_MS,
  type KidChore,
  type KidChoresResponse,
  type KidMonthlyHabitView,
  type KidWeeklyHabitView,
} from '../../api';
import { useClientIds } from '../../hooks/useClientIds';
import type { QueuedSubmit } from '../../offline/offlineQueue';
import {
  onQueueSynced,
  queueSubmit,
  takeRefusals,
  waitingSubmits,
} from '../../offline/offlineSync';
import { usePolling } from '../../hooks/useStaleRefresh';
import { Card } from '../../components/Card';
import { choreCategoryMeta } from '../../lib/categories';
import { bonusRequestCard, HomeCard } from '../../components/homeCards';
import { iconBadge } from '../../components/IconBadge';
import { formatDate, formatDollars, formatTierPriceRange, householdToday } from '../../lib/format';
import { ComposeNoteModal } from '../../components/ComposeNoteModal';
import { DayNavigator, LATE_SEND_DAYS } from '../../components/DayNavigator';

// What a past chore's status is called on screen.
const STATUS_LABEL = { open: 'Open', done: 'Done', expired: 'Missed' } as const;
const STATUS_TAG = { open: 'gray', done: 'green', expired: 'red' } as const;

// Shown when the list cannot be read. Named so a good read can clear this message and no other.
const LOAD_ERROR = 'Could not load the chores. Try again.';

// The tabs, in order. Available can be sent, Pending can only be undone, Completed is read only.
type ChoreTab = 'available' | 'pending' | 'completed';
const CHORE_TABS: ChoreTab[] = ['available', 'pending', 'completed'];

// What a tab says when it has no chores. `isToday` picks the wording for Available.
const EMPTY_TEXT: Record<ChoreTab, (isToday: boolean) => string> = {
  available: (isToday) =>
    isToday ? 'No chores right now. Check back later.' : 'No chores on this day.',
  pending: () => 'Nothing is waiting for a parent.',
  completed: () => 'No completed chores yet.',
};

// "Awaiting approval", or "Awaiting approval x2" when a chore that can be done more than once has
// several waiting (ADR 0014). A chore with one try never shows the count.
function countLabel(label: string, count: number, max: number): string {
  return max > 1 ? `${label} x${count}` : label;
}

// What to say when "I did it" is refused. Error codes come from submitChore on the Worker.
function submitErrorMessage(e: unknown): string {
  if (e instanceof ApiError && e.code === 'cap_reached') {
    return 'You have already sent this chore as many times as allowed today.';
  }
  if (e instanceof ApiError && e.code === 'not_open') return 'This chore can no longer be sent.';
  if (e instanceof ApiError && e.code === 'note_required') {
    return 'This chore requires a note before you can send it.';
  }
  if (e instanceof ApiError && (e.code === 'tier_required' || e.code === 'invalid_tier')) {
    return 'Pick one of the current size options for this chore.';
  }
  return 'Could not send that. Try again.';
}

// What to say when Undo is refused. A parent may have decided it a moment ago.
function undoErrorMessage(e: unknown): string {
  if (e instanceof ApiError && e.code === 'not_pending') {
    return 'A parent already decided that one, so it cannot be undone.';
  }
  return 'Could not undo that. Try again.';
}

// The dialog for sending one chore: the size to pick when the chore has sizes, then the note. The
// size lives in here with the note, so picking one does not re-render the list behind it.
function SendChoreModal({
  chore,
  preview,
  onClose,
  onSend,
}: {
  chore: KidChore;
  preview?: { displayName: string };
  onClose: () => void;
  onSend: (note: string, tierLabel: string | null) => void;
}) {
  const [selectedTier, setSelectedTier] = useState<string | null>(null);
  const tiers = chore.tiers && chore.tiers.length >= 2 ? chore.tiers : null;
  return (
    <ComposeNoteModal
      heading={`Send "${chore.title}" for approval?`}
      submitText="Send"
      noteInputId="chore-note"
      noteRequired={chore.requireNote}
      blocked={tiers !== null && !selectedTier}
      helperText={
        [
          chore.requireNote ? 'Write a short note so a parent knows what you did.' : null,
          preview ? `Sent for ${preview.displayName}.` : null,
        ]
          .filter(Boolean)
          .join(' ') || undefined
      }
      onClose={onClose}
      onSubmit={(note) => onSend(note, selectedTier)}
    >
      {tiers && (
        <fieldset className="chip-group">
          <legend className="cds--label">Pick a size (required)</legend>
          <div className="chip-row">
            {tiers.map((tier) => (
              <SelectableTag
                key={tier.label}
                text={`${tier.label} · ${formatDollars(tier.valueCents)}`}
                selected={selectedTier === tier.label}
                onChange={(on: boolean) => setSelectedTier(on ? tier.label : null)}
              />
            ))}
          </div>
        </fieldset>
      )}
    </ComposeNoteModal>
  );
}

/**
 * Chores for one day, sorted A to Z, each with its value and how many tries are left.
 * Starts on today. A "Today" button and a date picker move to earlier days (never future ones).
 * With `preview` (a parent looking at a kid) it shows that kid's list under their name.
 * The caller should give it a `key` of the kid id so switching kids loads fresh data.
 */
export function MyChores({
  preview,
  kidName,
  refresh = 0,
  onBonusCancelled,
}: {
  preview?: { id: number; displayName: string };
  /** The kid's display name, which labels their comment on a waiting bonus request. */
  kidName?: string;
  /** Changes when the screen above wants the list read again (after Request bonus). */
  refresh?: number;
  /** Called after a waiting bonus request is cancelled, so the screen above can clear its banner. */
  onBonusCancelled?: () => void;
}) {
  const [chores, setChores] = useState<KidChore[] | null>(null);
  // Bonus requests still waiting for a parent. They are not tied to a day, so they show on the
  // Pending tab whichever day is picked.
  const [pendingBonuses, setPendingBonuses] = useState<HomeBonusRequest[]>([]);
  // Bonus requests with a cancel in flight, so a double tap cannot send twice.
  const [cancellingBonus, setCancellingBonus] = useState<ReadonlySet<number>>(new Set());
  const [pendingDates, setPendingDates] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  // The day being shown. Today is worked out in the household's time zone, as the Worker does.
  // Keeping `null` for Today means leaving the app open past midnight ET rolls over automatically.
  const today = householdToday();
  const [pickedDay, setPickedDay] = useState<string | null>(null);
  const day = pickedDay ?? today;
  // What the kid typed in the search box. Filters the list on this screen only.
  const [query, setQuery] = useState('');
  // The open tab. Kept here so a reload after sending or undoing does not jump back to the first.
  const [tab, setTab] = useState<ChoreTab>('available');
  const isToday = pickedDay === null || pickedDay === today;
  // A day older than a week can be looked at but not completed (ADR 0014).
  const canSendLate = day >= householdToday(-LATE_SEND_DAYS);

  // Depend on the id, not the object, so a re-render with an equal preview does not refetch.
  const previewId = preview?.id;

  // Weekly & monthly streak progress keyed by chore title for inline pills on tracked chores.
  const [habitsByTitle, setHabitsByTitle] = useState<Map<string, KidWeeklyHabitView>>(
    () => new Map(),
  );
  const [monthlyHabitsByTitle, setMonthlyHabitsByTitle] = useState<
    Map<string, KidMonthlyHabitView>
  >(() => new Map());
  useEffect(() => {
    let cancelled = false;
    getKidAchievements(previewId)
      .then((summary) => {
        if (!cancelled) {
          setHabitsByTitle(new Map(summary.habits.map((h) => [h.choreTitle, h])));
          setMonthlyHabitsByTitle(
            new Map((summary.monthlyHabits ?? []).map((mh) => [mh.choreTitle, mh])),
          );
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [previewId]);

  // Chores being sent right now, so a double tap cannot send twice from this screen.
  const [sending, setSending] = useState<ReadonlySet<number>>(new Set());
  // One id per chore until its send succeeds. A retry after a lost answer reuses it, so the Worker
  // applies it once (the clientId in spec section 6). A new tap after success makes a new id.
  const clientIds = useClientIds();
  // Bumped after a send so the list reloads and shows the new state.
  const [reload, setReload] = useState(0);
  // Bumped for background polls and post-cancel refreshes so a failed quiet read leaves the list
  // on screen without masking foreground errors (such as a day switch racing with a poll).
  const [quietReload, setQuietReload] = useState(0);
  const prevForeground = useRef({ previewId, day, isToday, reload, refresh });
  // Taps saved on this device that have not reached the Worker yet. Never used in a preview.
  const [waiting, setWaiting] = useState<QueuedSubmit[]>([]);
  // What the Worker would not record when saved taps were replayed. The kid dismisses each one.
  const [refusals, setRefusals] = useState<string[]>([]);

  // Reads the saved taps again whenever the list reloads, so a tap just saved shows "Waiting to
  // send" and one just sent stops showing it.
  useEffect(() => {
    if (previewId) return;
    let cancelled = false;
    void waitingSubmits().then((list) => {
      if (!cancelled) setWaiting(list);
    });
    return () => {
      cancelled = true;
    };
  }, [previewId, reload]);

  // After saved taps are replayed (when the connection returns), report what was refused and
  // reload the list. A replay that finished before this screen opened left its refusals waiting.
  useEffect(() => {
    if (previewId) return;
    const collect = () => {
      const found = takeRefusals();
      if (found.length > 0) setRefusals((prev) => [...prev, ...found]);
    };
    collect();
    return onQueueSynced(() => {
      collect();
      setReload((n) => n + 1);
    });
  }, [previewId]);

  useEffect(() => {
    const fgChanged =
      prevForeground.current.previewId !== previewId ||
      prevForeground.current.day !== day ||
      prevForeground.current.isToday !== isToday ||
      prevForeground.current.reload !== reload ||
      prevForeground.current.refresh !== refresh;
    prevForeground.current = { previewId, day, isToday, reload, refresh };
    const isQuiet = !fgChanged && quietReload > 0;
    const base = previewId ? `/api/admin/kids/${previewId}/chores` : '/api/me/chores';
    // Today needs no date. Only an earlier day is asked for by name.
    const path = isToday ? base : `${base}?date=${day}`;
    let cancelled = false;
    api<KidChoresResponse>('GET', path)
      .then((data) => {
        if (!cancelled) {
          setChores(data.chores);
          setPendingBonuses(
            (data.pendingBonusRequests ?? []).filter((b) => b.status === 'pending'),
          );
          // Clear only an earlier load failure. A send or undo refusal must survive the reload
          // that follows it, or the kid never sees why it failed.
          setError((prev) => (prev === LOAD_ERROR ? null : prev));
          if (data.pendingDates) setPendingDates(data.pendingDates);
        }
      })
      .catch(() => {
        // A failed background read leaves the list on screen without an error over it.
        if (!cancelled && !isQuiet) setError(LOAD_ERROR);
      });
    // A quick second pick must not be overwritten by the slower first answer.
    return () => {
      cancelled = true;
    };
  }, [previewId, day, isToday, reload, quietReload, refresh]);

  // Reads the list again now and then, so a parent's decision shows up without a refresh.
  usePolling(() => {
    setQuietReload((n) => n + 1);
  });

  // Shows another day, or Today for null, from a blank list.
  const showDay = (next: string | null) => {
    setChores(null);
    setError(null);
    setPickedDay(next);
  };

  // The chore the kid is about to send, waiting for the optional/required note and optional size
  // tier in the dialog.
  const [composing, setComposing] = useState<KidChore | null>(null);
  // Submissions being taken back right now, so a double tap on Undo cannot send twice.
  const [undoing, setUndoing] = useState<ReadonlySet<number>>(new Set());

  // Tells a parent this chore is done. The list reloads so the card shows "Awaiting approval".
  const send = (choreId: number, comment: string, tierLabel: string | null) => {
    const clientId = clientIds.get(choreId);
    setSending((prev) => new Set(prev).add(choreId));
    setError(null);
    // A parent previewing a kid sends it through the parent-only route, which records who acted.
    const url = previewId
      ? `/api/admin/kids/${previewId}/chores/${choreId}/submit`
      : `/api/me/chores/${choreId}/submit`;
    // A kid's own submit is idempotent (clientId) and can queue offline, so cap how long it waits
    // on a blackholed connection instead of hanging indefinitely.
    api(
      'POST',
      url,
      {
        clientId,
        comment: comment === '' ? undefined : comment,
        tierLabel: tierLabel ?? undefined,
      },
      previewId ? undefined : { timeoutMs: SUBMIT_TIMEOUT_MS },
    )
      .then(() => {
        clientIds.forget(choreId);
        setReload((n) => n + 1);
      })
      .catch(async (e: unknown) => {
        // No signal or timed out on the kid's own tap: save it with its id and send it when back
        // online. Because the same clientId is reused, queueing is safe even if the Worker
        // committed before timing out. The parent preview path is never saved. If saving fails
        // too, say so as usual.
        const title = chores?.find((c) => c.id === choreId)?.title ?? 'That chore';
        if (
          !previewId &&
          isNetworkError(e) &&
          (await queueSubmit({
            choreId,
            title,
            clientId,
            comment: comment === '' ? null : comment,
            tierLabel: tierLabel ?? null,
            queuedAt: Date.now(),
          }))
        ) {
          // The saved entry owns the id now. A new tap after it is sent is a new attempt.
          clientIds.forget(choreId);
          setReload((n) => n + 1);
          return;
        }
        // A 4xx refusal is final, so the next tap is a fresh attempt. A network failure or 5xx
        // keeps the id so retrying cannot apply twice if the Worker committed before failing.
        if (isDefiniteRefusal(e)) clientIds.forget(choreId);
        setError(submitErrorMessage(e));
        setReload((n) => n + 1);
      })
      .finally(() => {
        setSending((prev) => {
          const next = new Set(prev);
          next.delete(choreId);
          return next;
        });
      });
  };

  // Takes back the newest chore still waiting for review (ADR 0014). The list reloads either way,
  // so a chore a parent decided in the meantime shows its real state.
  const undo = (submissionId: number, choreId: number) => {
    setUndoing((prev) => new Set(prev).add(submissionId));
    setError(null);
    const url = previewId
      ? `/api/admin/kids/${previewId}/submissions/${submissionId}/withdraw`
      : `/api/me/submissions/${submissionId}/withdraw`;
    api('POST', url)
      .then(() => {
        // If a prior submit committed before a 5xx and was just undone, forget its clientId so a
        // fresh "I did it" does not replay the withdrawn row.
        clientIds.forget(choreId);
      })
      .catch((e: unknown) => setError(undoErrorMessage(e)))
      .finally(() => {
        setReload((n) => n + 1);
        setUndoing((prev) => {
          const next = new Set(prev);
          next.delete(submissionId);
          return next;
        });
      });
  };

  // Takes back one waiting bonus request. A refusal (a parent decided it first) also reloads, so the
  // tab shows what is true now. A parent previewing the kid cancels through the parent-only twin.
  const cancelBonus = (bonusId: number) => {
    setCancellingBonus((prev) => new Set(prev).add(bonusId));
    setError(null);
    const url = previewId
      ? `/api/admin/kids/${previewId}/bonus-requests/${bonusId}/cancel`
      : `/api/me/bonus-requests/${bonusId}/cancel`;
    api('POST', url)
      .then(() => {
        // Remove right away so a failed follow-up read cannot leave a cancelled card stuck.
        setPendingBonuses((prev) => prev.filter((b) => b.id !== bonusId));
        onBonusCancelled?.();
      })
      .catch((e: unknown) =>
        setError(
          e instanceof ApiError && e.code === 'not_pending'
            ? 'A parent already decided that one, so it cannot be cancelled.'
            : 'Could not cancel that. Try again.',
        ),
      )
      .finally(() => {
        // Keep the cancel outcome on screen even if the follow-up read fails (for example offline).
        setQuietReload((n) => n + 1);
        setCancellingBonus((prev) => {
          const next = new Set(prev);
          next.delete(bonusId);
          return next;
        });
      });
  };

  // The chores whose title contains what the kid typed, sorted A to Z ignoring case (same as the
  // parent list). Sorted here, not in the Worker, so the API order stays unchanged.
  const needle = query.trim().toLowerCase();
  const matching = (chores ?? [])
    .filter((c) => c.title.toLowerCase().includes(needle))
    .sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }));

  // How many saved taps a chore has on this device. They count against its tries, so a kid cannot
  // pile up more saved taps than the Worker would accept.
  const savedFor = (c: KidChore) => waiting.filter((w) => w.choreId === c.id).length;

  // Which chores belong on a tab. A chore with several tries can sit on more than one: one try
  // approved (Completed), one waiting (Pending), one left (Available). A chore nobody has tried
  // stays on Available even when it is missed or too old to send, so it can still be looked at.
  const inTab = (c: KidChore, which: ChoreTab): boolean => {
    const saved = savedFor(c);
    if (which === 'pending') return c.pending > 0 || saved > 0;
    if (which === 'completed') return c.approved > 0;
    return c.remaining - saved > 0;
  };

  // One chore as a Card. Available has the send button, Pending only Undo, Completed no buttons.
  const card = (c: KidChore, which: ChoreTab) => {
    const savedCount = savedFor(c);
    const canSend = which === 'available' && c.remaining - savedCount > 0 && canSendLate;
    const canUndo = which === 'pending' && c.undoSubmissionId !== null;
    const cat = choreCategoryMeta(c.category);
    const hasTiers = Boolean(c.tiers && c.tiers.length >= 2);
    const priceLabel =
      hasTiers && c.tiers ? formatTierPriceRange(c.tiers) : formatDollars(c.valueCents);
    return (
      <Card key={c.id}>
        <Card.Header>
          <Card.Title
            titleMedia={iconBadge(c.icon)}
            description={
              (c.dueOn ? `Due ${formatDate(c.dueOn)}` : 'Any time') +
              (c.maxPerPeriod > 1 ? ` · ${c.remaining} of ${c.maxPerPeriod} left` : '')
            }
          >
            {c.title}
          </Card.Title>
        </Card.Header>
        <Card.Body>
          {/* Today shows what the chore pays. A past day shows how it ended instead. */}
          <div className="card-meta">
            {isToday ? (
              <Tag size="sm" type="green" className="chore-price">
                {priceLabel}
              </Tag>
            ) : (
              <>
                <Tag size="sm" type={STATUS_TAG[c.status]}>
                  {STATUS_LABEL[c.status]}
                </Tag>
                <span className="chore-meta">{priceLabel}</span>
              </>
            )}
            {cat && (
              <Tag size="sm" type={cat.tagType}>
                {cat.label}
              </Tag>
            )}
            {c.requireNote && (
              <Tag size="sm" type="outline">
                Note required
              </Tag>
            )}
            {(() => {
              const habit = habitsByTitle.get(c.title);
              if (habit) {
                return (
                  <Tag
                    size="sm"
                    type={habit.thisWeekCompletedDays >= habit.weeklyTargetDays ? 'green' : 'teal'}
                  >
                    {habit.thisWeekCompletedDays}/{habit.weeklyTargetDays} this wk
                  </Tag>
                );
              }
              const monthly = monthlyHabitsByTitle.get(c.title);
              if (monthly) {
                return (
                  <Tag
                    size="sm"
                    type={
                      monthly.thisMonthCompletedWeeks >= monthly.thisMonthTargetWeeks
                        ? 'green'
                        : 'teal'
                    }
                  >
                    {monthly.thisMonthCompletedWeeks}/{monthly.thisMonthTargetWeeks} this mo
                  </Tag>
                );
              }
              return null;
            })()}
            {savedCount > 0 && (
              <Tag size="sm" type="warm-gray">
                {countLabel('Waiting to send', savedCount, c.maxPerPeriod)}
              </Tag>
            )}
            {c.pending > 0 && (
              <Tag size="sm" type="blue">
                {countLabel('Awaiting approval', c.pending, c.maxPerPeriod)}
              </Tag>
            )}
            {c.approved > 0 && (
              <Tag size="sm" type="green">
                {countLabel('Approved', c.approved, c.maxPerPeriod)}
              </Tag>
            )}
            {c.lastSubmission?.status === 'rejected' && (
              <Tag size="sm" type="red">
                Not approved
              </Tag>
            )}
          </div>
          {/* The notes on the latest attempt: the kid's own and the parent's, whatever the tab. */}
          {c.lastSubmission?.kidComment && (
            <div className="card-text chore-note">Your note: {c.lastSubmission.kidComment}</div>
          )}
          {c.lastSubmission?.reviewComment && (
            <div className="card-text chore-note">
              Parent comments: {c.lastSubmission.reviewComment}
            </div>
          )}
          {c.description && <div className="card-text">{c.description}</div>}
        </Card.Body>
        {(canSend || canUndo) && (
          <Card.Footer>
            {canSend && (
              <Card.Action>
                <Button
                  kind="primary"
                  size="lg"
                  disabled={sending.has(c.id)}
                  onClick={() => setComposing(c)}
                >
                  {preview ? 'Mark as done' : 'I did it'}
                </Button>
              </Card.Action>
            )}
            {canUndo && c.undoSubmissionId !== null && (
              <Card.Action>
                <Button
                  kind="ghost"
                  size="lg"
                  disabled={undoing.has(c.undoSubmissionId)}
                  onClick={() => c.undoSubmissionId !== null && undo(c.undoSubmissionId, c.id)}
                >
                  Undo
                </Button>
              </Card.Action>
            )}
          </Card.Footer>
        )}
      </Card>
    );
  };

  // The search box and the cards of one tab, or a line saying why there are none.
  const panel = (which: ChoreTab) => {
    const inThisTab = (chores ?? []).filter((c) => inTab(c, which));
    const shown = matching.filter((c) => inTab(c, which));
    const bonuses = which === 'pending' ? pendingBonuses : [];
    return (
      <>
        {inThisTab.length > 0 && (
          <Search
            size="lg"
            labelText="Search chores"
            placeholder="Search chores"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onClear={() => setQuery('')}
          />
        )}
        {inThisTab.length === 0 && bonuses.length === 0 && (
          <p className="chore-empty">{EMPTY_TEXT[which](isToday)}</p>
        )}
        {shown.length === 0 && inThisTab.length > 0 && (
          <p className="chore-empty">No chores match that search.</p>
        )}
        {(bonuses.length > 0 || shown.length > 0) && (
          <div className="card-list">
            {bonuses.map((b) => (
              <HomeCard
                key={`bonus-${b.id}`}
                item={bonusRequestCard(b, kidName ?? preview?.displayName ?? '')}
                actions={
                  <Card.Action>
                    <Button
                      size="lg"
                      kind="ghost"
                      disabled={cancellingBonus.has(b.id)}
                      onClick={() => cancelBonus(b.id)}
                    >
                      Cancel
                    </Button>
                  </Card.Action>
                }
              />
            ))}
            {shown.map((c) => card(c, which))}
          </div>
        )}
      </>
    );
  };

  return (
    <section>
      <DayNavigator
        inputId="chores-day"
        day={day}
        today={today}
        pendingDates={pendingDates}
        onPick={(next) => showDay(next === householdToday() ? null : next)}
        onToday={() => showDay(null)}
      />
      {error && <InlineNotification kind="error" lowContrast hideCloseButton title={error} />}
      {refusals.map((message, i) => (
        <InlineNotification
          key={`${i}-${message}`}
          kind="warning"
          lowContrast
          title={message}
          onClose={() => {
            setRefusals((prev) => prev.filter((_, j) => j !== i));
            return false;
          }}
        />
      ))}
      {chores === null && !error && <InlineLoading description="Loading chores" />}
      {chores && (
        <Tabs
          selectedIndex={CHORE_TABS.indexOf(tab)}
          onChange={({ selectedIndex }) => setTab(CHORE_TABS[selectedIndex] ?? tab)}
        >
          <TabList aria-label="Chore lists" contained>
            <Tab>Available</Tab>
            <Tab>Pending</Tab>
            <Tab>Completed</Tab>
          </TabList>
          {/* Only the open tab is built, so the three tabs do not each hold a search box. The Layer
              lifts the Cards one step, because the contained panel is already the first layer and
              Cards in it would match it. */}
          <TabPanels>
            {CHORE_TABS.map((which) => (
              <TabPanel key={which}>
                {tab === which ? <Layer>{panel(which)}</Layer> : null}
              </TabPanel>
            ))}
          </TabPanels>
        </Tabs>
      )}

      {composing && (
        <SendChoreModal
          chore={composing}
          preview={preview}
          onClose={() => setComposing(null)}
          onSend={(note, tierLabel) => {
            send(composing.id, note, tierLabel);
            setComposing(null);
          }}
        />
      )}
    </section>
  );
}
