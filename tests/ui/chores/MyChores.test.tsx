// Tests for the kid's "My chores" view (src/web/views/MyChores.tsx), rendered in happy-dom (ADR 0039).
// The network is the only thing replaced: `api` (and `getKidAchievements`, which api.ts calls
// itself). The offline queue runs for real on an in-memory IndexedDB. What these tests protect:
// what each chore pays (cents as dollars, a range for sizes), who can send what (nothing for a day
// older than a week, the parent routes in a "View as kid" preview), the note and size a chore
// requires, one clientId per attempt (kept after a lost answer, replaced after a refusal or a
// success), a tap with no signal saved on the device and counted against the tries left, and a
// message when a send, an undo or the list itself fails.
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { IDBFactory } from 'fake-indexeddb';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { KidChore } from '../../../src/web/api';
import { formatDate, householdToday } from '../../../src/web/lib/format';
import { callsTo, cardOf, openDialog, pageButton, pageButtons } from '../helpers';

const mocks = vi.hoisted(() => ({ api: vi.fn(), achievements: vi.fn() }));

vi.mock('../../../src/web/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/web/api')>()),
  api: mocks.api,
  // api.ts calls its own api(), so the habit read is replaced here.
  getKidAchievements: mocks.achievements,
}));

import { ApiError, SUBMIT_TIMEOUT_MS, setCurrentUser } from '../../../src/web/api';
import { queueStore } from '../../../src/web/offline/offlineStore';
import { clearRefusals, syncQueue } from '../../../src/web/offline/offlineSync';
import { triggerAppRefresh } from '../../../src/web/hooks/useStaleRefresh';
import { MyChores } from '../../../src/web/views/chores/MyChores';

type User = ReturnType<typeof userEvent.setup>;

const KID_ID = 7;
const idb = new IDBFactory();

function chore(over: Partial<KidChore> = {}): KidChore {
  return {
    id: 1,
    title: 'Dishes',
    description: '',
    valueCents: 125,
    icon: null,
    category: null,
    kind: 'recurring',
    status: 'open',
    periodKey: '2026-12-23',
    dueOn: null,
    maxPerPeriod: 1,
    used: 0,
    remaining: 1,
    pending: 0,
    approved: 0,
    undoSubmissionId: null,
    lastSubmission: null,
    ...over,
  };
}

/** One chore that is waiting for a parent, with a send that Undo can take back. */
const waitingChore = (over: Partial<KidChore> = {}) =>
  chore({
    remaining: 0,
    used: 1,
    pending: 1,
    undoSubmissionId: 40,
    lastSubmission: { status: 'pending', reviewComment: null, kidComment: null },
    ...over,
  });

type Served = { chores: KidChore[]; pendingDates?: string[] };

/** Answers every GET with what `set` last said, and every write with `post`. */
function serve(initial: KidChore[] | Served, post: () => Promise<unknown> = async () => ({})) {
  let current: Served = Array.isArray(initial) ? { chores: initial } : initial;
  mocks.api.mockImplementation(async (method: string) => (method === 'GET' ? current : post()));
  return {
    set(next: KidChore[]) {
      current = { ...current, chores: next };
    },
  };
}

/**
 * Answers the first list read, then never answers another, and fails every write with `error`.
 * That freezes the screen right after a failure, where the message the kid should read is on it.
 */
function serveFrozenAfterFailure(initial: KidChore[], error: () => unknown) {
  let reads = 0;
  mocks.api.mockImplementation((method: string) => {
    if (method !== 'GET') return Promise.reject(error());
    reads += 1;
    return reads === 1 ? Promise.resolve({ chores: initial }) : new Promise(() => undefined);
  });
}

/** The client ids of every POST so far, in order. */
const postIds = () =>
  callsTo(mocks.api, 'POST').map((c) => (c[2] as { clientId: string } | undefined)?.clientId);
const postBody = (n: number) =>
  callsTo(mocks.api, 'POST')[n]![2] as {
    clientId: string;
    comment?: string;
    tierLabel?: string;
  };

const user = () => userEvent.setup();
const noSignal = () => new TypeError('Failed to fetch');

/** A chore's card, once the list has loaded. */
async function cardFor(title: string) {
  await screen.findByText(title);
  return within(cardOf(title));
}

/** Opens a tab. The list keeps the tab open across reloads. */
async function openTab(u: User, name: 'Available' | 'Pending' | 'Completed') {
  await u.click(await screen.findByRole('tab', { name }));
}

/** Taps "I did it" on a chore and returns the note dialog. */
async function startSend(u: User, title = 'Dishes') {
  await u.click((await cardFor(title)).getByRole('button', { name: /^(I did it|Mark as done)$/ }));
  return within(openDialog()!);
}

const sendButton = (dialog: ReturnType<typeof within>) =>
  dialog.getByRole('button', { name: 'Send' }) as HTMLButtonElement;

/** Picks a day on the calendar the way a kid does, paging back a month when the day is not shown. */
async function pickDay(u: User, ymd: string) {
  const [y = 0, m = 1, d = 1] = ymd.split('-').map(Number);
  const label = new Intl.DateTimeFormat('en', {
    year: 'numeric',
    month: 'long',
    day: 'numeric',
  }).format(new Date(y, m - 1, d));
  await u.click(screen.getByLabelText('Date'));
  for (let i = 0; i < 2 && !screen.queryByLabelText(label); i += 1) {
    await u.click(screen.getByRole('button', { name: 'Previous month' }));
  }
  await u.click(await screen.findByLabelText(label));
}

/** Saves a tap on the device as MyChores does when there is no signal. */
async function saveTap(choreId: number, over: Record<string, unknown> = {}) {
  await queueStore.add({
    userId: KID_ID,
    choreId,
    title: 'Dishes',
    clientId: `saved-${choreId}`,
    comment: null,
    queuedAt: 1,
    ...over,
  });
}

const TRY_AGAIN = 'Could not send that. Try again.';

beforeEach(async () => {
  mocks.api.mockReset();
  mocks.achievements.mockReset();
  mocks.achievements.mockResolvedValue({ habits: [], monthlyHabits: [] });
  vi.stubGlobal('indexedDB', idb);
  setCurrentUser(KID_ID);
  clearRefusals();
  for (const entry of await queueStore.list(KID_ID)) await queueStore.remove(entry.seq);
});

describe('MyChores loading, empty and error states', () => {
  it('shows progress while the list loads, then the chores', async () => {
    let release: (v: { chores: KidChore[] }) => void = () => undefined;
    mocks.api.mockReturnValue(new Promise((r) => (release = r)));
    render(<MyChores />);
    expect(screen.getByText('Loading chores')).toBeTruthy();
    expect(screen.queryByRole('tab', { name: 'Available' })).toBeNull();

    release({ chores: [chore()] });
    expect(await screen.findByText('Dishes')).toBeTruthy();
    expect(screen.queryByText('Loading chores')).toBeNull();
  });

  it('says so when the list cannot be loaded, instead of loading forever', async () => {
    mocks.api.mockRejectedValue(new ApiError(500, 'server_error'));
    render(<MyChores />);
    expect(await screen.findByText('Could not load the chores. Try again.')).toBeTruthy();
    expect(screen.queryByText('Loading chores')).toBeNull();
    expect(screen.queryByRole('tab', { name: 'Available' })).toBeNull();
  });

  it('says why each tab is empty, and shows no search box', async () => {
    const u = user();
    serve([]);
    render(<MyChores />);
    expect(await screen.findByText('No chores right now. Check back later.')).toBeTruthy();
    expect(screen.queryByLabelText('Search chores')).toBeNull();
    await openTab(u, 'Pending');
    expect(screen.getByText('Nothing is waiting for a parent.')).toBeTruthy();
    await openTab(u, 'Completed');
    expect(screen.getByText('No completed chores yet.')).toBeTruthy();
  });

  it('words an empty earlier day differently from an empty today', async () => {
    const u = user();
    serve([]);
    render(<MyChores />);
    await screen.findByText('No chores right now. Check back later.');
    await pickDay(u, householdToday(-2));
    expect(await screen.findByText('No chores on this day.')).toBeTruthy();
  });

  it('keeps the list on screen, with no error, when a background read fails', async () => {
    serve([chore()]);
    render(<MyChores />);
    await screen.findByText('Dishes');
    mocks.api.mockRejectedValue(new TypeError('Failed to fetch'));
    await act(async () => triggerAppRefresh());
    await waitFor(() => expect(mocks.api.mock.calls.length).toBeGreaterThan(1));
    expect(screen.getByText('Dishes')).toBeTruthy();
    expect(screen.queryByText('Could not load the chores. Try again.')).toBeNull();
  });

  it("shows a parent's decision on the next background read, without reloading the page", async () => {
    const served = serve([waitingChore()]);
    render(<MyChores />);
    const u = user();
    await openTab(u, 'Pending');
    expect(await screen.findByText('Awaiting approval')).toBeTruthy();

    served.set([chore({ remaining: 0, used: 1, approved: 1 })]);
    await act(async () => triggerAppRefresh());
    await waitFor(() => expect(screen.getByText('Nothing is waiting for a parent.')).toBeTruthy());
    await openTab(u, 'Completed');
    expect(screen.getByText('Approved')).toBeTruthy();
  });

  it('survives a failed habit read: the chores still show', async () => {
    mocks.achievements.mockRejectedValue(new Error('offline'));
    serve([chore()]);
    render(<MyChores />);
    expect(await screen.findByText('Dishes')).toBeTruthy();
    expect(screen.queryByText('Could not load the chores. Try again.')).toBeNull();
  });
});

describe('MyChores which list it reads', () => {
  it("reads the signed-in kid's own list and own habits", async () => {
    serve([chore()]);
    render(<MyChores />);
    await screen.findByText('Dishes');
    expect(mocks.api).toHaveBeenCalledWith('GET', '/api/me/chores');
    expect(mocks.achievements).toHaveBeenCalledWith(undefined);
  });

  it("reads the previewed kid's list through the parent-only route", async () => {
    serve([chore()]);
    render(<MyChores preview={{ id: 9, displayName: 'Maya' }} />);
    await screen.findByText('Dishes');
    expect(mocks.api).toHaveBeenCalledWith('GET', '/api/admin/kids/9/chores');
    expect(mocks.api).not.toHaveBeenCalledWith('GET', '/api/me/chores');
    expect(mocks.achievements).toHaveBeenCalledWith(9);
  });

  it('reads an earlier day by name and goes back to today with no date', async () => {
    const u = user();
    serve([chore()]);
    render(<MyChores />);
    await screen.findByText('Dishes');
    expect(pageButton('Today').disabled).toBe(true);

    const day = householdToday(-2);
    await pickDay(u, day);
    await waitFor(() =>
      expect(mocks.api).toHaveBeenCalledWith('GET', `/api/me/chores?date=${day}`),
    );
    await screen.findByText('Dishes');
    expect(pageButton('Today').disabled).toBe(false);

    mocks.api.mockClear();
    await u.click(pageButton('Today'));
    await waitFor(() => expect(mocks.api).toHaveBeenCalledWith('GET', '/api/me/chores'));
    expect(pageButton('Today').disabled).toBe(true);
  });

  it('marks the days that have something waiting for a parent on the calendar', async () => {
    const u = user();
    const waiting = householdToday(-2);
    serve({ chores: [chore()], pendingDates: [waiting] });
    render(<MyChores />);
    await screen.findByText('Dishes');
    await u.click(screen.getByLabelText('Date'));
    const [y = 0, m = 1, d = 1] = waiting.split('-').map(Number);
    const label = new Intl.DateTimeFormat('en', {
      year: 'numeric',
      month: 'long',
      day: 'numeric',
    }).format(new Date(y, m - 1, d));
    const marked = await screen.findByLabelText(label);
    await waitFor(() => expect(marked.classList.contains('has-pending')).toBe(true));
    const other = screen.getByLabelText(
      new Intl.DateTimeFormat('en', { year: 'numeric', month: 'long', day: 'numeric' }).format(
        new Date(y, m - 1, d + 1),
      ),
    );
    expect(other.classList.contains('has-pending')).toBe(false);
  });
});

describe('MyChores what each chore shows', () => {
  it('shows what a chore pays as dollars, and a range when it has sizes', async () => {
    serve([
      chore({ id: 1, title: 'Dishes', valueCents: 125 }),
      chore({
        id: 2,
        title: 'Yard',
        valueCents: 25,
        tiers: [
          { label: 'Small', valueCents: 25 },
          { label: 'Large', valueCents: 100 },
        ],
      }),
      chore({ id: 3, title: 'Bed', valueCents: 5, tiers: [{ label: 'Only', valueCents: 5 }] }),
    ]);
    render(<MyChores />);
    expect((await cardFor('Dishes')).getByText('$1.25')).toBeTruthy();
    expect((await cardFor('Yard')).getByText('$0.25–$1.00')).toBeTruthy();
    expect((await cardFor('Bed')).getByText('$0.05')).toBeTruthy();
  });

  it('sorts A to Z ignoring case, whatever order the Worker sent', async () => {
    serve([
      chore({ id: 1, title: 'sweep' }),
      chore({ id: 2, title: 'Bed' }),
      chore({ id: 3, title: 'Dishes' }),
    ]);
    render(<MyChores />);
    await screen.findByText('Bed');
    const titles = Array.from(document.querySelectorAll('.cds--card')).map(
      (c) => ['sweep', 'Bed', 'Dishes'].find((t) => c.textContent?.includes(t)) ?? '?',
    );
    expect(titles).toEqual(['Bed', 'Dishes', 'sweep']);
  });

  it('says when it is due, or "Any time", and how many tries are left', async () => {
    serve([
      chore({ id: 1, title: 'Dishes', dueOn: '2026-11-26' }),
      chore({ id: 2, title: 'Bed' }),
      chore({ id: 3, title: 'Yard', maxPerPeriod: 3, remaining: 2, used: 1 }),
    ]);
    render(<MyChores />);
    expect((await cardFor('Dishes')).getByText(`Due ${formatDate('2026-11-26')}`)).toBeTruthy();
    expect((await cardFor('Bed')).getByText('Any time')).toBeTruthy();
    expect((await cardFor('Yard')).getByText('Any time · 2 of 3 left')).toBeTruthy();
    expect((await cardFor('Dishes')).queryByText(/left/)).toBeNull();
  });

  it('shows the category, the description and that a note is needed', async () => {
    serve([
      chore({
        description: 'Wash and dry',
        category: 'kitchen',
        requireNote: true,
      }),
    ]);
    render(<MyChores />);
    const card = await cardFor('Dishes');
    expect(card.getByText('Kitchen')).toBeTruthy();
    expect(card.getByText('Wash and dry')).toBeTruthy();
    expect(card.getByText('Note required')).toBeTruthy();
  });

  it('shows weekly and monthly streak progress on the chore it belongs to', async () => {
    mocks.achievements.mockResolvedValue({
      habits: [{ choreTitle: 'Dishes', thisWeekCompletedDays: 2, weeklyTargetDays: 3 }],
      monthlyHabits: [{ choreTitle: 'Yard', thisMonthCompletedWeeks: 1, thisMonthTargetWeeks: 3 }],
    });
    serve([
      chore({ id: 1, title: 'Dishes' }),
      chore({ id: 2, title: 'Yard' }),
      chore({ id: 3, title: 'Bed' }),
    ]);
    render(<MyChores />);
    expect((await screen.findAllByText('2/3 this wk')).length).toBe(1);
    expect(within(cardOf('Dishes')).getByText('2/3 this wk')).toBeTruthy();
    expect(within(cardOf('Yard')).getByText('1/3 this mo')).toBeTruthy();
    expect(within(cardOf('Bed')).queryByText(/this (wk|mo)/)).toBeNull();
  });

  it('shows both notes from the latest attempt, and that it was not approved', async () => {
    serve([
      chore({
        lastSubmission: {
          status: 'rejected',
          reviewComment: 'Pots are still dirty',
          kidComment: 'all done',
        },
      }),
    ]);
    render(<MyChores />);
    const card = await cardFor('Dishes');
    expect(card.getByText('Not approved')).toBeTruthy();
    expect(card.getByText('Your note: all done')).toBeTruthy();
    expect(card.getByText('Parent comments: Pots are still dirty')).toBeTruthy();
  });

  it('shows how an earlier day ended instead of what the chore pays on it', async () => {
    const u = user();
    serve([
      chore({ id: 1, title: 'Dishes', status: 'done' }),
      chore({ id: 2, title: 'Bed', status: 'expired' }),
      chore({ id: 3, title: 'Yard', status: 'open' }),
    ]);
    render(<MyChores />);
    await screen.findByText('Dishes');
    expect(within(cardOf('Dishes')).getByText('$1.25')).toBeTruthy();
    expect(screen.queryByText('Done')).toBeNull();
    expect(screen.queryByText('Missed')).toBeNull();
    await pickDay(u, householdToday(-2));
    await screen.findByText('Dishes');
    expect(within(cardOf('Dishes')).getByText('Done')).toBeTruthy();
    expect(within(cardOf('Bed')).getByText('Missed')).toBeTruthy();
    expect(within(cardOf('Yard')).getByText('Open')).toBeTruthy();
    // The price is still there on a past day, as plain text next to how it ended.
    expect(within(cardOf('Dishes')).getByText('$1.25')).toBeTruthy();
  });
});

describe('MyChores the three tabs', () => {
  it('puts a chore on every tab it has something for', async () => {
    const u = user();
    serve([
      chore({
        maxPerPeriod: 3,
        used: 2,
        remaining: 1,
        pending: 1,
        approved: 1,
        undoSubmissionId: 40,
      }),
    ]);
    render(<MyChores />);
    const available = await cardFor('Dishes');
    expect(available.getByText('Any time · 1 of 3 left')).toBeTruthy();
    expect(available.getByRole('button', { name: 'I did it' })).toBeTruthy();
    expect(available.queryByRole('button', { name: 'Undo' })).toBeNull();

    await openTab(u, 'Pending');
    const pending = await cardFor('Dishes');
    expect(pending.getByText('Awaiting approval x1')).toBeTruthy();
    expect(pending.getByRole('button', { name: 'Undo' })).toBeTruthy();
    expect(pending.queryByRole('button', { name: 'I did it' })).toBeNull();

    await openTab(u, 'Completed');
    const completed = await cardFor('Dishes');
    expect(completed.getByText('Approved x1')).toBeTruthy();
    expect(completed.queryByRole('button')).toBeNull();
  });

  it('counts only chores with several tries, so a single try has no count', async () => {
    const u = user();
    serve([waitingChore({ approved: 0 })]);
    render(<MyChores />);
    await openTab(u, 'Pending');
    expect(screen.getByText('Awaiting approval')).toBeTruthy();
    expect(screen.queryByText(/x1/)).toBeNull();
  });

  it('keeps a chore with no tries left off Available', async () => {
    serve([chore({ remaining: 0, used: 1, approved: 1 })]);
    render(<MyChores />);
    expect(await screen.findByText('No chores right now. Check back later.')).toBeTruthy();
    expect(screen.queryByText('Dishes')).toBeNull();
  });

  it('offers no Undo on a pending chore that has nothing to take back', async () => {
    const u = user();
    serve([waitingChore({ undoSubmissionId: null })]);
    render(<MyChores />);
    await openTab(u, 'Pending');
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
  });

  it('stays on the open tab when the list reloads', async () => {
    const u = user();
    serve([waitingChore()]);
    render(<MyChores />);
    await openTab(u, 'Pending');
    await act(async () => triggerAppRefresh());
    await waitFor(() => expect(mocks.api.mock.calls.length).toBeGreaterThan(1));
    expect(screen.getByRole('tab', { name: 'Pending' }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByText('Awaiting approval')).toBeTruthy();
  });
});

describe('MyChores search', () => {
  const three = () => [
    chore({ id: 1, title: 'Dishes' }),
    chore({ id: 2, title: 'Make bed' }),
    chore({ id: 3, title: 'Walk dog' }),
  ];

  it('filters by what is typed, ignoring case and spaces around it', async () => {
    const u = user();
    serve(three());
    render(<MyChores />);
    await screen.findByText('Dishes');
    await u.type(screen.getByRole('searchbox'), '  BED ');
    expect(screen.getByText('Make bed')).toBeTruthy();
    expect(screen.queryByText('Dishes')).toBeNull();
    expect(screen.queryByText('Walk dog')).toBeNull();
  });

  it('says nothing matches, and the list comes back when the search is cleared', async () => {
    const u = user();
    serve(three());
    render(<MyChores />);
    await screen.findByText('Dishes');
    await u.type(screen.getByRole('searchbox'), 'zzz');
    expect(screen.getByText('No chores match that search.')).toBeTruthy();
    expect(screen.queryByText('Dishes')).toBeNull();
    await u.click(screen.getByRole('button', { name: /clear search/i }));
    expect(screen.getByText('Dishes')).toBeTruthy();
    expect(screen.queryByText('No chores match that search.')).toBeNull();
  });
});

describe('MyChores who can send', () => {
  it('lets a kid send a chore from the last week, and no older', async () => {
    const u = user();
    serve([chore()]);
    render(<MyChores />);
    await screen.findByText('Dishes');
    await pickDay(u, householdToday(-7));
    await waitFor(() => expect(pageButton('Today').disabled).toBe(false));
    expect((await cardFor('Dishes')).getByRole('button', { name: 'I did it' })).toBeTruthy();

    await pickDay(u, householdToday(-8));
    await waitFor(() =>
      expect(mocks.api).toHaveBeenCalledWith('GET', `/api/me/chores?date=${householdToday(-8)}`),
    );
    expect((await cardFor('Dishes')).queryByRole('button', { name: 'I did it' })).toBeNull();
  });

  it('calls the button "Mark as done" in a parent preview, and says whose chore it is', async () => {
    const u = user();
    serve([chore()]);
    render(<MyChores preview={{ id: 9, displayName: 'Maya' }} />);
    const dialog = await startSend(u);
    expect(pageButtons('I did it')).toHaveLength(0);
    expect(dialog.getByText('Sent for Maya.')).toBeTruthy();
  });
});

describe('MyChores sending a chore', () => {
  it('asks first, then sends the kid’s own tap with a cap on how long it waits', async () => {
    const u = user();
    const served = serve([chore({ id: 5 })]);
    render(<MyChores />);
    const dialog = await startSend(u);
    expect(dialog.getByText('Send "Dishes" for approval?')).toBeTruthy();
    expect(callsTo(mocks.api, 'POST')).toHaveLength(0);

    served.set([waitingChore({ id: 5 })]);
    await u.click(sendButton(dialog));
    await waitFor(() => expect(callsTo(mocks.api, 'POST')).toHaveLength(1));
    const [, url, body, options] = callsTo(mocks.api, 'POST')[0]!;
    expect(url).toBe('/api/me/chores/5/submit');
    expect(body).toEqual({
      clientId: expect.any(String),
      comment: undefined,
      tierLabel: undefined,
    });
    expect(options).toEqual({ timeoutMs: SUBMIT_TIMEOUT_MS });
    expect(openDialog()).toBeNull();
  });

  it('reloads so the chore moves to Pending', async () => {
    const u = user();
    const served = serve([chore({ id: 5 })]);
    render(<MyChores />);
    const dialog = await startSend(u);
    served.set([waitingChore({ id: 5 })]);
    await u.click(sendButton(dialog));
    await waitFor(() => expect(screen.queryByText('Dishes')).toBeNull());
    await openTab(u, 'Pending');
    expect(await screen.findByText('Awaiting approval')).toBeTruthy();
  });

  it('sends a parent preview through the parent route, which never waits offline', async () => {
    const u = user();
    serve([chore({ id: 5 })]);
    render(<MyChores preview={{ id: 9, displayName: 'Maya' }} />);
    const dialog = await startSend(u);
    await u.click(sendButton(dialog));
    await waitFor(() => expect(callsTo(mocks.api, 'POST')).toHaveLength(1));
    const [, url, , options] = callsTo(mocks.api, 'POST')[0]!;
    expect(url).toBe('/api/admin/kids/9/chores/5/submit');
    expect(options).toBeUndefined();
  });

  it('does not send when the kid cancels, and starts the next dialog empty', async () => {
    const u = user();
    serve([
      chore({
        requireNote: true,
        tiers: [
          { label: 'Small', valueCents: 25 },
          { label: 'Big', valueCents: 75 },
        ],
      }),
    ]);
    render(<MyChores />);
    let dialog = await startSend(u);
    await u.click(dialog.getByRole('button', { name: 'Small · $0.25' }));
    await u.type(dialog.getByLabelText('Add a note (required)'), 'half done');
    await u.click(dialog.getByRole('button', { name: 'Cancel' }));
    expect(openDialog()).toBeNull();
    expect(callsTo(mocks.api, 'POST')).toHaveLength(0);

    dialog = await startSend(u);
    expect((dialog.getByLabelText('Add a note (required)') as HTMLTextAreaElement).value).toBe('');
    expect(
      dialog.getByRole('button', { name: 'Small · $0.25' }).getAttribute('aria-pressed'),
    ).not.toBe('true');
  });

  it('sends the note trimmed, and leaves it out when it is blank', async () => {
    const u = user();
    serve([chore({ id: 1 })]);
    render(<MyChores />);
    let dialog = await startSend(u);
    await u.type(dialog.getByLabelText('Add a note (optional)'), '  did them all  ');
    await u.click(sendButton(dialog));
    await waitFor(() => expect(callsTo(mocks.api, 'POST')).toHaveLength(1));
    expect(postBody(0).comment).toBe('did them all');

    await waitFor(() => expect(openDialog()).toBeNull());
    dialog = await startSend(u);
    await u.type(dialog.getByLabelText('Add a note (optional)'), '   ');
    await u.click(sendButton(dialog));
    await waitFor(() => expect(callsTo(mocks.api, 'POST')).toHaveLength(2));
    expect(postBody(1).comment).toBeUndefined();
  });

  it('cannot send a chore that needs a note until there is one that is not just spaces', async () => {
    const u = user();
    serve([chore({ requireNote: true })]);
    render(<MyChores />);
    const dialog = await startSend(u);
    expect(sendButton(dialog).disabled).toBe(true);
    expect(dialog.getByText('Write a short note so a parent knows what you did.')).toBeTruthy();
    await u.type(dialog.getByLabelText('Add a note (required)'), '   ');
    expect(sendButton(dialog).disabled).toBe(true);
    await u.type(dialog.getByLabelText('Add a note (required)'), 'done');
    expect(sendButton(dialog).disabled).toBe(false);
    await u.click(sendButton(dialog));
    await waitFor(() => expect(postBody(0).comment).toBe('done'));
  });

  it('makes the kid pick a size, sends its label, and lets the pick be taken back', async () => {
    const u = user();
    serve([
      chore({
        tiers: [
          { label: 'Small', valueCents: 25 },
          { label: 'Large', valueCents: 100 },
        ],
      }),
    ]);
    render(<MyChores />);
    const dialog = await startSend(u);
    expect(dialog.getByText('Pick a size (required)')).toBeTruthy();
    expect(sendButton(dialog).disabled).toBe(true);

    await u.click(dialog.getByRole('button', { name: 'Large · $1.00' }));
    expect(sendButton(dialog).disabled).toBe(false);
    await u.click(dialog.getByRole('button', { name: 'Large · $1.00' }));
    expect(sendButton(dialog).disabled).toBe(true);

    await u.click(dialog.getByRole('button', { name: 'Small · $0.25' }));
    await u.click(sendButton(dialog));
    await waitFor(() => expect(callsTo(mocks.api, 'POST')).toHaveLength(1));
    expect(postBody(0).tierLabel).toBe('Small');
  });

  it('asks for no size when a chore has only one', async () => {
    const u = user();
    serve([chore({ tiers: [{ label: 'Only', valueCents: 125 }] })]);
    render(<MyChores />);
    const dialog = await startSend(u);
    expect(dialog.queryByText('Pick a size (required)')).toBeNull();
    expect(sendButton(dialog).disabled).toBe(false);
    await u.click(sendButton(dialog));
    await waitFor(() => expect(postBody(0).tierLabel).toBeUndefined());
  });

  it('disables the button while the send is on its way, so a double tap sends once', async () => {
    const u = user();
    let finish: () => void = () => undefined;
    mocks.api.mockImplementation((method: string) =>
      method === 'GET'
        ? Promise.resolve({ chores: [chore()] })
        : new Promise<object>((r) => (finish = () => r({}))),
    );
    render(<MyChores />);
    const dialog = await startSend(u);
    await u.click(sendButton(dialog));
    await waitFor(() => expect(callsTo(mocks.api, 'POST')).toHaveLength(1));
    expect(pageButton('I did it').disabled).toBe(true);
    finish();
    await waitFor(() => expect(pageButton('I did it').disabled).toBe(false));
    expect(callsTo(mocks.api, 'POST')).toHaveLength(1);
  });
});

describe('MyChores one clientId per attempt', () => {
  async function send(u: User) {
    const dialog = await startSend(u);
    await u.click(sendButton(dialog));
    await waitFor(() => expect(openDialog()).toBeNull());
  }

  it('reuses the id after an error that may have gone through, and replaces it after a refusal and a success', async () => {
    const u = user();
    const outcomes: unknown[] = [
      new ApiError(500, 'server_error'),
      new ApiError(409, 'cap_reached'),
      null,
      null,
    ];
    serve([chore()], async () => {
      const next = outcomes.shift();
      if (next) throw next;
      return {};
    });
    render(<MyChores />);
    // Each tap waits for its own POST before the next, because the screen reloads in between.
    for (let n = 1; n <= 4; n += 1) {
      await send(u);
      await waitFor(() => expect(callsTo(mocks.api, 'POST')).toHaveLength(n));
      await waitFor(() => expect(pageButton('I did it').disabled).toBe(false));
    }
    const ids = postIds();
    expect(ids[1]).toBe(ids[0]); // A 500 may have committed, so the retry carries the same id.
    expect(ids[2]).not.toBe(ids[1]); // A 409 is final, so the next tap is a new attempt.
    expect(ids[3]).not.toBe(ids[2]); // After a success the next tap is a new attempt too.
  });

  it('forgets the id when the send is taken back, so a new send does not replay the old one', async () => {
    const u = user();
    let sends = 0;
    const state = { chores: [chore({ id: 1 })] };
    mocks.api.mockImplementation(async (method: string, url: string) => {
      if (method === 'GET') return { chores: state.chores };
      if (url.endsWith('/withdraw')) {
        state.chores = [chore({ id: 1 })];
        return {};
      }
      sends += 1;
      if (sends === 1) {
        // The Worker recorded it, then the answer was lost.
        state.chores = [waitingChore({ id: 1 })];
        throw new ApiError(500, 'server_error');
      }
      return {};
    });
    render(<MyChores />);
    await send(u);
    await waitFor(() => expect(callsTo(mocks.api, 'POST')).toHaveLength(1));
    await openTab(u, 'Pending');
    await u.click((await cardFor('Dishes')).getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(callsTo(mocks.api, 'POST')).toHaveLength(2));
    await openTab(u, 'Available');
    await send(u);
    await waitFor(() => expect(callsTo(mocks.api, 'POST')).toHaveLength(3));
    const ids = callsTo(mocks.api, 'POST')
      .filter((c) => !String(c[1]).endsWith('/withdraw'))
      .map((c) => (c[2] as { clientId: string }).clientId);
    expect(ids).toHaveLength(2);
    expect(ids[1]).not.toBe(ids[0]);
  });
});

describe('MyChores when a send is refused', () => {
  const cases: [string, ApiError | Error, string][] = [
    [
      'the limit was reached',
      new ApiError(409, 'cap_reached'),
      'You have already sent this chore as many times as allowed today.',
    ],
    ['it is no longer open', new ApiError(409, 'not_open'), 'This chore can no longer be sent.'],
    [
      'a note is needed',
      new ApiError(400, 'note_required'),
      'This chore requires a note before you can send it.',
    ],
    [
      'a size is needed',
      new ApiError(400, 'tier_required'),
      'Pick one of the current size options for this chore.',
    ],
    [
      'the size no longer exists',
      new ApiError(400, 'invalid_tier'),
      'Pick one of the current size options for this chore.',
    ],
    ['it is something else', new ApiError(500, 'server_error'), TRY_AGAIN],
  ];

  it.each(cases)('says what happened when %s', async (_name, error, message) => {
    const u = user();
    serveFrozenAfterFailure([chore()], () => error);
    render(<MyChores />);
    const dialog = await startSend(u);
    await u.click(sendButton(dialog));
    expect(await screen.findByText(message)).toBeTruthy();
    expect(screen.getByText('Dishes')).toBeTruthy();
  });

  // The list is read again after a failed send. A good read must not clear the refusal, so it stays
  // until the kid sends again.
  it('keeps the message on screen after the list reloads', async () => {
    const u = user();
    serve([chore()], async () => {
      throw new ApiError(409, 'cap_reached');
    });
    render(<MyChores />);
    const dialog = await startSend(u);
    await u.click(sendButton(dialog));
    await waitFor(() => expect(mocks.api.mock.calls.filter((c) => c[0] === 'GET').length).toBe(2));
    await new Promise((r) => setTimeout(r, 50));
    expect(
      screen.getByText('You have already sent this chore as many times as allowed today.'),
    ).toBeTruthy();
  });
});

describe('MyChores a tap with no signal', () => {
  it('saves the tap on the device, with its id, note and size, instead of showing an error', async () => {
    const u = user();
    const served = serve([chore({ id: 5, title: 'Dishes' })], async () => {
      throw noSignal();
    });
    render(<MyChores />);
    const dialog = await startSend(u);
    await u.type(dialog.getByLabelText('Add a note (optional)'), 'all of them');
    served.set([chore({ id: 5, title: 'Dishes' })]);
    await u.click(sendButton(dialog));
    await waitFor(async () => expect(await queueStore.list(KID_ID)).toHaveLength(1));

    const [saved] = await queueStore.list(KID_ID);
    expect(saved).toMatchObject({
      choreId: 5,
      title: 'Dishes',
      clientId: postBody(0).clientId,
      comment: 'all of them',
      tierLabel: null,
      userId: KID_ID,
    });
    expect(screen.queryByText(TRY_AGAIN)).toBeNull();
  });

  it('shows the chore as waiting to send on Pending, with no Undo, and off Available', async () => {
    const u = user();
    serve([chore({ id: 5 })], async () => {
      throw noSignal();
    });
    render(<MyChores />);
    const dialog = await startSend(u);
    await u.click(sendButton(dialog));
    await waitFor(() => expect(screen.queryByText('Dishes')).toBeNull());
    await openTab(u, 'Pending');
    const card = await cardFor('Dishes');
    expect(card.getByText('Waiting to send')).toBeTruthy();
    expect(card.queryByRole('button', { name: 'Undo' })).toBeNull();
  });

  it('saves a tap that timed out the same way', async () => {
    const u = user();
    serve([chore({ id: 5 })], async () => {
      throw new DOMException('timed out', 'TimeoutError');
    });
    render(<MyChores />);
    const dialog = await startSend(u);
    await u.click(sendButton(dialog));
    await waitFor(async () => expect(await queueStore.list(KID_ID)).toHaveLength(1));
  });

  it('saves the size the kid picked', async () => {
    const u = user();
    serve(
      [
        chore({
          id: 5,
          tiers: [
            { label: 'Small', valueCents: 25 },
            { label: 'Large', valueCents: 100 },
          ],
        }),
      ],
      async () => {
        throw noSignal();
      },
    );
    render(<MyChores />);
    const dialog = await startSend(u);
    await u.click(dialog.getByRole('button', { name: 'Large · $1.00' }));
    await u.click(sendButton(dialog));
    await waitFor(async () => expect(await queueStore.list(KID_ID)).toHaveLength(1));
    expect((await queueStore.list(KID_ID))[0]!.tierLabel).toBe('Large');
  });

  it('counts saved taps against the tries left, and says how many are waiting', async () => {
    const u = user();
    await saveTap(5, { clientId: 'a' });
    serve([chore({ id: 5, maxPerPeriod: 2, remaining: 2 })]);
    render(<MyChores />);
    expect((await cardFor('Dishes')).getByText('Any time · 2 of 2 left')).toBeTruthy();
    expect((await cardFor('Dishes')).getByRole('button', { name: 'I did it' })).toBeTruthy();

    await openTab(u, 'Pending');
    expect((await cardFor('Dishes')).getByText('Waiting to send x1')).toBeTruthy();
  });

  it('takes the chore off Available once the saved taps use every try', async () => {
    const u = user();
    await saveTap(5, { clientId: 'a' });
    await saveTap(5, { clientId: 'b' });
    serve([chore({ id: 5, maxPerPeriod: 2, remaining: 2 })]);
    render(<MyChores />);
    expect(await screen.findByText('No chores right now. Check back later.')).toBeTruthy();
    await openTab(u, 'Pending');
    expect((await cardFor('Dishes')).getByText('Waiting to send x2')).toBeTruthy();
  });

  it("never shows another kid's saved taps", async () => {
    const u = user();
    await saveTap(5, { userId: 99 });
    serve([chore({ id: 5 })]);
    render(<MyChores />);
    expect((await cardFor('Dishes')).getByRole('button', { name: 'I did it' })).toBeTruthy();
    await openTab(u, 'Pending');
    expect(screen.queryByText('Waiting to send')).toBeNull();
  });

  it('says it could not send when the tap cannot be saved either', async () => {
    const u = user();
    serveFrozenAfterFailure([chore()], noSignal);
    setCurrentUser(null);
    render(<MyChores />);
    const dialog = await startSend(u);
    await u.click(sendButton(dialog));
    expect(await screen.findByText(TRY_AGAIN)).toBeTruthy();
    expect(await queueStore.list(KID_ID)).toHaveLength(0);
  });

  it('never saves a parent preview’s send, even with no signal', async () => {
    const u = user();
    serveFrozenAfterFailure([chore()], noSignal);
    render(<MyChores preview={{ id: 9, displayName: 'Maya' }} />);
    const dialog = await startSend(u);
    await u.click(sendButton(dialog));
    expect(await screen.findByText(TRY_AGAIN)).toBeTruthy();
    expect(await queueStore.list(KID_ID)).toHaveLength(0);
  });

  it('does not show saved taps in a parent preview', async () => {
    const u = user();
    await saveTap(5);
    serve([chore({ id: 5 })]);
    render(<MyChores preview={{ id: 9, displayName: 'Maya' }} />);
    expect((await cardFor('Dishes')).getByRole('button', { name: 'Mark as done' })).toBeTruthy();
    await openTab(u, 'Pending');
    expect(screen.queryByText('Waiting to send')).toBeNull();
  });
});

describe('MyChores after saved taps are replayed', () => {
  it('reloads the list when the connection comes back', async () => {
    const u = user();
    await saveTap(5, { clientId: 'a' });
    const served = serve([chore({ id: 5 })]);
    render(<MyChores />);
    await openTab(u, 'Pending');
    expect(await screen.findByText('Waiting to send')).toBeTruthy();

    served.set([waitingChore({ id: 5 })]);
    await act(async () => syncQueue());
    expect(await screen.findByText('Awaiting approval')).toBeTruthy();
    expect(screen.queryByText('Waiting to send')).toBeNull();
    expect(postIds()).toEqual(['a']);
  });

  it('tells the kid what the Worker would not record, and lets them dismiss it', async () => {
    const u = user();
    await saveTap(5, { clientId: 'a', title: 'Dishes' });
    serve([chore({ id: 5 })], async () => {
      throw new ApiError(409, 'cap_reached');
    });
    render(<MyChores />);
    await screen.findByText('Dishes');
    await act(async () => syncQueue());
    const message = '"Dishes" was not recorded: limit reached.';
    expect(await screen.findByText(message)).toBeTruthy();
    expect(await queueStore.list(KID_ID)).toHaveLength(0);

    await u.click(screen.getByRole('button', { name: /close/i }));
    expect(screen.queryByText(message)).toBeNull();
  });

  it('shows a refusal from a replay that finished before the screen opened', async () => {
    await saveTap(5, { clientId: 'a', title: 'Dishes' });
    serve([chore({ id: 5 })], async () => {
      throw new ApiError(409, 'not_open');
    });
    await syncQueue();
    render(<MyChores />);
    expect(
      await screen.findByText('"Dishes" was not recorded: it was no longer open.'),
    ).toBeTruthy();
  });

  it('keeps a saved tap that still has no signal, and shows it as waiting', async () => {
    const u = user();
    await saveTap(5, { clientId: 'a' });
    serve([chore({ id: 5 })], async () => {
      throw noSignal();
    });
    render(<MyChores />);
    await screen.findByText('Dishes');
    await act(async () => syncQueue());
    expect(await queueStore.list(KID_ID)).toHaveLength(1);
    await openTab(u, 'Pending');
    expect(await screen.findByText('Waiting to send')).toBeTruthy();
  });
});

describe('MyChores Undo', () => {
  it('takes back the newest waiting send and reloads', async () => {
    const u = user();
    const served = serve([waitingChore({ id: 5, undoSubmissionId: 41 })]);
    render(<MyChores />);
    await openTab(u, 'Pending');
    served.set([chore({ id: 5 })]);
    await u.click((await cardFor('Dishes')).getByRole('button', { name: 'Undo' }));
    await waitFor(() =>
      expect(mocks.api).toHaveBeenCalledWith('POST', '/api/me/submissions/41/withdraw'),
    );
    await waitFor(() => expect(screen.getByText('Nothing is waiting for a parent.')).toBeTruthy());
  });

  it('uses the parent route in a preview', async () => {
    const u = user();
    serve([waitingChore({ undoSubmissionId: 41 })]);
    render(<MyChores preview={{ id: 9, displayName: 'Maya' }} />);
    await openTab(u, 'Pending');
    await u.click((await cardFor('Dishes')).getByRole('button', { name: 'Undo' }));
    await waitFor(() =>
      expect(mocks.api).toHaveBeenCalledWith('POST', '/api/admin/kids/9/submissions/41/withdraw'),
    );
  });

  it('disables Undo while it is on its way, so a double tap undoes once', async () => {
    const u = user();
    let finish: () => void = () => undefined;
    mocks.api.mockImplementation((method: string) =>
      method === 'GET'
        ? Promise.resolve({ chores: [waitingChore()] })
        : new Promise<object>((r) => (finish = () => r({}))),
    );
    render(<MyChores />);
    await openTab(u, 'Pending');
    const undo = (await cardFor('Dishes')).getByRole('button', { name: 'Undo' });
    await u.click(undo);
    await waitFor(() => expect(callsTo(mocks.api, 'POST')).toHaveLength(1));
    expect((undo as HTMLButtonElement).disabled).toBe(true);
    finish();
    await waitFor(() => expect((undo as HTMLButtonElement).disabled).toBe(false));
    expect(callsTo(mocks.api, 'POST')).toHaveLength(1);
  });

  it('says a parent already decided it, and says try again for any other failure', async () => {
    const u = user();
    serveFrozenAfterFailure([waitingChore()], () => new ApiError(409, 'not_pending'));
    render(<MyChores />);
    await openTab(u, 'Pending');
    await u.click((await cardFor('Dishes')).getByRole('button', { name: 'Undo' }));
    expect(
      await screen.findByText('A parent already decided that one, so it cannot be undone.'),
    ).toBeTruthy();
  });

  it('says try again when the undo fails for another reason', async () => {
    const u = user();
    serveFrozenAfterFailure([waitingChore()], () => new ApiError(500, 'server_error'));
    render(<MyChores />);
    await openTab(u, 'Pending');
    await u.click((await cardFor('Dishes')).getByRole('button', { name: 'Undo' }));
    expect(await screen.findByText('Could not undo that. Try again.')).toBeTruthy();
  });
});

describe('MyChores waiting bonus requests', () => {
  const bonus = (over: Record<string, unknown> = {}) => ({
    id: 7,
    status: 'pending',
    amountCents: 250,
    comment: 'Found coins',
    category: null,
    reviewComment: null,
    reviewerName: null,
    at: 1_700_000_000,
    ...over,
  });

  /** Serves chores alongside pendingBonusRequests from the chores endpoint. */
  function serveWithBonuses(
    bonuses: unknown[],
    {
      chores = [chore()],
      post = async () => ({}),
    }: { chores?: KidChore[]; post?: () => Promise<unknown> } = {},
  ) {
    let currentBonuses = bonuses;
    mocks.api.mockImplementation(async (method: string) =>
      method === 'GET' ? { chores, pendingBonusRequests: currentBonuses } : post(),
    );
    return {
      setBonuses(next: unknown[]) {
        currentBonuses = next;
      },
    };
  }

  it('lists a waiting bonus request on Pending, leaves decided ones off, and never reads /home', async () => {
    const u = user();
    serveWithBonuses([bonus(), bonus({ id: 8, status: 'approved', comment: 'Old one' })]);
    render(<MyChores kidName="Maya" />);
    await openTab(u, 'Pending');
    expect(await screen.findByText('Bonus request')).toBeTruthy();
    expect(screen.getByText('Maya comments: Found coins')).toBeTruthy();
    expect(screen.queryByText('Maya comments: Old one')).toBeNull();
    expect(screen.queryByText('Nothing is waiting for a parent.')).toBeNull();
    expect(mocks.api).not.toHaveBeenCalledWith('GET', '/api/me/home');
  });

  it('shows no bonus card on Available or Completed', async () => {
    const u = user();
    serveWithBonuses([bonus()], {
      chores: [chore(), chore({ id: 2, title: 'Trash', remaining: 0, approved: 1 })],
    });
    render(<MyChores kidName="Maya" />);
    await screen.findByText('Dishes');
    expect(screen.queryByText('Bonus request')).toBeNull();
    await openTab(u, 'Completed');
    expect(await screen.findByText('Trash')).toBeTruthy();
    expect(screen.queryByText('Bonus request')).toBeNull();
  });

  it('puts Search above a single card-list when both pending chores and bonuses exist', async () => {
    const u = user();
    serveWithBonuses([bonus()], { chores: [waitingChore()] });
    const { container } = render(<MyChores kidName="Maya" />);
    await openTab(u, 'Pending');
    expect(await screen.findByText('Bonus request')).toBeTruthy();
    expect(screen.getByText('Dishes')).toBeTruthy();
    const lists = container.querySelectorAll('.card-list');
    expect(lists).toHaveLength(1);
    const search = screen.getByRole('searchbox');
    expect(
      Boolean(search.compareDocumentPosition(lists[0]!) & Node.DOCUMENT_POSITION_FOLLOWING),
    ).toBe(true);
  });

  it('reloads waiting bonus requests when refresh changes', async () => {
    const u = user();
    const server = serveWithBonuses([]);
    const { rerender } = render(<MyChores kidName="Maya" refresh={0} />);
    await openTab(u, 'Pending');
    expect(await screen.findByText('Nothing is waiting for a parent.')).toBeTruthy();
    server.setBonuses([bonus({ comment: 'Shoveled snow' })]);
    rerender(<MyChores kidName="Maya" refresh={1} />);
    expect(await screen.findByText('Maya comments: Shoveled snow')).toBeTruthy();
  });

  it('cancels a waiting bonus request, guards double taps, and notifies the parent frame', async () => {
    const u = user();
    const onBonusCancelled = vi.fn();
    let finish!: () => void;
    let currentBonuses: unknown[] = [bonus()];
    mocks.api.mockImplementation((method: string) => {
      if (method === 'GET') {
        return Promise.resolve({ chores: [chore()], pendingBonusRequests: currentBonuses });
      }
      return new Promise<object>((r) => {
        finish = () => {
          currentBonuses = [];
          r({});
        };
      });
    });
    render(<MyChores kidName="Maya" onBonusCancelled={onBonusCancelled} />);
    await openTab(u, 'Pending');
    const cancel = (await screen.findByRole('button', { name: 'Cancel' })) as HTMLButtonElement;
    await u.click(cancel);
    await waitFor(() =>
      expect(mocks.api).toHaveBeenCalledWith('POST', '/api/me/bonus-requests/7/cancel'),
    );
    expect(cancel.disabled).toBe(true);
    finish();
    await waitFor(() => expect(screen.getByText('Nothing is waiting for a parent.')).toBeTruthy());
    expect(onBonusCancelled).toHaveBeenCalledTimes(1);
    expect(callsTo(mocks.api, 'POST')).toHaveLength(1);
  });

  it('removes a cancelled bonus card even when the follow-up reload fails', async () => {
    const u = user();
    let reads = 0;
    mocks.api.mockImplementation(async (method: string) => {
      if (method !== 'GET') return {};
      reads += 1;
      if (reads === 1) return { chores: [chore()], pendingBonusRequests: [bonus()] };
      throw noSignal();
    });
    render(<MyChores kidName="Maya" />);
    await openTab(u, 'Pending');
    await u.click(await screen.findByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(screen.getByText('Nothing is waiting for a parent.')).toBeTruthy());
    expect(screen.queryByText('Could not load the chores. Try again.')).toBeNull();
  });

  it('reads and cancels through the parent routes in a preview', async () => {
    const u = user();
    serveWithBonuses([bonus()]);
    render(<MyChores preview={{ id: 9, displayName: 'Maya' }} />);
    await openTab(u, 'Pending');
    await u.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(mocks.api).toHaveBeenCalledWith('GET', '/api/admin/kids/9/chores');
    expect(mocks.api).not.toHaveBeenCalledWith('GET', '/api/admin/kids/9/home');
    await waitFor(() =>
      expect(mocks.api).toHaveBeenCalledWith('POST', '/api/admin/kids/9/bonus-requests/7/cancel'),
    );
  });

  it('says a parent already decided it when the cancel is refused', async () => {
    const u = user();
    serveWithBonuses([bonus()], {
      post: async () => {
        throw new ApiError(409, 'not_pending');
      },
    });
    render(<MyChores kidName="Maya" />);
    await openTab(u, 'Pending');
    await u.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(
      await screen.findByText('A parent already decided that one, so it cannot be cancelled.'),
    ).toBeTruthy();
  });

  it('says try again when cancel fails for another reason, even if reload also fails', async () => {
    const u = user();
    let reads = 0;
    mocks.api.mockImplementation(async (method: string) => {
      if (method !== 'GET') throw new ApiError(500, 'server_error');
      reads += 1;
      if (reads === 1) return { chores: [chore()], pendingBonusRequests: [bonus()] };
      throw noSignal();
    });
    render(<MyChores kidName="Maya" />);
    await openTab(u, 'Pending');
    await u.click(await screen.findByRole('button', { name: 'Cancel' }));
    expect(await screen.findByText('Could not cancel that. Try again.')).toBeTruthy();
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.getByText('Could not cancel that. Try again.')).toBeTruthy();
  });
});
