// Tests for the parent Insights page (src/web/views/ParentInsights.tsx), rendered in happy-dom
// (ADR 0039). Only the network reads are replaced, and ECharts is stubbed so each test can read the
// data the real chart would be given. They protect what a parent reads about the household's money:
// cents shown as dollars with the right sign, the order of every chart, the date range and the kid
// that are asked for, and the loading, offline and error states. The other three tabs get one check
// each that they open and read; their own content has its own tests.
import { palettesDark, palettesLight } from '@carbon/echarts-theme';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  CategoryBreakdownItem,
  InsightsKidRef,
  ParentInsightsOverview,
  SpendingBreakdownItem,
  TopChoreItem,
} from '../../../src/web/api';

const mocks = vi.hoisted(() => ({
  getParentInsightsOverview: vi.fn(),
  getParentInvestmentInsights: vi.fn(),
  getParentAchievementsInsights: vi.fn(),
  getChatInsightsSummary: vi.fn(),
  getChatInsightsLogs: vi.fn(),
  charts: new Map<string, unknown>(),
}));

vi.mock('../../../src/web/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/web/api')>()),
  getParentInsightsOverview: mocks.getParentInsightsOverview,
  getParentInvestmentInsights: mocks.getParentInvestmentInsights,
  getParentAchievementsInsights: mocks.getParentAchievementsInsights,
  getChatInsightsSummary: mocks.getChatInsightsSummary,
  getChatInsightsLogs: mocks.getChatInsightsLogs,
}));
vi.mock('../../../src/web/components/EChart', () => ({
  EChart: ({ ariaLabel, option }: { ariaLabel: string; option: unknown }) => {
    mocks.charts.set(ariaLabel, option);
    return <div data-testid="echart">{ariaLabel}</div>;
  },
}));

import { ParentInsights } from '../../../src/web/views/insights/ParentInsights';

/** What a chart was given. Only the parts these tests read. */
interface ChartOption {
  tooltip: {
    formatter?: (params: unknown) => string;
    valueFormatter?: (v: unknown) => string;
  };
  xAxis: {
    data?: string[];
    boundaryGap?: boolean;
    minInterval?: number;
    axisLabel?: { formatter?: (v: number) => string };
  };
  yAxis: { data?: string[]; axisLabel?: { formatter?: (v: number) => string } };
  series: {
    name: string;
    showSymbol?: boolean;
    data: unknown[];
    itemStyle?: { color: string };
    lineStyle?: { color: string };
  }[];
}

/** The latest option given to the chart whose label starts with this text. */
function chart(labelStart: string): ChartOption {
  const found = [...mocks.charts].filter(([label]) => label.startsWith(labelStart));
  if (found.length !== 1) {
    throw new Error(`Expected one chart starting "${labelStart}", found ${found.length}`);
  }
  return found[0]![1] as ChartOption;
}

const hasChart = (labelStart: string) =>
  [...mocks.charts.keys()].some((label) => label.startsWith(labelStart));

const CASH_FLOW = 'Earned versus spent';
const BALANCES = 'Kid balances over time';
const CATEGORIES = 'Approved chores by category';
const TOP_EARNED = 'Top chores by total earned';
const TOP_COUNT = 'Top chores by completions';
const SPENT = 'Rewards and spending breakdown by total spent';
const SPENT_COUNT = 'Rewards and spending breakdown by count';

const values = (o: ChartOption) => o.series[0]!.data;
/** A bar's value, which is a number or `{ value, itemStyle }`. */
const valueOf = (d: unknown) => (typeof d === 'number' ? d : (d as { value: number }).value);
const colorOf = (d: unknown) => (d as { itemStyle: { color: string } }).itemStyle.color;

function kid(id: number, displayName: string, balanceCents: number, reservedCents = 0) {
  return {
    id,
    displayName,
    avatarVersion: null,
    balanceCents,
    reservedCents,
  } satisfies InsightsKidRef;
}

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

function overview(over: Partial<ParentInsightsOverview> = {}): ParentInsightsOverview {
  return {
    range: '30',
    kidId: null,
    bucketUnit: 'day',
    kids: [kid(1, 'Maya', 2000), kid(2, 'Leo', 4000, 500)],
    totals: {
      earnedCents: 4000,
      spentCents: 1500,
      netCents: 2500,
      choresDone: 8,
      currentBalanceCents: 6000,
    },
    cashFlow: [
      { key: '2026-03-02', earnedCents: 0, spentCents: 0, netCents: 0 },
      { key: '2026-03-03', earnedCents: 4000, spentCents: 1500, netCents: 2500 },
    ],
    balanceSeries: [
      { kidId: 1, displayName: 'Maya', balancesCents: [0, 2000] },
      { kidId: 2, displayName: 'Leo', balancesCents: [1000, 4000] },
    ],
    choresByCategory: [],
    topChores: [],
    spendingBreakdown: [],
    ...over,
  };
}

/** A read the test finishes by hand. */
function deferred() {
  let resolve: (v: ParentInsightsOverview) => void = () => {};
  let reject: (e: unknown) => void = () => {};
  const promise = new Promise<ParentInsightsOverview>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

type Props = React.ComponentProps<typeof ParentInsights>;

async function show(over: Partial<Props> = {}) {
  const result = render(<ParentInsights theme="g10" offline={false} {...over} />);
  await screen.findByText('Chores done');
  return result;
}

/** The tile that holds a label such as "Net change". */
const tileOf = (label: string) => screen.getByText(label).parentElement as HTMLElement;

/** The tile with this heading, so its own "Count" switch is not confused with another tile's. */
const chartTile = (heading: string) =>
  screen.getByRole('heading', { name: heading }).closest<HTMLElement>('.cds--tile')!;

const kidCard = (name: string) =>
  within(screen.getByLabelText('Kids summary')).getByRole('button', { name: new RegExp(name) });

const rangeSelect = () => screen.getByLabelText('Filter by date range');
const kidSelect = () => screen.getByLabelText('Filter by kid');

const user = () => userEvent.setup();

const LOAD_ERROR = 'Could not load insights right now. Try again.';

beforeEach(() => {
  vi.clearAllMocks();
  mocks.charts.clear();
  mocks.getParentInsightsOverview.mockResolvedValue(overview());
  // The other tabs never finish unless a test says so, so only the first read matters.
  const never = () => new Promise(() => {});
  mocks.getParentInvestmentInsights.mockImplementation(never);
  mocks.getParentAchievementsInsights.mockImplementation(never);
  mocks.getChatInsightsSummary.mockImplementation(never);
  mocks.getChatInsightsLogs.mockImplementation(never);
});

describe('ParentInsights loading, range and kid filter', () => {
  it('shows progress while the first read is in flight, then the tiles', async () => {
    const read = deferred();
    mocks.getParentInsightsOverview.mockReturnValue(read.promise);
    render(<ParentInsights theme="g10" offline={false} />);
    expect(screen.getByText('Loading insights')).toBeTruthy();
    expect(screen.queryByText('Chores done')).toBeNull();
    await act(async () => read.resolve(overview()));
    expect(screen.getByText('Chores done')).toBeTruthy();
    expect(screen.queryByText('Loading insights')).toBeNull();
  });

  it('asks for the last 30 days of every kid first', async () => {
    await show();
    expect(mocks.getParentInsightsOverview).toHaveBeenCalledTimes(1);
    expect(mocks.getParentInsightsOverview).toHaveBeenCalledWith({
      days: '30',
      kidId: undefined,
    });
    expect((rangeSelect() as HTMLSelectElement).value).toBe('30');
    expect((kidSelect() as HTMLSelectElement).value).toBe('');
  });

  it.each([
    ['1', 'Today'],
    ['yesterday', 'Yesterday'],
    ['7', 'Last 7 days'],
    ['90', 'Last 90 days'],
    ['all', 'All time'],
  ])('reads again for %s when "%s" is picked', async (days, text) => {
    const u = user();
    await show();
    await u.selectOptions(rangeSelect(), text);
    await waitFor(() =>
      expect(mocks.getParentInsightsOverview).toHaveBeenLastCalledWith({
        days,
        kidId: undefined,
      }),
    );
    expect((rangeSelect() as HTMLSelectElement).value).toBe(days);
  });

  it.each([
    ['1', 'Approved today'],
    ['yesterday', 'Approved yesterday'],
    ['7', 'Approved in last 7 days'],
    ['30', 'Approved in last 30 days'],
    ['90', 'Approved in last 90 days'],
    ['all', 'All time'],
  ])('words the chores done tile for the %s range', async (days, words) => {
    const u = user();
    await show();
    await u.selectOptions(rangeSelect(), days);
    await waitFor(() => expect(tileOf('Chores done').textContent).toContain(words));
    if (days !== '30') expect(tileOf('Chores done').textContent).not.toContain('last 30 days');
  });

  it('lists each kid in the kid filter once the first read is in, after "All kids"', async () => {
    await show();
    const options = within(kidSelect())
      .getAllByRole('option')
      .map((o) => o.textContent);
    expect(options).toEqual(['All kids', 'Maya', 'Leo']);
  });

  it('reads again for one kid when picked in the filter, and back to all kids', async () => {
    const u = user();
    await show();
    await u.selectOptions(kidSelect(), 'Leo');
    await waitFor(() =>
      expect(mocks.getParentInsightsOverview).toHaveBeenLastCalledWith({ days: '30', kidId: 2 }),
    );
    expect(kidCard('Leo').getAttribute('aria-pressed')).toBe('true');
    expect(kidCard('Maya').getAttribute('aria-pressed')).toBe('false');

    await u.selectOptions(kidSelect(), 'All kids');
    await waitFor(() =>
      expect(mocks.getParentInsightsOverview).toHaveBeenLastCalledWith({
        days: '30',
        kidId: undefined,
      }),
    );
    expect(kidCard('Leo').getAttribute('aria-pressed')).toBe('false');
  });

  it('picks a kid by tapping their card, and lets go of them with a second tap', async () => {
    const u = user();
    await show();
    await u.click(kidCard('Maya'));
    await waitFor(() =>
      expect(mocks.getParentInsightsOverview).toHaveBeenLastCalledWith({ days: '30', kidId: 1 }),
    );
    expect(kidCard('Maya').getAttribute('aria-pressed')).toBe('true');
    expect((kidSelect() as HTMLSelectElement).value).toBe('1');

    await u.click(kidCard('Maya'));
    await waitFor(() =>
      expect(mocks.getParentInsightsOverview).toHaveBeenLastCalledWith({
        days: '30',
        kidId: undefined,
      }),
    );
    expect(kidCard('Maya').getAttribute('aria-pressed')).toBe('false');
  });

  it('keeps the range when a kid is picked, and the kid when the range changes', async () => {
    const u = user();
    await show();
    await u.selectOptions(rangeSelect(), 'Last 7 days');
    await u.click(kidCard('Leo'));
    await waitFor(() =>
      expect(mocks.getParentInsightsOverview).toHaveBeenLastCalledWith({ days: '7', kidId: 2 }),
    );
    await u.selectOptions(rangeSelect(), 'All time');
    await waitFor(() =>
      expect(mocks.getParentInsightsOverview).toHaveBeenLastCalledWith({ days: 'all', kidId: 2 }),
    );
  });

  it('keeps the numbers on screen while a new range loads, instead of going blank', async () => {
    const u = user();
    await show();
    const next = deferred();
    mocks.getParentInsightsOverview.mockReturnValue(next.promise);
    await u.selectOptions(rangeSelect(), 'Last 7 days');
    expect(screen.getByText('Chores done')).toBeTruthy();
    expect(screen.queryByText('Loading insights')).toBeNull();
    await act(async () =>
      next.resolve(overview({ totals: { ...overview().totals, earnedCents: 777 } })),
    );
    expect(tileOf('Earned').textContent).toContain('$7.77');
  });

  it('ignores a slow answer for a range the parent already left', async () => {
    const u = user();
    const slow = deferred();
    mocks.getParentInsightsOverview.mockReturnValueOnce(slow.promise);
    render(<ParentInsights theme="g10" offline={false} />);
    mocks.getParentInsightsOverview.mockResolvedValue(
      overview({ totals: { ...overview().totals, earnedCents: 500 } }),
    );
    await u.selectOptions(rangeSelect(), 'Last 7 days');
    await screen.findByText('Chores done');
    await act(async () =>
      slow.resolve(overview({ totals: { ...overview().totals, earnedCents: 99_900 } })),
    );
    expect(tileOf('Earned').textContent).toContain('$5.00');
    expect(tileOf('Earned').textContent).not.toContain('$999.00');
  });
});

describe('ParentInsights offline and errors', () => {
  it('says it needs a connection and does not read, with no loading spinner', () => {
    render(<ParentInsights theme="g10" offline />);
    expect(screen.getByText('Insights need a connection.')).toBeTruthy();
    expect(mocks.getParentInsightsOverview).not.toHaveBeenCalled();
    expect(screen.queryByText('Loading insights')).toBeNull();
    expect(screen.queryByText('Chores done')).toBeNull();
    expect(rangeSelect()).toBeTruthy();
  });

  it('reads once the connection comes back, and drops the notice', async () => {
    const { rerender } = render(<ParentInsights theme="g10" offline />);
    rerender(<ParentInsights theme="g10" offline={false} />);
    expect(await screen.findByText('Chores done')).toBeTruthy();
    expect(screen.queryByText('Insights need a connection.')).toBeNull();
    expect(mocks.getParentInsightsOverview).toHaveBeenCalledTimes(1);
  });

  it('says what went wrong when the first read fails, with no numbers and no spinner', async () => {
    mocks.getParentInsightsOverview.mockRejectedValue(new Error('boom'));
    render(<ParentInsights theme="g10" offline={false} />);
    expect(await screen.findByText(LOAD_ERROR)).toBeTruthy();
    expect(screen.queryByText('Loading insights')).toBeNull();
    expect(screen.queryByText('Chores done')).toBeNull();
  });

  it('keeps the last numbers and shows the error when a later range fails, then recovers', async () => {
    const u = user();
    await show();
    mocks.getParentInsightsOverview.mockRejectedValue(new Error('boom'));
    await u.selectOptions(rangeSelect(), 'Last 7 days');
    expect(await screen.findByText(LOAD_ERROR)).toBeTruthy();
    expect(screen.getByText('Chores done')).toBeTruthy();
    expect(tileOf('Earned').textContent).toContain('$40.00');

    mocks.getParentInsightsOverview.mockResolvedValue(overview());
    await u.selectOptions(rangeSelect(), 'Last 30 days');
    await waitFor(() => expect(screen.queryByText(LOAD_ERROR)).toBeNull());
    expect(screen.getByText('Chores done')).toBeTruthy();
  });
});

describe('ParentInsights money tiles', () => {
  it('shows earned, spent, chores done and the balance as dollars from cents', async () => {
    await show();
    expect(tileOf('Earned').textContent).toContain('$40.00');
    expect(tileOf('Spent').textContent).toContain('$15.00');
    expect(tileOf('Chores done').textContent).toContain('8');
    expect(tileOf('Net change').textContent).toContain('Current balance $60.00');
  });

  it('shows a gain with a plus', async () => {
    await show();
    expect(tileOf('Net change').textContent).toContain('+$25.00');
  });

  it('shows a loss with a minus and the size of the loss, not a negative amount', async () => {
    mocks.getParentInsightsOverview.mockResolvedValue(
      overview({ totals: { ...overview().totals, netCents: -125 } }),
    );
    await show();
    expect(tileOf('Net change').textContent).toContain('-$1.25');
    expect(tileOf('Net change').textContent).not.toContain('$-');
    expect(tileOf('Net change').textContent).not.toContain('+');
  });

  it('shows no change as $0.00 with no sign', async () => {
    mocks.getParentInsightsOverview.mockResolvedValue(
      overview({ totals: { ...overview().totals, netCents: 0 } }),
    );
    await show();
    const text = tileOf('Net change').textContent!;
    expect(text).toContain('$0.00');
    expect(text).not.toContain('+$0.00');
    expect(text).not.toContain('-$0.00');
  });

  it('shows each kid with their balance, and what is held only when something is held', async () => {
    await show();
    expect(kidCard('Maya').textContent).toContain('Balance $20.00');
    expect(kidCard('Maya').textContent).not.toContain('held');
    expect(kidCard('Leo').textContent).toContain('Balance $40.00 · $5.00 held');
  });

  it('shows no kid cards when the household has no kids', async () => {
    mocks.getParentInsightsOverview.mockResolvedValue(overview({ kids: [], balanceSeries: [] }));
    await show();
    expect(screen.queryByLabelText('Kids summary')).toBeNull();
  });
});

describe('ParentInsights earned versus spent chart', () => {
  it('gives the chart earned and spent as dollars from cents, in order', async () => {
    await show();
    const option = chart(CASH_FLOW);
    expect(option.series.map((s) => s.name)).toEqual(['Earned', 'Spent']);
    expect(option.series[0]!.data).toEqual([0, 40]);
    expect(option.series[1]!.data).toEqual([0, 15]);
    expect(option.xAxis.data).toEqual(['Mar 2', 'Mar 3']);
    expect(screen.getByText(/Daily totals/)).toBeTruthy();
  });

  it('rounds odd cents to two decimals', async () => {
    mocks.getParentInsightsOverview.mockResolvedValue(
      overview({
        cashFlow: [{ key: '2026-03-02', earnedCents: 5, spentCents: 1999, netCents: 0 }],
      }),
    );
    await show();
    const option = chart(CASH_FLOW);
    expect(option.series[0]!.data).toEqual([0.05]);
    expect(option.series[1]!.data).toEqual([19.99]);
  });

  it('labels weekly points as weeks', async () => {
    mocks.getParentInsightsOverview.mockResolvedValue(
      overview({
        bucketUnit: 'week',
        cashFlow: [{ key: '2026-03-02', earnedCents: 100, spentCents: 0, netCents: 100 }],
      }),
    );
    await show();
    expect(chart(CASH_FLOW).xAxis.data).toEqual(['Wk Mar 2']);
    expect(screen.getByText(/Weekly totals/)).toBeTruthy();
    expect(screen.getByText('End-of-week balance')).toBeTruthy();
  });

  it('says sibling transfers are left out for all kids, and not for one kid', async () => {
    const u = user();
    await show();
    expect(screen.getByText(/sibling transfers excluded/)).toBeTruthy();
    await u.click(kidCard('Maya'));
    await waitFor(() => expect(screen.queryByText(/sibling transfers excluded/)).toBeNull());
    expect(screen.getByText(/Daily totals/)).toBeTruthy();
  });

  it('says there is nothing, and draws no chart, when nothing was earned or spent', async () => {
    mocks.getParentInsightsOverview.mockResolvedValue(
      overview({ totals: { ...overview().totals, earnedCents: 0, spentCents: 0, netCents: 0 } }),
    );
    await show();
    expect(screen.getByText('No earnings or spending in this window yet.')).toBeTruthy();
    expect(hasChart(CASH_FLOW)).toBe(false);
  });

  it('still draws the chart when only one of earned and spent is zero', async () => {
    mocks.getParentInsightsOverview.mockResolvedValue(
      overview({ totals: { ...overview().totals, earnedCents: 0, spentCents: 100 } }),
    );
    await show();
    expect(hasChart(CASH_FLOW)).toBe(true);
    expect(screen.queryByText('No earnings or spending in this window yet.')).toBeNull();
  });

  it('writes the axis and the tooltip as dollars', async () => {
    await show();
    const option = chart(CASH_FLOW);
    const axis = option.yAxis.axisLabel!.formatter!;
    expect(axis(5)).toBe('$5');
    expect(axis(2.5)).toBe('$2.50');
    expect(axis(-1.5)).toBe('-$1.50');
    expect(axis(0)).toBe('$0');
    expect(option.tooltip.valueFormatter!(19.99)).toBe('$19.99');
    expect(option.tooltip.valueFormatter!(0.1)).toBe('$0.10');
    expect(option.tooltip.valueFormatter!(null)).toBe('$0.00');
  });

  it('colors earned and spent differently, and differently in the light and dark themes', async () => {
    const colors = (o: ChartOption) => o.series.map((s) => s.itemStyle!.color);
    const { unmount } = await show({ theme: 'g10' });
    const light = colors(chart(CASH_FLOW));
    unmount();
    mocks.charts.clear();
    await show({ theme: 'g100' });
    const dark = colors(chart(CASH_FLOW));
    expect(light).toEqual(['#007d79', '#d02670']);
    expect(dark).toEqual(['#08bdba', '#ff7eb6']);
  });
});

describe('ParentInsights balance over time chart', () => {
  it('draws one line per kid, named, with the balance as dollars from cents, in order', async () => {
    await show();
    const option = chart(BALANCES);
    expect(option.series.map((s) => s.name)).toEqual(['Maya', 'Leo']);
    expect(option.series[0]!.data).toEqual([0, 20]);
    expect(option.series[1]!.data).toEqual([10, 40]);
    expect(option.xAxis.data).toEqual(['Mar 2', 'Mar 3']);
    expect(screen.getByText('End-of-day balance')).toBeTruthy();
  });

  it('gives each kid their own color from the theme palette, light or dark', async () => {
    const { unmount } = await show({ theme: 'g10' });
    const light = chart(BALANCES).series.map((s) => s.lineStyle!.color);
    unmount();
    mocks.charts.clear();
    await show({ theme: 'g100' });
    const dark = chart(BALANCES).series.map((s) => s.lineStyle!.color);
    expect(light).toEqual(palettesLight.categorical.slice(0, 2));
    expect(dark).toEqual(palettesDark.categorical.slice(0, 2));
  });

  it('shows the dots on a short history and hides them on a long one', async () => {
    const days = (n: number) =>
      Array.from({ length: n }, (_, i) => `2026-03-${String(i + 1).padStart(2, '0')}`);
    const flow = (n: number) =>
      days(n).map((key) => ({ key, earnedCents: 0, spentCents: 0, netCents: 0 }));
    mocks.getParentInsightsOverview.mockResolvedValue(
      overview({
        cashFlow: flow(14),
        balanceSeries: [{ kidId: 1, displayName: 'Maya', balancesCents: Array(14).fill(100) }],
      }),
    );
    const { unmount } = await show();
    expect(chart(BALANCES).series[0]!.showSymbol).toBe(true);
    unmount();
    mocks.charts.clear();

    mocks.getParentInsightsOverview.mockResolvedValue(
      overview({
        cashFlow: flow(15),
        balanceSeries: [{ kidId: 1, displayName: 'Maya', balancesCents: Array(15).fill(100) }],
      }),
    );
    await show();
    expect(chart(BALANCES).series[0]!.showSymbol).toBe(false);
  });

  it('pads the axis only when there is a single point', async () => {
    mocks.getParentInsightsOverview.mockResolvedValue(
      overview({
        cashFlow: [{ key: '2026-03-02', earnedCents: 0, spentCents: 0, netCents: 0 }],
        balanceSeries: [{ kidId: 1, displayName: 'Maya', balancesCents: [100] }],
      }),
    );
    const { unmount } = await show();
    expect(chart(BALANCES).xAxis.boundaryGap).toBe(true);
    unmount();
    mocks.charts.clear();
    mocks.getParentInsightsOverview.mockResolvedValue(overview());
    await show();
    expect(chart(BALANCES).xAxis.boundaryGap).toBe(false);
  });

  it('writes the tooltip as dollars from the plotted dollars', async () => {
    await show();
    const tip = chart(BALANCES).tooltip.valueFormatter!;
    expect(tip(19.99)).toBe('$19.99');
    expect(tip(null)).toBe('$0.00');
  });

  it('says to add a kid, and draws no chart, when there is no one to follow', async () => {
    mocks.getParentInsightsOverview.mockResolvedValue(overview({ kids: [], balanceSeries: [] }));
    await show();
    expect(screen.getByText('Add a kid to track balance trends.')).toBeTruthy();
    expect(hasChart(BALANCES)).toBe(false);
  });
});

describe('ParentInsights chores by category', () => {
  const categories = [cat('cleaning', 2, 500), cat('kitchen', 5, 300), cat('learning', 5, 900)];

  it('says there are none, and draws no chart, when no chore was approved', async () => {
    await show();
    expect(screen.getAllByText('No approved chores in this window yet.')).toHaveLength(2);
    expect(hasChart(CATEGORIES)).toBe(false);
  });

  it('puts the most earned at the top (last in the list) and gives dollars from cents', async () => {
    mocks.getParentInsightsOverview.mockResolvedValue(overview({ choresByCategory: categories }));
    await show();
    const option = chart(CATEGORIES);
    expect(option.yAxis.data).toEqual(['Kitchen', 'Cleaning', 'Learning']);
    expect(option.series[0]!.data.map(valueOf)).toEqual([3, 5, 9]);
    expect(option.series[0]!.name).toBe('Earned');
  });

  it('breaks a tie in money by the count', async () => {
    mocks.getParentInsightsOverview.mockResolvedValue(
      overview({ choresByCategory: [cat('cleaning', 1, 500), cat('kitchen', 4, 500)] }),
    );
    await show();
    // Best first is Kitchen (4), Cleaning (1). The chart draws it reversed.
    expect(chart(CATEGORIES).yAxis.data).toEqual(['Cleaning', 'Kitchen']);
  });

  it('orders by count, then by money, when switched to Count', async () => {
    const u = user();
    mocks.getParentInsightsOverview.mockResolvedValue(overview({ choresByCategory: categories }));
    await show();
    await u.click(within(chartTile('Chores by category')).getByRole('tab', { name: 'Count' }));
    const option = chart(CATEGORIES);
    expect(option.yAxis.data).toEqual(['Cleaning', 'Kitchen', 'Learning']);
    expect(option.series[0]!.data.map(valueOf)).toEqual([2, 5, 5]);
    expect(option.series[0]!.name).toBe('Chores');
  });

  it('shows whole numbers on a count axis, and dollars on a money axis', async () => {
    const u = user();
    mocks.getParentInsightsOverview.mockResolvedValue(overview({ choresByCategory: categories }));
    await show();
    expect(chart(CATEGORIES).xAxis.minInterval).toBe(0);
    expect(chart(CATEGORIES).xAxis.axisLabel!.formatter!(2.5)).toBe('$2.50');
    await u.click(within(chartTile('Chores by category')).getByRole('tab', { name: 'Count' }));
    expect(chart(CATEGORIES).xAxis.minInterval).toBe(1);
    expect(chart(CATEGORIES).xAxis.axisLabel).toBeUndefined();
  });

  it('colors each bar from the theme palette, light or dark', async () => {
    mocks.getParentInsightsOverview.mockResolvedValue(overview({ choresByCategory: categories }));
    const { unmount } = await show({ theme: 'g10' });
    const light = chart(CATEGORIES).series[0]!.data.map(colorOf);
    unmount();
    mocks.charts.clear();
    await show({ theme: 'g100' });
    const dark = chart(CATEGORIES).series[0]!.data.map(colorOf);
    expect(light).toEqual(palettesLight.categorical.slice(0, 3));
    expect(dark).toEqual(palettesDark.categorical.slice(0, 3));
  });

  it('names a chore with no category Uncategorized', async () => {
    mocks.getParentInsightsOverview.mockResolvedValue(
      overview({ choresByCategory: [cat('uncategorized', 1, 100)] }),
    );
    await show();
    expect(chart(CATEGORIES).yAxis.data).toEqual(['Uncategorized']);
  });

  it('writes the tooltip with the dollars and a singular or plural chore count', async () => {
    mocks.getParentInsightsOverview.mockResolvedValue(
      overview({ choresByCategory: [cat('cleaning', 1, 250), cat('kitchen', 2, 100)] }),
    );
    await show();
    const tip = chart(CATEGORIES).tooltip.formatter!;
    // Listed bottom to top: Kitchen (index 0), then Cleaning (index 1).
    expect(tip([{ dataIndex: 1 }])).toBe('Cleaning<br/>$2.50 · 1 chore');
    expect(tip({ dataIndex: 0 })).toBe('Kitchen<br/>$1.00 · 2 chores');
    expect(tip([{ dataIndex: 9 }])).toBe('');
    expect(tip(null)).toBe('');
  });
});

describe('ParentInsights top chores', () => {
  const list = [top('Dishes', 3, 900, 1), top('Trash', 10, 500, 2)];

  it('says there are none, and draws no chart, when nothing was approved', async () => {
    await show();
    expect(hasChart(TOP_EARNED)).toBe(false);
    expect(hasChart(TOP_COUNT)).toBe(false);
  });

  it('lists the most earned at the top, with dollars from cents', async () => {
    mocks.getParentInsightsOverview.mockResolvedValue(overview({ topChores: list }));
    await show();
    const option = chart(TOP_EARNED);
    // The server sends most earned first. The chart draws the first row at the bottom.
    expect(option.yAxis.data).toEqual(['Trash', 'Dishes']);
    expect(values(option)).toEqual([5, 9]);
    expect(option.series[0]!.name).toBe('Earned');
  });

  it('shows the count list in the order the server gave it, without sorting it again', async () => {
    const u = user();
    mocks.getParentInsightsOverview.mockResolvedValue(
      overview({
        topChores: list,
        topChoresByCount: [top('Dishes', 3, 900, 1), top('Trash', 10, 500, 2)],
      }),
    );
    await show();
    await u.click(within(chartTile('Top chores')).getByRole('tab', { name: 'Completions' }));
    const option = chart(TOP_COUNT);
    // The chart draws the first row at the bottom, so the server's order comes out reversed.
    expect(option.yAxis.data).toEqual(['Trash', 'Dishes']);
    expect(values(option)).toEqual([10, 3]);
    expect(option.series[0]!.name).toBe('Completions');
  });

  it('sorts by count itself when the server list is missing: count, then money, then name', async () => {
    const u = user();
    mocks.getParentInsightsOverview.mockResolvedValue(
      overview({
        topChores: [
          top('C', 2, 300, 3),
          top('A', 2, 100, 2),
          top('B', 2, 300, 1),
          top('D', 9, 50, 4),
        ],
      }),
    );
    await show();
    await u.click(within(chartTile('Top chores')).getByRole('tab', { name: 'Completions' }));
    const option = chart(TOP_COUNT);
    // Best first is D, B, C, A. The chart draws the first row at the bottom, so it is reversed.
    expect(option.yAxis.data).toEqual(['A', 'C', 'B', 'D']);
    expect(values(option)).toEqual([2, 2, 2, 9]);
  });

  it('uses a different color for completions than for money, and whole numbers on its axis', async () => {
    const u = user();
    mocks.getParentInsightsOverview.mockResolvedValue(overview({ topChores: list }));
    await show();
    const earnedColor = chart(TOP_EARNED).series[0]!.itemStyle!.color;
    expect(chart(TOP_EARNED).xAxis.minInterval).toBe(0);
    expect(chart(TOP_EARNED).xAxis.axisLabel!.formatter!(5)).toBe('$5');
    await u.click(within(chartTile('Top chores')).getByRole('tab', { name: 'Completions' }));
    expect(chart(TOP_COUNT).series[0]!.itemStyle!.color).not.toBe(earnedColor);
    expect(chart(TOP_COUNT).xAxis.minInterval).toBe(1);
    expect(chart(TOP_COUNT).xAxis.axisLabel).toBeUndefined();
  });

  it('cuts a long title to 20 characters with an ellipsis, and leaves a 20-character one alone', async () => {
    const exactly20 = 'abcdefghijklmnopqrst';
    mocks.getParentInsightsOverview.mockResolvedValue(
      overview({ topChores: [top(`${exactly20}u`, 1, 100, 1), top(exactly20, 1, 50, 2)] }),
    );
    await show();
    expect(chart(TOP_EARNED).yAxis.data).toEqual([exactly20, `${exactly20.slice(0, 19)}…`]);
  });

  it('writes the tooltip with the full title, the dollars, and singular or plural completions', async () => {
    const u = user();
    mocks.getParentInsightsOverview.mockResolvedValue(
      overview({
        topChores: [top('Dishes and the whole kitchen floor', 1, 250, 1), top('Trash', 2, 100, 2)],
      }),
    );
    await show();
    // Earned view lists bottom to top: Trash (0), then the long title (1).
    const earned = chart(TOP_EARNED).tooltip.formatter!;
    expect(earned([{ dataIndex: 1 }])).toBe(
      'Dishes and the whole kitchen floor<br/>$2.50 · 1 completion',
    );
    expect(earned({ dataIndex: 0 })).toBe('Trash<br/>$1.00 · 2 completions');
    expect(earned([{ dataIndex: 7 }])).toBe('');

    await u.click(within(chartTile('Top chores')).getByRole('tab', { name: 'Completions' }));
    const count = chart(TOP_COUNT).tooltip.formatter!;
    // The count view sorts Trash (2) first, so the chart lists it last: the long title is index 0.
    expect(count({ dataIndex: 0 })).toBe(
      'Dishes and the whole kitchen floor<br/>1 completion · $2.50',
    );
    expect(count({ dataIndex: 1 })).toBe('Trash<br/>2 completions · $1.00');
  });
});

describe('ParentInsights rewards and spending', () => {
  const spending = [
    spend('Fines', 'consequence', 1, 200),
    spend('Toys', 'purchase', 3, 1500),
    spend('Gift', 'transfer', 2, 1500),
  ];

  it('says there is nothing, and draws no chart, when nothing was spent', async () => {
    await show();
    expect(screen.getByText('No rewards or deductions in this window.')).toBeTruthy();
    expect(hasChart(SPENT)).toBe(false);
    expect(hasChart(SPENT_COUNT)).toBe(false);
  });

  it('puts the biggest spend at the top, breaking ties by count and then name, in dollars', async () => {
    mocks.getParentInsightsOverview.mockResolvedValue(overview({ spendingBreakdown: spending }));
    await show();
    const option = chart(SPENT);
    // Best first is Toys (1500, 3), Gift (1500, 2), Fines (200). The chart draws it reversed.
    expect(option.yAxis.data).toEqual(['Fines', 'Gift', 'Toys']);
    expect(option.series[0]!.data.map(valueOf)).toEqual([2, 15, 15]);
    expect(option.series[0]!.name).toBe('Spent');
  });

  it('breaks a tie in money and count by the name', async () => {
    mocks.getParentInsightsOverview.mockResolvedValue(
      overview({
        spendingBreakdown: [spend('Zed', 'other', 1, 100), spend('Amy', 'other', 1, 100)],
      }),
    );
    await show();
    // Best first is Amy, Zed. Reversed for the chart.
    expect(chart(SPENT).yAxis.data).toEqual(['Zed', 'Amy']);
  });

  it('orders by count, then money, then name, when switched to Count', async () => {
    const u = user();
    mocks.getParentInsightsOverview.mockResolvedValue(
      overview({
        spendingBreakdown: [
          spend('Zed', 'other', 2, 100),
          spend('Amy', 'other', 2, 100),
          spend('Big', 'purchase', 2, 900),
          spend('Top', 'purchase', 5, 50),
        ],
      }),
    );
    await show();
    await u.click(within(chartTile('Rewards & spending')).getByRole('tab', { name: 'Count' }));
    const option = chart(SPENT_COUNT);
    // Best first: Top (5), Big (2, $9), Amy, Zed. Reversed for the chart.
    expect(option.yAxis.data).toEqual(['Zed', 'Amy', 'Big', 'Top']);
    expect(option.series[0]!.data.map(valueOf)).toEqual([2, 2, 2, 5]);
    expect(option.series[0]!.name).toBe('Count');
    expect(option.xAxis.minInterval).toBe(1);
    expect(option.xAxis.axisLabel).toBeUndefined();
  });

  it('shows dollars on the money axis', async () => {
    mocks.getParentInsightsOverview.mockResolvedValue(overview({ spendingBreakdown: spending }));
    await show();
    expect(chart(SPENT).xAxis.minInterval).toBe(0);
    expect(chart(SPENT).xAxis.axisLabel!.formatter!(2.5)).toBe('$2.50');
  });

  it('cuts a long label to 20 characters with an ellipsis', async () => {
    mocks.getParentInsightsOverview.mockResolvedValue(
      overview({ spendingBreakdown: [spend('A very long reward name here', 'reward', 1, 100)] }),
    );
    await show();
    expect(chart(SPENT).yAxis.data).toEqual(['A very long reward …']);
  });

  it('colors each kind of spending, differently in the light and dark themes', async () => {
    mocks.getParentInsightsOverview.mockResolvedValue(overview({ spendingBreakdown: spending }));
    const { unmount } = await show({ theme: 'g10' });
    // Fines, Gift, Toys: consequence, transfer, purchase.
    const light = chart(SPENT).series[0]!.data.map(colorOf);
    unmount();
    mocks.charts.clear();
    await show({ theme: 'g100' });
    const dark = chart(SPENT).series[0]!.data.map(colorOf);
    expect(light).toEqual(['#da1e28', '#1192e8', '#8a3ffc']);
    expect(dark).toEqual(['#fa4d56', '#33b1ff', '#d4bbff']);
  });

  it('draws a correction and an other in the same grey, apart from a consequence', async () => {
    mocks.getParentInsightsOverview.mockResolvedValue(
      overview({
        spendingBreakdown: [
          spend('Fix', 'correction', 1, 300),
          spend('Misc', 'other', 1, 200),
          spend('Fine', 'consequence', 1, 100),
        ],
      }),
    );
    await show();
    const colors = chart(SPENT).series[0]!.data.map(colorOf);
    // Reversed: Fine, Misc, Fix.
    expect(colors[1]).toBe(colors[2]);
    expect(colors[1]).not.toBe(colors[0]);
  });

  it('colors a shop reward from the theme palette', async () => {
    mocks.getParentInsightsOverview.mockResolvedValue(
      overview({ spendingBreakdown: [spend('Movie', 'reward', 1, 500)] }),
    );
    const { unmount } = await show({ theme: 'g10' });
    expect(chart(SPENT).series[0]!.data.map(colorOf)).toEqual([palettesLight.categorical[0]]);
    unmount();
    mocks.charts.clear();
    await show({ theme: 'g100' });
    expect(chart(SPENT).series[0]!.data.map(colorOf)).toEqual([palettesDark.categorical[0]]);
  });

  it('writes the tooltip with the dollars and singular or plural times, in both views', async () => {
    const u = user();
    mocks.getParentInsightsOverview.mockResolvedValue(
      overview({
        spendingBreakdown: [
          spend('Toys', 'purchase', 3, 1500),
          spend('Fine', 'consequence', 1, 200),
        ],
      }),
    );
    await show();
    const spent = chart(SPENT).tooltip.formatter!;
    // Bottom to top: Fine (0), Toys (1).
    expect(spent([{ dataIndex: 1 }])).toBe('Toys<br/>$15.00 · 3 times');
    expect(spent({ dataIndex: 0 })).toBe('Fine<br/>$2.00 · 1 time');
    expect(spent([{ dataIndex: 5 }])).toBe('');

    await u.click(within(chartTile('Rewards & spending')).getByRole('tab', { name: 'Count' }));
    const count = chart(SPENT_COUNT).tooltip.formatter!;
    expect(count({ dataIndex: 1 })).toBe('Toys<br/>3 times · $15.00');
    expect(count({ dataIndex: 0 })).toBe('Fine<br/>1 time · $2.00');
  });
});

describe('ParentInsights tabs', () => {
  const tab = (name: string) => screen.getByRole('tab', { name });

  it('opens on Chores & money, with the four tabs in order', async () => {
    await show();
    const names = within(screen.getByRole('tablist', { name: 'Insights sections' }))
      .getAllByRole('tab')
      .map((t) => t.textContent);
    expect(names).toEqual(['Chores & money', 'Investments', 'Streaks & badges', 'Chat']);
    expect(tab('Chores & money').getAttribute('aria-selected')).toBe('true');
    expect(mocks.getParentInvestmentInsights).not.toHaveBeenCalled();
    expect(mocks.getParentAchievementsInsights).not.toHaveBeenCalled();
    expect(mocks.getChatInsightsSummary).not.toHaveBeenCalled();
  });

  it('opens Investments and reads every kid', async () => {
    const u = user();
    await show();
    await u.click(tab('Investments'));
    await waitFor(() =>
      expect(mocks.getParentInvestmentInsights).toHaveBeenCalledWith({ kidId: undefined }),
    );
    expect(tab('Investments').getAttribute('aria-selected')).toBe('true');
    expect(mocks.getParentAchievementsInsights).not.toHaveBeenCalled();
  });

  it('opens Streaks & badges and reads', async () => {
    const u = user();
    await show();
    await u.click(tab('Streaks & badges'));
    await waitFor(() => expect(mocks.getParentAchievementsInsights).toHaveBeenCalledTimes(1));
    expect(screen.getByText('Loading streaks and badges')).toBeTruthy();
    expect(mocks.getParentInvestmentInsights).not.toHaveBeenCalled();
  });

  it('opens Chat and reads the summary and the history', async () => {
    const u = user();
    await show();
    await u.click(tab('Chat'));
    await waitFor(() => expect(mocks.getChatInsightsSummary).toHaveBeenCalledTimes(1));
    expect(mocks.getChatInsightsLogs).toHaveBeenCalledTimes(1);
  });

  it('takes the household tab off the page when another tab is open, and reads it again on return', async () => {
    const u = user();
    await show();
    await u.click(tab('Streaks & badges'));
    expect(screen.queryByText('Chores done')).toBeNull();
    await u.click(tab('Chores & money'));
    expect(await screen.findByText('Chores done')).toBeTruthy();
    expect(mocks.getParentInsightsOverview).toHaveBeenCalledTimes(2);
  });

  it.each([
    ['Investments', () => mocks.getParentInvestmentInsights],
    ['Streaks & badges', () => mocks.getParentAchievementsInsights],
    ['Chat', () => mocks.getChatInsightsSummary],
  ])('does not read for %s when offline', async (name, read) => {
    const u = user();
    render(<ParentInsights theme="g10" offline />);
    await u.click(tab(name));
    expect(read()).not.toHaveBeenCalled();
    expect(tab(name).getAttribute('aria-selected')).toBe('true');
  });
});
