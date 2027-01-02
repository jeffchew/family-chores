// Tests for the kid's "My progress" Overview tab (src/web/views/KidOverviewTab.tsx), rendered in
// happy-dom (ADR 0039). Only the network read (`getKidInsights`) is replaced, and ECharts is stubbed
// so each test can read the data the real chart would be given. They protect what a kid reads about
// their money: cents shown as dollars with the right sign, the streak and week-over-week wording,
// the order of every chart, the range that is asked for, and the loading, offline and error states.
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  CategoryBreakdownItem,
  KidInsightsSummary,
  SpendingBreakdownItem,
  TopChoreItem,
} from '../../../src/web/api';

const mocks = vi.hoisted(() => ({
  getKidInsights: vi.fn(),
  charts: new Map<string, unknown>(),
}));

vi.mock('../../../src/web/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/web/api')>()),
  getKidInsights: mocks.getKidInsights,
}));
vi.mock('../../../src/web/components/EChart', () => ({
  EChart: ({ ariaLabel, option }: { ariaLabel: string; option: unknown }) => {
    mocks.charts.set(ariaLabel, option);
    return <div data-testid="echart">{ariaLabel}</div>;
  },
}));

import { KidOverviewTab } from '../../../src/web/views/insights/KidOverviewTab';

/** What a chart was given. Only the parts these tests read. */
interface ChartOption {
  tooltip: { formatter?: (params: unknown) => string };
  xAxis: { data?: string[] };
  yAxis: { data?: string[] };
  series: { name: string; showSymbol?: boolean; data: unknown[] }[];
}

/** The latest option given to the chart whose label starts with this text. */
function chart(labelStart: string): ChartOption {
  const found = [...mocks.charts].filter(([label]) => label.startsWith(labelStart));
  if (found.length !== 1) {
    throw new Error(`Expected one chart starting "${labelStart}", found ${found.length}`);
  }
  return found[0]![1] as ChartOption;
}

const values = (o: ChartOption) => o.series[0]!.data;
/** A bar's value, which is a number or `{ value, itemStyle }`. */
const valueOf = (d: unknown) => (typeof d === 'number' ? d : (d as { value: number }).value);

const motivation: KidInsightsSummary['motivation'] = {
  currentStreakDays: 3,
  bestStreakDays: 5,
  completedToday: true,
  thisWeekEarnedCents: 1250,
  lastWeekEarnedCents: 1000,
  weekDeltaCents: 250,
  earnedCents: 4000,
  spentCents: 1500,
  savedCents: 2500,
  savingsRatePct: 62,
  choresDone: 8,
};

function cat(category: CategoryBreakdownItem['category'], count: number, earnedCents: number) {
  return { category, count, earnedCents } satisfies CategoryBreakdownItem;
}

function top(title: string, count: number, earnedCents: number, templateId = 1): TopChoreItem {
  return { templateId, title, category: null, count, earnedCents };
}

function spend(
  label: string,
  kind: SpendingBreakdownItem['kind'],
  count: number,
  spentCents: number,
): SpendingBreakdownItem {
  return { key: `${kind}:${label}`, label, kind, count, spentCents };
}

function insights(over: Partial<KidInsightsSummary> = {}): KidInsightsSummary {
  return {
    range: '30',
    bucketUnit: 'day',
    motivation,
    balanceHistory: { buckets: ['2026-03-02', '2026-03-03'], balancesCents: [0, 1999] },
    choresByCategory: [],
    topChores: [],
    spendingBreakdown: [],
    ...over,
  };
}

/** A read the test finishes by hand. */
function deferred() {
  let resolve: (v: KidInsightsSummary) => void = () => {};
  let reject: (e: unknown) => void = () => {};
  const promise = new Promise<KidInsightsSummary>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

type Props = React.ComponentProps<typeof KidOverviewTab>;

async function show(over: Partial<Props> = {}) {
  const result = render(<KidOverviewTab theme="g10" offline={false} {...over} />);
  await screen.findByText('Chore streak');
  return result;
}

/** The tile that holds a label such as "Chore streak". */
const tileOf = (label: string) => screen.getByText(label).parentElement as HTMLElement;

/** The tile with this heading, so its own "Count" switch is not confused with another tile's. */
const chartTile = (heading: string) =>
  screen.getByRole('heading', { name: heading }).closest<HTMLElement>('.cds--tile')!;

const user = () => userEvent.setup();

beforeEach(() => {
  vi.clearAllMocks();
  mocks.charts.clear();
  mocks.getKidInsights.mockResolvedValue(insights());
});

describe('KidOverviewTab loading and range', () => {
  it('shows progress while the first read is in flight, then the tiles', async () => {
    const read = deferred();
    mocks.getKidInsights.mockReturnValue(read.promise);
    render(<KidOverviewTab theme="g10" offline={false} />);
    expect(screen.getByText('Loading your progress')).toBeTruthy();
    expect(screen.queryByText('Chore streak')).toBeNull();
    await act(async () => read.resolve(insights()));
    expect(screen.getByText('Chore streak')).toBeTruthy();
    expect(screen.queryByText('Loading your progress')).toBeNull();
  });

  it("asks for the last 30 days of the kid's own progress first", async () => {
    await show();
    expect(mocks.getKidInsights).toHaveBeenCalledTimes(1);
    expect(mocks.getKidInsights).toHaveBeenCalledWith({ days: '30', previewKidId: undefined });
  });

  it('asks for the kid being previewed when a parent is looking', async () => {
    await show({ previewId: 7 });
    expect(mocks.getKidInsights).toHaveBeenCalledWith({ days: '30', previewKidId: 7 });
  });

  it.each([
    ['7 days', '7'],
    ['90 days', '90'],
  ])('reads again for %s when picked, and marks it selected', async (name, days) => {
    const u = user();
    await show();
    await u.click(screen.getByRole('tab', { name }));
    await waitFor(() =>
      expect(mocks.getKidInsights).toHaveBeenLastCalledWith({
        days,
        previewKidId: undefined,
      }),
    );
    expect(screen.getByRole('tab', { name }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tab', { name: '30 days' }).getAttribute('aria-selected')).toBe(
      'false',
    );
  });

  it('keeps the numbers on screen while a new range loads, instead of going blank', async () => {
    const u = user();
    await show();
    const next = deferred();
    mocks.getKidInsights.mockReturnValue(next.promise);
    await u.click(screen.getByRole('tab', { name: '7 days' }));
    expect(screen.getByText('Chore streak')).toBeTruthy();
    expect(screen.queryByText('Loading your progress')).toBeNull();
    await act(async () =>
      next.resolve(insights({ motivation: { ...motivation, earnedCents: 777 } })),
    );
    expect(tileOf('Savings rate').textContent).toContain('Earned $7.77');
  });

  it('ignores a slow answer for a range the kid already left', async () => {
    const u = user();
    const slow = deferred();
    mocks.getKidInsights.mockReturnValueOnce(slow.promise);
    render(<KidOverviewTab theme="g10" offline={false} />);
    mocks.getKidInsights.mockResolvedValue(
      insights({ motivation: { ...motivation, earnedCents: 500 } }),
    );
    await u.click(screen.getByRole('tab', { name: '7 days' }));
    await screen.findByText('Chore streak');
    await act(async () =>
      slow.resolve(insights({ motivation: { ...motivation, earnedCents: 99_900 } })),
    );
    expect(tileOf('Savings rate').textContent).toContain('Earned $5.00');
    expect(tileOf('Savings rate').textContent).not.toContain('$999.00');
  });
});

describe('KidOverviewTab offline and errors', () => {
  it('says it needs a connection and does not read, with no loading spinner', () => {
    render(<KidOverviewTab theme="g10" offline />);
    expect(screen.getByText('My progress needs a connection.')).toBeTruthy();
    expect(mocks.getKidInsights).not.toHaveBeenCalled();
    expect(screen.queryByText('Loading your progress')).toBeNull();
    expect(screen.queryByText('Chore streak')).toBeNull();
    expect(screen.getByRole('tab', { name: '30 days' })).toBeTruthy();
  });

  it('reads once the connection comes back, and drops the notice', async () => {
    const { rerender } = render(<KidOverviewTab theme="g10" offline />);
    rerender(<KidOverviewTab theme="g10" offline={false} />);
    expect(await screen.findByText('Chore streak')).toBeTruthy();
    expect(screen.queryByText('My progress needs a connection.')).toBeNull();
    expect(mocks.getKidInsights).toHaveBeenCalledTimes(1);
  });

  it('says what went wrong when the first read fails, with no numbers and no spinner', async () => {
    mocks.getKidInsights.mockRejectedValue(new Error('boom'));
    render(<KidOverviewTab theme="g10" offline={false} />);
    expect(
      await screen.findByText('Could not load your progress right now. Try again.'),
    ).toBeTruthy();
    expect(screen.queryByText('Loading your progress')).toBeNull();
    expect(screen.queryByText('Chore streak')).toBeNull();
  });

  it('keeps the last numbers and shows the error when a later range fails, then recovers', async () => {
    const u = user();
    await show();
    mocks.getKidInsights.mockRejectedValue(new Error('boom'));
    await u.click(screen.getByRole('tab', { name: '7 days' }));
    expect(
      await screen.findByText('Could not load your progress right now. Try again.'),
    ).toBeTruthy();
    expect(screen.getByText('Chore streak')).toBeTruthy();

    mocks.getKidInsights.mockResolvedValue(insights());
    await u.click(screen.getByRole('tab', { name: '30 days' }));
    await waitFor(() =>
      expect(screen.queryByText('Could not load your progress right now. Try again.')).toBeNull(),
    );
    expect(screen.getByText('Chore streak')).toBeTruthy();
  });
});

describe('KidOverviewTab streak tile', () => {
  it('shows the days and best, and "Done today!" when a chore is done today', async () => {
    mocks.getKidInsights.mockResolvedValue(insights());
    await show();
    expect(tileOf('Chore streak').textContent).toContain('3 days');
    expect(tileOf('Chore streak').textContent).toContain('Best: 5 days');
    expect(tileOf('Chore streak').textContent).toContain('Done today!');
    expect(tileOf('Chore streak').textContent).not.toContain('keep it going');
  });

  it('says one day, singular, for the streak and the best', async () => {
    mocks.getKidInsights.mockResolvedValue(
      insights({ motivation: { ...motivation, currentStreakDays: 1, bestStreakDays: 1 } }),
    );
    await show();
    expect(tileOf('Chore streak').textContent).toContain('1 day');
    expect(tileOf('Chore streak').textContent).not.toContain('1 days');
    expect(tileOf('Chore streak').textContent).toContain('Best: 1 day');
    expect(tileOf('Chore streak').textContent).not.toContain('Best: 1 days');
  });

  it('nudges to do one chore today when a streak is alive but nothing is done yet', async () => {
    mocks.getKidInsights.mockResolvedValue(
      insights({ motivation: { ...motivation, completedToday: false } }),
    );
    await show();
    expect(tileOf('Chore streak').textContent).toContain('Do 1 chore today to keep it going');
    expect(tileOf('Chore streak').textContent).not.toContain('Done today!');
  });

  it('says nothing extra when there is no streak and nothing is done today', async () => {
    mocks.getKidInsights.mockResolvedValue(
      insights({
        motivation: {
          ...motivation,
          currentStreakDays: 0,
          bestStreakDays: 2,
          completedToday: false,
        },
      }),
    );
    await show();
    expect(tileOf('Chore streak').textContent).toContain('0 days');
    expect(tileOf('Chore streak').textContent).not.toContain('keep it going');
    expect(tileOf('Chore streak').textContent).not.toContain('Done today!');
  });
});

describe('KidOverviewTab money tiles', () => {
  it('shows this week as dollars and the gain as a plus', async () => {
    await show();
    expect(tileOf('Earned this week').textContent).toContain('$12.50');
    expect(tileOf('Earned this week').textContent).toContain('+$2.50 vs. last week');
  });

  it('shows a drop with a minus and the size of the drop, not a negative amount', async () => {
    mocks.getKidInsights.mockResolvedValue(
      insights({
        motivation: {
          ...motivation,
          thisWeekEarnedCents: 875,
          lastWeekEarnedCents: 1000,
          weekDeltaCents: -125,
        },
      }),
    );
    await show();
    expect(tileOf('Earned this week').textContent).toContain('$8.75');
    expect(tileOf('Earned this week').textContent).toContain('-$1.25 vs. last week');
    expect(tileOf('Earned this week').textContent).not.toContain('$-');
  });

  it('says the same as last week when nothing changed but last week had money', async () => {
    mocks.getKidInsights.mockResolvedValue(
      insights({
        motivation: {
          ...motivation,
          thisWeekEarnedCents: 1000,
          lastWeekEarnedCents: 1000,
          weekDeltaCents: 0,
        },
      }),
    );
    await show();
    expect(tileOf('Earned this week').textContent).toContain('Same as last week');
  });

  it('encourages a start when neither week has money', async () => {
    mocks.getKidInsights.mockResolvedValue(
      insights({
        motivation: {
          ...motivation,
          thisWeekEarnedCents: 0,
          lastWeekEarnedCents: 0,
          weekDeltaCents: 0,
        },
      }),
    );
    await show();
    expect(tileOf('Earned this week').textContent).toContain('$0.00');
    expect(tileOf('Earned this week').textContent).toContain('New week — get started!');
    expect(tileOf('Earned this week').textContent).not.toContain('Same as last week');
  });

  it('shows a gain from nothing as a plus, not as a new week', async () => {
    mocks.getKidInsights.mockResolvedValue(
      insights({
        motivation: {
          ...motivation,
          thisWeekEarnedCents: 300,
          lastWeekEarnedCents: 0,
          weekDeltaCents: 300,
        },
      }),
    );
    await show();
    expect(tileOf('Earned this week').textContent).toContain('+$3.00 vs. last week');
  });

  it('shows the savings rate with what was earned and spent', async () => {
    await show();
    expect(tileOf('Savings rate').textContent).toContain('62%');
    expect(tileOf('Savings rate').textContent).toContain('Earned $40.00');
    expect(tileOf('Savings rate').textContent).toContain('Spent $15.00');
  });

  it('shows a dash when there is no rate yet, but 0% when the rate really is zero', async () => {
    mocks.getKidInsights.mockResolvedValue(
      insights({
        motivation: { ...motivation, savingsRatePct: null, earnedCents: 0, spentCents: 0 },
      }),
    );
    const { unmount } = await show();
    expect(tileOf('Savings rate').textContent).toContain('—');
    expect(tileOf('Savings rate').textContent).not.toContain('%');
    unmount();

    mocks.getKidInsights.mockResolvedValue(
      insights({
        motivation: { ...motivation, savingsRatePct: 0, earnedCents: 100, spentCents: 100 },
      }),
    );
    await show();
    expect(tileOf('Savings rate').textContent).toContain('0%');
  });
});

describe('KidOverviewTab balance chart', () => {
  it('gives the chart the balance as dollars, from cents, in order', async () => {
    mocks.getKidInsights.mockResolvedValue(
      insights({
        balanceHistory: {
          buckets: ['2026-03-02', '2026-03-03', '2026-03-04'],
          balancesCents: [0, 5, 1999],
        },
      }),
    );
    await show();
    const option = chart('My balance over time');
    expect(values(option)).toEqual([0, 0.05, 19.99]);
    expect(option.xAxis.data).toEqual(['Mar 2', 'Mar 3', 'Mar 4']);
    expect(screen.getByText('Daily total value')).toBeTruthy();
  });

  it('labels weekly points as weeks', async () => {
    mocks.getKidInsights.mockResolvedValue(
      insights({
        bucketUnit: 'week',
        balanceHistory: { buckets: ['2026-03-02'], balancesCents: [100] },
      }),
    );
    await show();
    expect(chart('My balance over time').xAxis.data).toEqual(['Wk Mar 2']);
    expect(screen.getByText('Weekly total value')).toBeTruthy();
  });

  it('shows the dots on a short history and hides them on a long one', async () => {
    const days = (n: number) =>
      Array.from({ length: n }, (_, i) => `2026-03-${String(i + 1).padStart(2, '0')}`);
    mocks.getKidInsights.mockResolvedValue(
      insights({ balanceHistory: { buckets: days(14), balancesCents: Array(14).fill(100) } }),
    );
    const { unmount } = await show();
    expect(chart('My balance over time').series[0]!.showSymbol).toBe(true);
    unmount();
    mocks.charts.clear();

    mocks.getKidInsights.mockResolvedValue(
      insights({ balanceHistory: { buckets: days(15), balancesCents: Array(15).fill(100) } }),
    );
    await show();
    expect(chart('My balance over time').series[0]!.showSymbol).toBe(false);
  });

  it('writes the tooltip balance as dollars from the plotted dollars', async () => {
    await show();
    const option = chart('My balance over time') as unknown as {
      tooltip: { valueFormatter: (v: unknown) => string };
    };
    expect(option.tooltip.valueFormatter(19.99)).toBe('$19.99');
    expect(option.tooltip.valueFormatter(0.1)).toBe('$0.10');
    expect(option.tooltip.valueFormatter(null)).toBe('$0.00');
  });
});

describe('KidOverviewTab chores by category', () => {
  const categories = [cat('cleaning', 2, 500), cat('kitchen', 5, 300), cat('learning', 5, 900)];

  it('says there are none, and draws no chart, when no chore was approved', async () => {
    await show();
    expect(screen.getByText('No approved chores in this window yet.')).toBeTruthy();
    expect([...mocks.charts.keys()].some((k) => k.startsWith('My chores by category'))).toBe(false);
  });

  it('puts the most earned at the top (last in the list) and gives dollars from cents', async () => {
    mocks.getKidInsights.mockResolvedValue(insights({ choresByCategory: categories }));
    await show();
    const option = chart('My chores by category');
    expect(option.yAxis.data).toEqual(['Kitchen', 'Cleaning', 'Learning']);
    expect(option.series[0]!.data.map(valueOf)).toEqual([3, 5, 9]);
  });

  it('orders by count, then by money, when switched to Count', async () => {
    const u = user();
    mocks.getKidInsights.mockResolvedValue(insights({ choresByCategory: categories }));
    await show();
    await u.click(within(chartTile('My chores by category')).getByRole('tab', { name: 'Count' }));
    const option = chart('My chores by category');
    expect(option.yAxis.data).toEqual(['Cleaning', 'Kitchen', 'Learning']);
    expect(option.series[0]!.data.map(valueOf)).toEqual([2, 5, 5]);
  });

  it('names a chore with no category Uncategorized', async () => {
    mocks.getKidInsights.mockResolvedValue(
      insights({ choresByCategory: [cat('uncategorized', 1, 100)] }),
    );
    await show();
    expect(chart('My chores by category').yAxis.data).toEqual(['Uncategorized']);
  });

  it('writes the tooltip with the dollars and a singular or plural chore count', async () => {
    mocks.getKidInsights.mockResolvedValue(
      insights({ choresByCategory: [cat('cleaning', 1, 250), cat('kitchen', 2, 100)] }),
    );
    await show();
    const tip = chart('My chores by category').tooltip.formatter!;
    // Listed bottom to top: Kitchen (index 0), then Cleaning (index 1).
    expect(tip([{ dataIndex: 1 }])).toBe('Cleaning<br/>$2.50 · 1 chore');
    expect(tip({ dataIndex: 0 })).toBe('Kitchen<br/>$1.00 · 2 chores');
    expect(tip([{ dataIndex: 9 }])).toBe('');
    expect(tip(null)).toBe('');
  });
});

describe('KidOverviewTab top chores', () => {
  const list = [top('Dishes', 3, 900, 1), top('Trash', 10, 500, 2)];

  it('says to finish chores when there are none', async () => {
    await show();
    expect(screen.getByText('Finish chores to see your top chores here.')).toBeTruthy();
  });

  it('lists the most earned at the top, with dollars from cents', async () => {
    mocks.getKidInsights.mockResolvedValue(insights({ topChores: list }));
    await show();
    const option = chart('My top chores by total earned');
    // The server sends most earned first. The chart draws the first row at the bottom.
    expect(option.yAxis.data).toEqual(['Trash', 'Dishes']);
    expect(values(option)).toEqual([5, 9]);
  });

  it('shows the count list in the order the server gave it, without sorting it again', async () => {
    const u = user();
    mocks.getKidInsights.mockResolvedValue(
      insights({
        topChores: list,
        topChoresByCount: [top('Dishes', 3, 900, 1), top('Trash', 10, 500, 2)],
      }),
    );
    await show();
    await u.click(within(chartTile('My top chores')).getByRole('tab', { name: 'Completions' }));
    const option = chart('My top chores by completions');
    // The chart draws the first row at the bottom, so the server's order comes out reversed.
    expect(option.yAxis.data).toEqual(['Trash', 'Dishes']);
    expect(values(option)).toEqual([10, 3]);
  });

  it('sorts by count itself when the server list is missing: count, then money, then name', async () => {
    const u = user();
    mocks.getKidInsights.mockResolvedValue(
      insights({
        topChores: [
          top('B', 2, 300, 1),
          top('A', 2, 100, 2),
          top('C', 2, 300, 3),
          top('D', 9, 50, 4),
        ],
      }),
    );
    await show();
    await u.click(within(chartTile('My top chores')).getByRole('tab', { name: 'Completions' }));
    const option = chart('My top chores by completions');
    // Best first is D, B, C, A. The chart draws the first row at the bottom, so it is reversed.
    expect(option.yAxis.data).toEqual(['A', 'C', 'B', 'D']);
    expect(values(option)).toEqual([2, 2, 2, 9]);
  });

  it('cuts a long title to 20 characters with an ellipsis, and leaves a 20-character one alone', async () => {
    const exactly20 = 'abcdefghijklmnopqrst';
    mocks.getKidInsights.mockResolvedValue(
      insights({ topChores: [top(`${exactly20}u`, 1, 100, 1), top(exactly20, 1, 50, 2)] }),
    );
    await show();
    expect(chart('My top chores by total earned').yAxis.data).toEqual([
      exactly20,
      `${exactly20.slice(0, 19)}…`,
    ]);
  });

  it('writes the tooltip with the full title, the dollars, and singular or plural completions', async () => {
    const u = user();
    mocks.getKidInsights.mockResolvedValue(
      insights({
        topChores: [top('Dishes and the whole kitchen floor', 1, 250, 1), top('Trash', 2, 100, 2)],
      }),
    );
    await show();
    // Earned view lists bottom to top: Trash (0), then the long title (1).
    const earned = chart('My top chores by total earned').tooltip.formatter!;
    expect(earned([{ dataIndex: 1 }])).toBe(
      'Dishes and the whole kitchen floor<br/>$2.50 · 1 completion',
    );
    expect(earned({ dataIndex: 0 })).toBe('Trash<br/>$1.00 · 2 completions');
    expect(earned([{ dataIndex: 7 }])).toBe('');

    await u.click(within(chartTile('My top chores')).getByRole('tab', { name: 'Completions' }));
    const count = chart('My top chores by completions').tooltip.formatter!;
    // The count view sorts Trash (2) first, so the chart lists it last: the long title is index 0.
    expect(count({ dataIndex: 0 })).toBe(
      'Dishes and the whole kitchen floor<br/>1 completion · $2.50',
    );
    expect(count({ dataIndex: 1 })).toBe('Trash<br/>2 completions · $1.00');
  });
});

describe('KidOverviewTab what I spent on', () => {
  const spending = [
    spend('Fines', 'consequence', 1, 200),
    spend('Toys', 'purchase', 3, 1500),
    spend('Gift', 'transfer', 2, 1500),
  ];

  it('celebrates when nothing was spent', async () => {
    await show();
    expect(screen.getByText('Nothing spent in this window — great saving!')).toBeTruthy();
  });

  it('puts the biggest spend at the top, breaking ties by count and then name, in dollars', async () => {
    mocks.getKidInsights.mockResolvedValue(insights({ spendingBreakdown: spending }));
    await show();
    const option = chart('What I spent on by total spent');
    // Best first is Toys (1500, 3), Gift (1500, 2), Fines (200). The chart draws it reversed.
    expect(option.yAxis.data).toEqual(['Fines', 'Gift', 'Toys']);
    expect(option.series[0]!.data.map(valueOf)).toEqual([2, 15, 15]);
  });

  it('orders by count, then money, then name, when switched to Count', async () => {
    const u = user();
    mocks.getKidInsights.mockResolvedValue(
      insights({
        spendingBreakdown: [
          spend('Zed', 'other', 2, 100),
          spend('Amy', 'other', 2, 100),
          spend('Big', 'purchase', 2, 900),
          spend('Top', 'purchase', 5, 50),
        ],
      }),
    );
    await show();
    await u.click(within(chartTile('What I spent on')).getByRole('tab', { name: 'Count' }));
    const option = chart('What I spent on by count');
    // Best first: Top (5), Big (2, $9), Amy, Zed. Reversed for the chart.
    expect(option.yAxis.data).toEqual(['Zed', 'Amy', 'Big', 'Top']);
    expect(option.series[0]!.data.map(valueOf)).toEqual([2, 2, 2, 5]);
  });

  it('cuts a long label to 20 characters with an ellipsis', async () => {
    mocks.getKidInsights.mockResolvedValue(
      insights({ spendingBreakdown: [spend('A very long reward name here', 'reward', 1, 100)] }),
    );
    await show();
    expect(chart('What I spent on by total spent').yAxis.data).toEqual(['A very long reward …']);
  });

  it('colors each kind of spending, differently in the light and dark themes', async () => {
    mocks.getKidInsights.mockResolvedValue(insights({ spendingBreakdown: spending }));
    const { unmount } = await show({ theme: 'g10' });
    const style = (o: ChartOption) =>
      o.series[0]!.data.map((d) => (d as { itemStyle: { color: string } }).itemStyle.color);
    // Fines, Gift, Toys: consequence, transfer, purchase.
    const light = style(chart('What I spent on by total spent'));
    unmount();
    mocks.charts.clear();
    await show({ theme: 'g100' });
    const dark = style(chart('What I spent on by total spent'));
    expect(light).toEqual(['#da1e28', '#1192e8', '#8a3ffc']);
    expect(dark).toEqual(['#fa4d56', '#33b1ff', '#d4bbff']);
  });

  it('draws a correction and an other in the same grey, apart from a consequence', async () => {
    mocks.getKidInsights.mockResolvedValue(
      insights({
        spendingBreakdown: [
          spend('Fix', 'correction', 1, 300),
          spend('Misc', 'other', 1, 200),
          spend('Fine', 'consequence', 1, 100),
        ],
      }),
    );
    await show();
    const colors = chart('What I spent on by total spent').series[0]!.data.map(
      (d) => (d as { itemStyle: { color: string } }).itemStyle.color,
    );
    // Reversed: Fine, Misc, Fix.
    expect(colors[1]).toBe(colors[2]);
    expect(colors[1]).not.toBe(colors[0]);
  });

  it('writes the tooltip with the dollars and singular or plural times, in both views', async () => {
    const u = user();
    mocks.getKidInsights.mockResolvedValue(
      insights({
        spendingBreakdown: [
          spend('Toys', 'purchase', 3, 1500),
          spend('Fine', 'consequence', 1, 200),
        ],
      }),
    );
    await show();
    const spent = chart('What I spent on by total spent').tooltip.formatter!;
    // Bottom to top: Fine (0), Toys (1).
    expect(spent([{ dataIndex: 1 }])).toBe('Toys<br/>$15.00 · 3 times');
    expect(spent({ dataIndex: 0 })).toBe('Fine<br/>$2.00 · 1 time');
    expect(spent([{ dataIndex: 5 }])).toBe('');

    await u.click(within(chartTile('What I spent on')).getByRole('tab', { name: 'Count' }));
    const count = chart('What I spent on by count').tooltip.formatter!;
    expect(count({ dataIndex: 1 })).toBe('Toys<br/>3 times · $15.00');
    expect(count({ dataIndex: 0 })).toBe('Fine<br/>1 time · $2.00');
  });
});
