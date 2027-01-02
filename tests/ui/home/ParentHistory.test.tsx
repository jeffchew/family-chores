// Tests for the parent "History & ledger" screen (src/web/views/ParentHistory.tsx), rendered in
// happy-dom (ADR 0039). Only the two history requests are replaced. The screen shows the money
// that moved in the household, so these tests protect: dollar amounts with the right sign and
// colour, the balances and totals, the summary tiles, what each filter asks the Worker for, and
// the states a parent can hit (loading, empty, error, a slow answer for filters that have since
// changed).
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  HistoryKidRef,
  ParentActivityItem,
  ParentActivityResponse,
  ParentLedgerEntry,
  ParentLedgerResponse,
} from '../../../src/web/api';
import { cardOf } from '../helpers';

const mocks = vi.hoisted(() => ({ activity: vi.fn(), ledger: vi.fn() }));

vi.mock('../../../src/web/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/web/api')>()),
  getParentActivity: mocks.activity,
  getParentLedger: mocks.ledger,
}));

import { ParentHistory } from '../../../src/web/views/home/ParentHistory';

type User = ReturnType<typeof userEvent.setup>;

const MAYA: HistoryKidRef = {
  id: 4,
  displayName: 'Maya',
  avatarVersion: null,
  balanceCents: 1250,
  reservedCents: 0,
};
const LEO: HistoryKidRef = {
  id: 5,
  displayName: 'Leo',
  avatarVersion: null,
  balanceCents: 800,
  reservedCents: 300,
};

// Noon UTC on Dec 13, 2026, a day that is the same date in every household time zone in the US.
const AT = Date.UTC(2026, 11, 13, 12) / 1000;

function item(over: Partial<ParentActivityItem> = {}): ParentActivityItem {
  return {
    key: `chore-${over.id ?? 1}`,
    kind: 'chore',
    id: 1,
    kidId: 4,
    kidName: 'Maya',
    kidAvatarVersion: null,
    title: 'Dishes',
    amountCents: 250,
    icon: null,
    status: 'approved',
    at: AT,
    periodKey: null,
    dueOn: null,
    choreCategory: null,
    adjustmentCategory: null,
    bonusCategory: null,
    kidComment: null,
    reviewComment: null,
    reviewerName: null,
    actedByName: null,
    ...over,
  };
}

function activityPage(
  items: ParentActivityItem[],
  over: Partial<ParentActivityResponse> = {},
): ParentActivityResponse {
  return {
    range: '30',
    kidId: null,
    kids: [MAYA, LEO],
    total: items.length,
    truncated: false,
    items,
    ...over,
  };
}

function entry(over: Partial<ParentLedgerEntry> = {}): ParentLedgerEntry {
  return {
    id: 1,
    kidId: 4,
    kidName: 'Maya',
    kidAvatarVersion: null,
    kind: 'chore',
    ledgerType: 'chore',
    refType: 'chore_submission',
    deltaCents: 250,
    balanceAfterCents: null,
    title: 'Vacuum',
    icon: null,
    periodKey: null,
    dueOn: null,
    choreCategory: null,
    adjustmentCategory: null,
    bonusCategory: null,
    actorName: 'Dana',
    kidComment: null,
    note: null,
    createdAt: AT,
    ...over,
  };
}

function ledgerPage(
  entries: ParentLedgerEntry[],
  over: Partial<ParentLedgerResponse> = {},
): ParentLedgerResponse {
  return {
    range: '30',
    kidId: null,
    kids: [MAYA, LEO],
    summary: {
      inCents: 0,
      outCents: 0,
      netCents: 0,
      currentBalanceCents: 2050,
      reservedCents: 300,
    },
    total: entries.length,
    truncated: false,
    entries,
    ...over,
  };
}

/** Params of the latest call. */
const lastActivity = () => mocks.activity.mock.lastCall![0] as Record<string, unknown>;
const lastLedger = () => mocks.ledger.mock.lastCall![0] as Record<string, unknown>;

/** Renders the screen and waits for the first Activity answer. */
async function show(initialKidId?: number) {
  render(<ParentHistory initialKidId={initialKidId} />);
  await waitFor(() => expect(screen.queryByText('Loading activity')).toBeNull());
}

async function openLedger(user: User) {
  await user.click(screen.getByRole('tab', { name: 'Ledger' }));
  await waitFor(() => expect(screen.queryByText('Loading ledger')).toBeNull());
}

const choose = (user: User, label: string, option: string) =>
  user.selectOptions(screen.getByLabelText(label), option);

/** The text of one card, by its title. */
const textOf = (title: string) => cardOf(title).textContent ?? '';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.activity.mockResolvedValue(activityPage([item()]));
  mocks.ledger.mockResolvedValue(ledgerPage([entry()]));
});

describe('ParentHistory activity', () => {
  it('shows progress, then the first page of the last 30 days for everyone', async () => {
    let finish: (v: ParentActivityResponse) => void = () => {};
    mocks.activity.mockReturnValue(new Promise((r) => (finish = r)));
    render(<ParentHistory />);
    expect(screen.getByText('Loading activity')).toBeTruthy();
    expect(screen.queryByText('Dishes')).toBeNull();
    finish(activityPage([item()]));
    expect(await screen.findByText('Dishes')).toBeTruthy();
    expect(screen.queryByText('Loading activity')).toBeNull();
    expect(mocks.activity).toHaveBeenCalledTimes(1);
    expect(lastActivity()).toEqual({
      days: '30',
      kidId: undefined,
      kind: 'all',
      status: 'all',
      choreDay: false,
      q: '',
      limit: 20,
      offset: 0,
    });
    expect(mocks.ledger).not.toHaveBeenCalled();
  });

  it('counts the items, in the singular for one', async () => {
    await show();
    expect(screen.getByText('1 item')).toBeTruthy();
  });

  it('counts the items, in the plural otherwise, and says when the list was cut short', async () => {
    mocks.activity.mockResolvedValue(
      activityPage([item(), item({ id: 2, title: 'Trash' })], { total: 300, truncated: true }),
    );
    await show();
    expect(screen.getByText('300 items (showing most recent records)')).toBeTruthy();
  });

  it('says so when nothing matches, and offers no paging', async () => {
    mocks.activity.mockResolvedValue(activityPage([]));
    await show();
    expect(screen.getByText('No activity matches these filters.')).toBeTruthy();
    expect(screen.getByText('0 items')).toBeTruthy();
    expect(screen.queryByLabelText('Items per page:')).toBeNull();
  });

  it('says so when the first load fails', async () => {
    mocks.activity.mockRejectedValue(new TypeError('Failed to fetch'));
    render(<ParentHistory />);
    expect(await screen.findByText('Could not load activity history. Try again.')).toBeTruthy();
    expect(screen.queryByText('Loading activity')).toBeNull();
    expect(screen.queryByText(/items?$/)).toBeNull();
  });

  it('keeps the list on screen, with the error, when a later load fails', async () => {
    const user = userEvent.setup();
    await show();
    mocks.activity.mockRejectedValue(new TypeError('Failed to fetch'));
    await choose(user, 'Filter by date range', 'Last 7 days');
    expect(await screen.findByText('Could not load activity history. Try again.')).toBeTruthy();
    expect(screen.getByText('Dishes')).toBeTruthy();
  });

  it('shows Updating over the old list while new filters load', async () => {
    const user = userEvent.setup();
    await show();
    let finish: (v: ParentActivityResponse) => void = () => {};
    mocks.activity.mockReturnValue(new Promise((r) => (finish = r)));
    await choose(user, 'Filter by date range', 'Last 7 days');
    expect(await screen.findByText('Updating')).toBeTruthy();
    expect(screen.getByText('Dishes')).toBeTruthy();
    finish(activityPage([item({ id: 2, title: 'Trash' })]));
    expect(await screen.findByText('Trash')).toBeTruthy();
    expect(screen.queryByText('Updating')).toBeNull();
    expect(screen.queryByText('Dishes')).toBeNull();
  });

  it('ignores a slow answer for filters that have since changed', async () => {
    const user = userEvent.setup();
    let late: (v: ParentActivityResponse) => void = () => {};
    mocks.activity.mockReturnValueOnce(new Promise((r) => (late = r)));
    render(<ParentHistory />);
    mocks.activity.mockResolvedValue(activityPage([item({ id: 2, title: 'Trash' })]));
    await choose(user, 'Filter by date range', 'Last 7 days');
    expect(await screen.findByText('Trash')).toBeTruthy();
    late(activityPage([item({ id: 3, title: 'Stale chore' })]));
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText('Stale chore')).toBeNull();
    expect(screen.getByText('Trash')).toBeTruthy();
  });
});

describe('ParentHistory activity cards', () => {
  it('shows a paid chore as money in, with who approved it and what both people said', async () => {
    mocks.activity.mockResolvedValue(
      activityPage([
        item({
          reviewerName: 'Dana',
          reviewComment: 'Nice and clean',
          kidComment: 'Did it twice',
          choreCategory: 'kitchen',
        }),
      ]),
    );
    await show();
    const text = textOf('Dishes');
    expect(text).toContain('Maya');
    expect(text).toContain('+$2.50');
    expect(text).toContain('Chore');
    expect(text).toContain('Kitchen');
    expect(text).toContain('Approved');
    expect(text).toContain('Approved by Dana');
    expect(text).toContain('Dana comments: Nice and clean');
    expect(text).toContain('Maya comments: Did it twice');
  });

  it('shows a rejected chore with who rejected it and no plus sign on a zero', async () => {
    mocks.activity.mockResolvedValue(
      activityPage([item({ status: 'rejected', amountCents: 0, reviewerName: 'Dana' })]),
    );
    await show();
    const text = textOf('Dishes');
    expect(text).toContain('Not approved');
    expect(text).toContain('Rejected by Dana');
    expect(text).toContain('$0.00');
    expect(text).not.toContain('+$0.00');
    expect(text).not.toContain('-$0.00');
  });

  it('shows a pending chore as awaiting approval with no reviewer', async () => {
    mocks.activity.mockResolvedValue(activityPage([item({ status: 'pending', amountCents: 400 })]));
    await show();
    const text = textOf('Dishes');
    expect(text).toContain('Awaiting approval');
    expect(text).toContain('+$4.00');
    expect(text).not.toMatch(/(Approved|Rejected) by/);
  });

  it('shows money spent on a reward as negative', async () => {
    mocks.activity.mockResolvedValue(
      activityPage([
        item({ kind: 'reward', title: 'Movie night', amountCents: -1500, reviewerName: 'Dana' }),
      ]),
    );
    await show();
    const text = textOf('Movie night');
    expect(text).toContain('-$15.00');
    expect(text).toContain('Reward');
  });

  it('shows an adjustment with its reason and who made it, and no approval status', async () => {
    mocks.activity.mockResolvedValue(
      activityPage([
        item({
          kind: 'adjustment',
          title: 'Birthday money',
          amountCents: 2000,
          adjustmentCategory: 'bonus',
          reviewerName: 'Dana',
          reviewComment: 'From Grandma',
        }),
      ]),
    );
    await show();
    const text = textOf('Birthday money');
    expect(text).toContain('+$20.00');
    expect(text).toContain('Adjustment');
    expect(text).toContain('Bonus / gift');
    expect(text).toContain('By Dana');
    expect(text).toContain('From Grandma');
    expect(text).not.toContain('Dana comments');
    expect(text).not.toContain('Approved');
    expect(text).not.toContain('Awaiting approval');
  });

  it('shows a bonus request with its category', async () => {
    mocks.activity.mockResolvedValue(
      activityPage([item({ kind: 'bonus', title: 'Found coins', bonusCategory: 'coins_cash' })]),
    );
    await show();
    expect(textOf('Found coins')).toContain('Coins & cash');
  });

  it('shows a transfer between two kids as an unsigned amount naming both', async () => {
    mocks.activity.mockResolvedValue(
      activityPage([
        item({
          kind: 'transfer',
          title: 'Sent money',
          amountCents: -500,
          transferDirection: 'between',
          kidName: 'Maya',
          otherKidName: 'Leo',
        }),
      ]),
    );
    await show();
    const text = textOf('Sent money');
    expect(text).toContain('Maya to Leo');
    expect(text).toContain('$5.00');
    expect(text).not.toContain('-$5.00');
    expect(text).toContain('Transfer');
  });

  it('credits a received transfer comment to the other kid', async () => {
    mocks.activity.mockResolvedValue(
      activityPage([
        item({
          kind: 'transfer',
          title: 'Got money',
          amountCents: 500,
          transferDirection: 'received',
          kidName: 'Leo',
          otherKidName: 'Maya',
          kidComment: 'For the game',
        }),
      ]),
    );
    await show();
    expect(textOf('Got money')).toContain('Maya comments: For the game');
  });

  it('credits a sent transfer comment to the sender', async () => {
    mocks.activity.mockResolvedValue(
      activityPage([
        item({
          kind: 'transfer',
          title: 'Sent money',
          amountCents: -500,
          transferDirection: 'sent',
          kidName: 'Maya',
          otherKidName: 'Leo',
          kidComment: 'For the game',
        }),
      ]),
    );
    await show();
    expect(textOf('Sent money')).toContain('Maya comments: For the game');
  });

  it.each([
    ['pending', 'Active', 'Opened by Dana', '$30.00'],
    ['approved', 'Redeemed', 'Redeemed by Dana', '+$30.00'],
    ['rejected', 'Cancelled', 'Cancelled by Dana', '+$30.00'],
  ] as const)('shows an investment that is %s as %s', async (status, tag, byLine, amount) => {
    mocks.activity.mockResolvedValue(
      activityPage([
        item({
          kind: 'investment',
          title: 'Index fund',
          amountCents: 3000,
          status,
          actedByName: 'Dana',
          reviewComment: 'Held to the end',
        }),
      ]),
    );
    await show();
    const text = textOf('Index fund');
    expect(text).toContain(tag);
    expect(text).toContain(byLine);
    expect(text).toContain(amount);
    expect(text).toContain('Held to the end');
    expect(text).not.toContain('Dana comments');
    if (status === 'pending') expect(text).not.toContain('+$30.00');
  });

  it('prefers the reviewer over the person who opened an investment', async () => {
    mocks.activity.mockResolvedValue(
      activityPage([
        item({
          kind: 'investment',
          title: 'Index fund',
          status: 'approved',
          actedByName: 'Maya',
          reviewerName: 'Dana',
        }),
      ]),
    );
    await show();
    expect(textOf('Index fund')).toContain('Redeemed by Dana');
  });

  it('names the day a chore is for, and flags one that was sent on a later day', async () => {
    mocks.activity.mockResolvedValue(
      activityPage([
        item({
          title: 'Late chore',
          periodKey: '2026-12-10',
          dueOn: '2026-12-10',
          reviewerName: 'Dana',
        }),
        item({
          id: 2,
          title: 'Same day chore',
          periodKey: '2026-12-13',
          dueOn: '2026-12-13',
          reviewerName: 'Dana',
        }),
      ]),
    );
    await show();
    expect(textOf('Late chore')).toContain('For Thu, Dec 10');
    expect(textOf('Late chore')).toContain('Approved');
    expect(textOf('Late chore')).toContain('For an earlier day');
    expect(textOf('Same day chore')).toContain('For Sun, Dec 13');
    expect(textOf('Same day chore')).not.toContain('For an earlier day');
  });

  it('words the subtitle by what happened to the chore', async () => {
    mocks.activity.mockResolvedValue(
      activityPage([
        item({ title: 'A', periodKey: '2026-12-13', dueOn: '2026-12-13', status: 'approved' }),
        item({
          id: 2,
          title: 'B',
          periodKey: '2026-12-13',
          dueOn: '2026-12-13',
          status: 'rejected',
        }),
        item({
          id: 3,
          title: 'C',
          periodKey: '2026-12-13',
          dueOn: '2026-12-13',
          status: 'pending',
        }),
      ]),
    );
    await show();
    expect(textOf('A')).toContain('· Approved Dec 13');
    expect(textOf('B')).toContain('· Reviewed Dec 13');
    expect(textOf('C')).toContain('· Sent Dec 13');
  });
});

describe('ParentHistory kid filter', () => {
  it('shows each kid with their balance and any held money, and the household total', async () => {
    await show();
    const all = screen.getByRole('button', { name: /All kids/ });
    expect(all.textContent).toContain('Total $20.50');
    expect(all.getAttribute('aria-pressed')).toBe('true');
    const maya = screen.getByRole('button', { name: /Maya/ });
    expect(maya.textContent).toContain('Balance $12.50');
    expect(maya.textContent).not.toContain('held');
    expect(screen.getByRole('button', { name: /Leo/ }).textContent).toContain(
      'Balance $8.00 · $3.00 held',
    );
  });

  it('shows no kid filter until the Worker has listed the kids', async () => {
    mocks.activity.mockResolvedValue(activityPage([item()], { kids: [] }));
    await show();
    expect(screen.queryByRole('button', { name: /All kids/ })).toBeNull();
  });

  it('asks for one kid, and back to everyone when that kid is tapped again', async () => {
    const user = userEvent.setup();
    await show();
    await user.click(screen.getByRole('button', { name: /Leo/ }));
    await waitFor(() => expect(lastActivity().kidId).toBe(5));
    expect(screen.getByRole('button', { name: /Leo/ }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: /All kids/ }).getAttribute('aria-pressed')).toBe(
      'false',
    );
    await user.click(screen.getByRole('button', { name: /Leo/ }));
    await waitFor(() => expect(lastActivity().kidId).toBeUndefined());
  });

  it('All kids clears the choice', async () => {
    const user = userEvent.setup();
    await show(4);
    await user.click(screen.getByRole('button', { name: /All kids/ }));
    await waitFor(() => expect(lastActivity().kidId).toBeUndefined());
  });

  it('starts on the kid a parent jumped here from', async () => {
    await show(4);
    expect(mocks.activity.mock.calls[0]![0]).toMatchObject({ kidId: 4 });
    expect(screen.getByRole('button', { name: /Maya/ }).getAttribute('aria-pressed')).toBe('true');
  });
});

describe('ParentHistory filters', () => {
  it('asks for the range, type and status chosen, and only sends filters that narrow', async () => {
    const user = userEvent.setup();
    await show();
    await choose(user, 'Filter by date range', 'Last 7 days');
    await waitFor(() => expect(lastActivity().days).toBe('7'));
    await choose(user, 'Filter by type', 'Transfers');
    await waitFor(() => expect(lastActivity().kind).toBe('transfer'));
    await choose(user, 'Filter by status', 'Awaiting approval');
    await waitFor(() => expect(lastActivity().status).toBe('pending'));
    expect(lastActivity()).toMatchObject({ days: '7', kind: 'transfer', status: 'pending' });
  });

  it.each([
    ['Today', '1'],
    ['Yesterday', 'yesterday'],
    ['Last 90 days', '90'],
    ['All time', 'all'],
  ])('offers %s as the range %s', async (label, days) => {
    const user = userEvent.setup();
    await show();
    await choose(user, 'Filter by date range', label);
    await waitFor(() => expect(lastActivity().days).toBe(days));
  });

  it('searches by what was typed, after a short pause, trimmed', async () => {
    const user = userEvent.setup();
    await show();
    await user.type(screen.getByRole('searchbox', { name: 'Search history' }), '  dish ');
    // Typing alone does not send a request for every key.
    expect(mocks.activity.mock.calls.every((c) => (c[0] as { q: string }).q === '')).toBe(true);
    await waitFor(() => expect(lastActivity().q).toBe('dish'));
  });

  it('clears the search at once', async () => {
    const user = userEvent.setup();
    await show();
    await user.type(screen.getByRole('searchbox', { name: 'Search history' }), 'dish');
    await waitFor(() => expect(lastActivity().q).toBe('dish'));
    await user.click(screen.getByRole('button', { name: 'Clear search' }));
    await waitFor(() => expect(lastActivity().q).toBe(''));
    expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('');
  });

  it('can show chores by the day they are for, which limits the list to chores', async () => {
    const user = userEvent.setup();
    await show();
    await choose(user, 'Filter by type', 'Rewards');
    await waitFor(() => expect(lastActivity().kind).toBe('reward'));
    const type = screen.getByLabelText('Filter by type') as HTMLSelectElement;
    expect(type.disabled).toBe(false);
    await user.click(screen.getByRole('switch', { name: /Show chores by/ }));
    await waitFor(() => expect(lastActivity().choreDay).toBe(true));
    expect(type.disabled).toBe(true);
    expect(type.value).toBe('chore');
    expect(await screen.findByText('1 item · Chores only, by the day they are for')).toBeTruthy();
    await user.click(screen.getByRole('switch', { name: /Show chores by/ }));
    await waitFor(() => expect(lastActivity().choreDay).toBe(false));
    expect(type.disabled).toBe(false);
    expect(type.value).toBe('reward');
  });
});

describe('ParentHistory paging', () => {
  const many = (n: number) =>
    activityPage(
      Array.from({ length: n }, (_v, i) => item({ id: i + 1, title: `Chore ${i + 1}` })),
      { total: 45 },
    );

  it('asks for the next page by offset and stays there past the search debounce window', async () => {
    const user = userEvent.setup();
    mocks.activity.mockResolvedValue(many(20));
    await show();
    await user.click(screen.getByLabelText('Next page'));
    await waitFor(() => expect(lastActivity()).toMatchObject({ limit: 20, offset: 20 }));
    await new Promise((r) => setTimeout(r, 300));
    expect(lastActivity()).toMatchObject({ limit: 20, offset: 20 });
    expect(mocks.activity).toHaveBeenCalledTimes(2);
  });

  it('goes back to the first page when a filter changes', async () => {
    const user = userEvent.setup();
    mocks.activity.mockResolvedValue(many(20));
    await show();
    await user.click(screen.getByLabelText('Next page'));
    await waitFor(() => expect(lastActivity().offset).toBe(20));
    await choose(user, 'Filter by date range', 'All time');
    await waitFor(() => expect(lastActivity()).toMatchObject({ days: 'all', offset: 0 }));
  });

  it('goes back to the first page when the page size changes', async () => {
    const user = userEvent.setup();
    mocks.activity.mockResolvedValue(many(20));
    await show();
    await user.click(screen.getByLabelText('Next page'));
    await waitFor(() => expect(lastActivity().offset).toBe(20));
    await user.selectOptions(screen.getByLabelText('Items per page:'), '50');
    await waitFor(() => expect(lastActivity()).toMatchObject({ limit: 50, offset: 0 }));
  });

  it('goes back to the first page when a kid is chosen', async () => {
    const user = userEvent.setup();
    mocks.activity.mockResolvedValue(many(20));
    await show();
    await user.click(screen.getByLabelText('Next page'));
    await waitFor(() => expect(lastActivity().offset).toBe(20));
    await user.click(screen.getByRole('button', { name: /Maya/ }));
    await waitFor(() => expect(lastActivity()).toMatchObject({ kidId: 4, offset: 0 }));
  });
});

describe('ParentHistory ledger', () => {
  it('opens on the Activity tab and loads the ledger only when asked', async () => {
    const user = userEvent.setup();
    await show();
    expect(screen.getByRole('tab', { name: 'Activity' }).getAttribute('aria-selected')).toBe(
      'true',
    );
    expect(mocks.ledger).not.toHaveBeenCalled();
    await openLedger(user);
    expect(screen.getByRole('tab', { name: 'Ledger' }).getAttribute('aria-selected')).toBe('true');
    expect(lastLedger()).toEqual({
      days: '30',
      kidId: undefined,
      kind: 'all',
      q: '',
      limit: 20,
      offset: 0,
    });
  });

  it('shows progress while the ledger loads', async () => {
    const user = userEvent.setup();
    await show();
    mocks.ledger.mockReturnValue(new Promise(() => {}));
    await user.click(screen.getByRole('tab', { name: 'Ledger' }));
    expect(await screen.findByText('Loading ledger')).toBeTruthy();
  });

  it('carries the filters over but not the activity-only ones', async () => {
    const user = userEvent.setup();
    await show(5);
    await choose(user, 'Filter by date range', 'Last 90 days');
    await choose(user, 'Filter by type', 'Rewards');
    await choose(user, 'Filter by status', 'Approved');
    await user.click(screen.getByRole('switch', { name: /Show chores by/ }));
    await openLedger(user);
    expect(lastLedger()).toEqual({
      days: '90',
      kidId: 5,
      kind: 'reward',
      q: '',
      limit: 20,
      offset: 0,
    });
  });

  it('hides the status filter and the chore-day switch on the ledger', async () => {
    const user = userEvent.setup();
    await show();
    expect(screen.getByLabelText('Filter by status')).toBeTruthy();
    expect(screen.getByRole('switch', { name: /Show chores by/ })).toBeTruthy();
    await openLedger(user);
    expect(screen.queryByLabelText('Filter by status')).toBeNull();
    expect(screen.queryByRole('switch')).toBeNull();
  });

  it('shows money in, money out, net and the current balance from the Worker', async () => {
    const user = userEvent.setup();
    mocks.ledger.mockResolvedValue(
      ledgerPage([entry()], {
        summary: {
          inCents: 1200,
          outCents: 450,
          netCents: 750,
          currentBalanceCents: 2050,
          reservedCents: 300,
        },
      }),
    );
    await show();
    await openLedger(user);
    const tile = (label: string) => screen.getByText(label).parentElement!.textContent ?? '';
    expect(tile('Money in')).toContain('+$12.00');
    expect(tile('Money out')).toContain('-$4.50');
    expect(tile('Net change')).toContain('+$7.50');
    expect(tile('Current balance')).toContain('$20.50');
    expect(tile('Current balance')).toContain('$3.00 held');
  });

  it('shows a net loss with a minus, nothing out as $0.00, and no held money as available', async () => {
    const user = userEvent.setup();
    mocks.ledger.mockResolvedValue(
      ledgerPage([entry()], {
        summary: {
          inCents: 0,
          outCents: 0,
          netCents: -300,
          currentBalanceCents: 500,
          reservedCents: 0,
        },
      }),
    );
    await show();
    await openLedger(user);
    const tile = (label: string) => screen.getByText(label).parentElement!.textContent ?? '';
    expect(tile('Money in')).toContain('$0.00');
    expect(tile('Money in')).not.toContain('+$0.00');
    expect(tile('Money out')).toContain('$0.00');
    expect(tile('Money out')).not.toContain('-$0.00');
    expect(tile('Net change')).toContain('-$3.00');
    expect(tile('Current balance')).toContain('Available now');
    expect(tile('Current balance')).not.toContain('held');
  });

  it('shows each entry with its sign, who made it and the notes', async () => {
    const user = userEvent.setup();
    mocks.ledger.mockResolvedValue(
      ledgerPage([
        entry({ note: 'Looks good', kidComment: 'Hard one', choreCategory: 'cleaning' }),
        entry({
          id: 2,
          title: 'Movie night',
          kind: 'reward',
          deltaCents: -1500,
          actorName: 'Maya',
          note: 'Picked it',
        }),
        entry({
          id: 3,
          title: 'Fine',
          kind: 'adjustment',
          deltaCents: -200,
          actorName: 'Dana',
          note: 'Left shoes out',
        }),
      ]),
    );
    await show();
    await openLedger(user);
    const vacuum = textOf('Vacuum');
    expect(vacuum).toContain('+$2.50');
    expect(vacuum).toContain('Cleaning');
    expect(vacuum).toContain('By Dana');
    expect(vacuum).toContain('Dana comments: Looks good');
    expect(vacuum).toContain('Maya comments: Hard one');
    const movie = textOf('Movie night');
    expect(movie).toContain('-$15.00');
    expect(movie).toContain('Reward');
    expect(movie).toContain('Maya comments: Picked it');
    const fine = textOf('Fine');
    expect(fine).toContain('-$2.00');
    expect(fine).toContain('Left shoes out');
    expect(fine).not.toContain('comments: Left shoes out');
  });

  it('shows the running balance only on entries that have one', async () => {
    const user = userEvent.setup();
    mocks.ledger.mockResolvedValue(
      ledgerPage([
        entry({ title: 'With balance', balanceAfterCents: 1250 }),
        entry({ id: 2, title: 'Without balance', balanceAfterCents: null }),
        entry({ id: 3, title: 'Empty balance', balanceAfterCents: 0 }),
      ]),
    );
    await show();
    await openLedger(user);
    expect(textOf('With balance')).toContain('Balance $12.50');
    expect(textOf('Without balance')).not.toContain('Balance');
    expect(textOf('Empty balance')).toContain('Balance $0.00');
  });

  it('words a chore entry as paid, with the day it is for and the earlier-day flag', async () => {
    const user = userEvent.setup();
    mocks.ledger.mockResolvedValue(
      ledgerPage([
        entry({ title: 'Late chore', periodKey: '2026-12-10', dueOn: '2026-12-10' }),
        entry({ id: 2, title: 'Same day', periodKey: '2026-12-13', dueOn: '2026-12-13' }),
      ]),
    );
    await show();
    await openLedger(user);
    expect(textOf('Late chore')).toContain('For Thu, Dec 10 · Paid Dec 13');
    expect(textOf('Late chore')).toContain('For an earlier day');
    expect(textOf('Same day')).not.toContain('For an earlier day');
  });

  it('counts the entries, and says when the list was cut short', async () => {
    const user = userEvent.setup();
    await show();
    await openLedger(user);
    expect(screen.getByText(/^1 ledger entry · Select a kid above/)).toBeTruthy();

    mocks.ledger.mockResolvedValue(
      ledgerPage([entry(), entry({ id: 2 })], { total: 80, truncated: true }),
    );
    await user.click(screen.getByRole('button', { name: /Maya/ }));
    expect(await screen.findByText('80 ledger entries (showing most recent records)')).toBeTruthy();
  });

  it('only suggests choosing a kid for the running balance while everyone is shown', async () => {
    const user = userEvent.setup();
    await show(4);
    await openLedger(user);
    expect(screen.getByText('1 ledger entry')).toBeTruthy();
    expect(screen.queryByText(/Select a kid above/)).toBeNull();
  });

  it('says so when nothing matches', async () => {
    const user = userEvent.setup();
    mocks.ledger.mockResolvedValue(ledgerPage([]));
    await show();
    await openLedger(user);
    expect(screen.getByText('No settled ledger entries match these filters.')).toBeTruthy();
    expect(
      screen.getByText('0 ledger entries · Select a kid above to see running balance'),
    ).toBeTruthy();
  });

  it('says so when the ledger fails to load', async () => {
    const user = userEvent.setup();
    mocks.ledger.mockRejectedValue(new TypeError('Failed to fetch'));
    await show();
    await user.click(screen.getByRole('tab', { name: 'Ledger' }));
    expect(await screen.findByText('Could not load money ledger. Try again.')).toBeTruthy();
    expect(screen.queryByText('Money in')).toBeNull();
  });

  it('asks for the next page of the ledger by offset', async () => {
    const user = userEvent.setup();
    mocks.ledger.mockResolvedValue(
      ledgerPage(
        Array.from({ length: 20 }, (_v, i) => entry({ id: i + 1, title: `Entry ${i + 1}` })),
        { total: 45 },
      ),
    );
    await show();
    await openLedger(user);
    await user.click(within(screen.getByRole('tabpanel')).getByLabelText('Next page'));
    await waitFor(() => expect(lastLedger()).toMatchObject({ limit: 20, offset: 20 }));
  });

  it('goes back to the first page of Activity when the tabs are switched', async () => {
    const user = userEvent.setup();
    mocks.activity.mockResolvedValue(
      activityPage(
        Array.from({ length: 20 }, (_v, i) => item({ id: i + 1, title: `Chore ${i + 1}` })),
        { total: 45 },
      ),
    );
    await show();
    await user.click(screen.getByLabelText('Next page'));
    await waitFor(() => expect(lastActivity().offset).toBe(20));
    await openLedger(user);
    expect(lastLedger().offset).toBe(0);
    await user.click(screen.getByRole('tab', { name: 'Activity' }));
    await waitFor(() => expect(lastActivity().offset).toBe(0));
  });
});
