// Tests for the Investments tabs on Parent Insights and on the kid's "My progress"
// (src/web/views/InvestmentInsights.tsx), rendered in happy-dom (ADR 0039). Only the network reads
// are replaced, and ECharts is stubbed so each test can read the data the real chart would be
// given. They protect what is read about Savings and Time Vault money: cents shown as dollars, the
// bonus and the payout of each vault, the ready, redeemed and cancelled wording, the kid filter, and
// the loading, offline and error states. The savings-goal card has its own file
// (InvestmentInsightsGoals.test.tsx).
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  InsightsKidRef,
  InvestmentDurationBreakdown,
  InvestmentInsightItem,
  KidInvestmentInsights,
  KidInvestmentSplit,
  ParentInvestmentInsights,
} from '../../../src/web/api';

const mocks = vi.hoisted(() => ({
  getParentInvestmentInsights: vi.fn(),
  getKidInvestmentInsights: vi.fn(),
  charts: new Map<string, unknown>(),
}));

vi.mock('../../../src/web/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/web/api')>()),
  getParentInvestmentInsights: mocks.getParentInvestmentInsights,
  getKidInvestmentInsights: mocks.getKidInvestmentInsights,
}));
vi.mock('../../../src/web/components/EChart', () => ({
  EChart: ({ ariaLabel, option }: { ariaLabel: string; option: unknown }) => {
    mocks.charts.set(ariaLabel, option);
    return <div data-testid="echart">{ariaLabel}</div>;
  },
}));

import {
  KidInvestmentInsightsTab,
  ParentInvestmentInsightsTab,
} from '../../../src/web/views/insights/InvestmentInsights';

/** What a chart was given. Only the parts these tests read. */
interface ChartOption {
  tooltip: { valueFormatter?: (v: unknown) => string };
  xAxis: { data?: string[] };
  yAxis: { minInterval?: number; axisLabel?: { formatter?: (v: number) => string } };
  series: { name: string; stack?: string; data: number[]; itemStyle: { color: string } }[];
}

function chart(label: string): ChartOption {
  const found = mocks.charts.get(label);
  if (!found) throw new Error(`No chart "${label}" was drawn`);
  return found as ChartOption;
}

const hasChart = (label: string) => mocks.charts.has(label);

const SPLIT = 'Spendable, Savings, and Time Vaults stacked bar chart';
const DURATION = 'Time Vault counts by duration bar chart';
const KID_DURATION = 'My Time Vault counts by duration bar chart';

// Noon UTC, so the date text is the same in every US time zone.
const at = (iso: string) => Date.parse(`${iso}T12:00:00Z`) / 1000;

function kid(id: number, displayName: string): InsightsKidRef {
  return {
    id,
    displayName,
    avatarVersion: null,
    balanceCents: 0,
    reservedCents: 0,
    savingsCents: 0,
    investingCents: 0,
  };
}

function split(over: Partial<KidInvestmentSplit> & { kidId: number }): KidInvestmentSplit {
  return {
    displayName: 'Maya',
    spendableCents: 0,
    savingsCents: 0,
    investingCents: 0,
    activeCount: 0,
    ...over,
  };
}

function duration(
  durationDays: number,
  counts: [number, number, number] = [0, 0, 0],
): InvestmentDurationBreakdown {
  return {
    durationDays,
    label: `${durationDays}d`,
    activeCount: counts[0],
    redeemedCount: counts[1],
    cancelledCount: counts[2],
    totalPrincipalCents: 0,
    totalBonusPaidCents: 0,
    pendingBonusCents: 0,
  };
}

function vault(over: Partial<InvestmentInsightItem> = {}): InvestmentInsightItem {
  return {
    id: 1,
    kidId: 1,
    kidName: 'Maya',
    kidAvatarVersion: null,
    principalCents: 1000,
    durationDays: 30,
    bonusBps: 1000,
    bonusCents: 100,
    maturityCents: 1100,
    status: 'active',
    isGift: false,
    giftNote: null,
    createdAt: at('2027-01-01'),
    maturesAt: at('2027-01-31'),
    resolvedAt: null,
    matured: false,
    ...over,
  };
}

function parentInsights(over: Partial<ParentInvestmentInsights> = {}): ParentInvestmentInsights {
  return {
    kidId: null,
    kids: [kid(1, 'Maya'), kid(2, 'Leo')],
    totals: {
      savingsCents: 12_500,
      pendingSavingsInterestCents: 125,
      totalSavingsInterestPaidCents: 250,
      investingCents: 3000,
      activeCount: 2,
      readyCount: 0,
      pendingBonusCents: 300,
      pendingPayoutCents: 3300,
      nextMaturityAt: at('2027-01-10'),
      totalBonusPaidCents: 400,
      redeemedCount: 3,
      cancelledCount: 1,
      followThroughPct: 75,
    },
    kidSplit: [],
    byDuration: [],
    active: [],
    recentResolved: [],
    goals: [],
    ...over,
  };
}

function kidInsights(over: Partial<KidInvestmentInsights> = {}): KidInvestmentInsights {
  return {
    totals: {
      spendableCents: 500,
      savingsCents: 4000,
      pendingSavingsInterestCents: 0,
      totalSavingsInterestEarnedCents: 150,
      investingCents: 2000,
      activeCount: 1,
      readyCount: 0,
      nextMaturityAt: at('2027-01-10'),
      nextPayoutCents: 2200,
      totalBonusEarnedCents: 350,
      redeemedCount: 2,
      cancelledCount: 0,
    },
    byDuration: [],
    active: [],
    past: [],
    ...over,
  };
}

/** A read the test finishes by hand. */
function deferred<T>() {
  let resolve: (v: T) => void = () => {};
  let reject: (e: unknown) => void = () => {};
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** The tile that holds a label such as "In Savings". */
const tileOf = (label: string) => screen.getByText(label).parentElement as HTMLElement;

/** The tile under this heading. */
const tileWith = (heading: string) =>
  screen.getByRole('heading', { name: heading }).closest<HTMLElement>('.cds--tile')!;

/** The vault rows in the tile with this heading. */
const rowsIn = (heading: string) =>
  Array.from(tileWith(heading).querySelectorAll<HTMLElement>('.invest-insight-row'));

const user = () => userEvent.setup();

async function showParent(
  over: Partial<ParentInvestmentInsights> = {},
  theme: 'g10' | 'g100' = 'g10',
) {
  mocks.getParentInvestmentInsights.mockResolvedValue(parentInsights(over));
  const result = render(<ParentInvestmentInsightsTab theme={theme} offline={false} />);
  await screen.findByText('In Savings');
  return result;
}

async function showKid(over: Partial<KidInvestmentInsights> = {}, theme: 'g10' | 'g100' = 'g10') {
  mocks.getKidInvestmentInsights.mockResolvedValue(kidInsights(over));
  const result = render(<KidInvestmentInsightsTab theme={theme} offline={false} />);
  await screen.findByText('Next vault payout');
  return result;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.charts.clear();
  mocks.getParentInvestmentInsights.mockResolvedValue(parentInsights());
  mocks.getKidInvestmentInsights.mockResolvedValue(kidInsights());
});

describe('Parent Investments tab loading, filter, offline and errors', () => {
  const LOAD_ERROR = 'Could not load investment insights right now. Try again.';

  it('shows progress while the first read is in flight, then the tiles', async () => {
    const read = deferred<ParentInvestmentInsights>();
    mocks.getParentInvestmentInsights.mockReturnValue(read.promise);
    render(<ParentInvestmentInsightsTab theme="g10" offline={false} />);
    expect(screen.getByText('Loading investment insights')).toBeTruthy();
    expect(screen.queryByText('In Savings')).toBeNull();
    await act(async () => read.resolve(parentInsights()));
    expect(screen.getByText('In Savings')).toBeTruthy();
    expect(screen.queryByText('Loading investment insights')).toBeNull();
  });

  it('asks for every kid first', async () => {
    await showParent();
    expect(mocks.getParentInvestmentInsights).toHaveBeenCalledTimes(1);
    expect(mocks.getParentInvestmentInsights).toHaveBeenCalledWith({ kidId: undefined });
  });

  it('lists each kid in the filter after "All kids", and reads one kid when picked, then all again', async () => {
    const u = user();
    await showParent();
    const select = screen.getByLabelText('Kid') as HTMLSelectElement;
    expect(
      within(select)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['All kids', 'Maya', 'Leo']);
    await u.selectOptions(select, 'Leo');
    await waitFor(() =>
      expect(mocks.getParentInvestmentInsights).toHaveBeenLastCalledWith({ kidId: 2 }),
    );
    expect(select.value).toBe('2');
    await u.selectOptions(select, 'All kids');
    await waitFor(() =>
      expect(mocks.getParentInvestmentInsights).toHaveBeenLastCalledWith({ kidId: undefined }),
    );
  });

  it('has no kid filter when the household has no kids', async () => {
    await showParent({ kids: [] });
    expect(screen.queryByLabelText('Kid')).toBeNull();
  });

  it('keeps the numbers on screen while another kid loads, instead of going blank', async () => {
    const u = user();
    await showParent();
    const next = deferred<ParentInvestmentInsights>();
    mocks.getParentInvestmentInsights.mockReturnValue(next.promise);
    await u.selectOptions(screen.getByLabelText('Kid'), 'Leo');
    expect(screen.getByText('In Savings')).toBeTruthy();
    expect(screen.queryByText('Loading investment insights')).toBeNull();
    await act(async () =>
      next.resolve(parentInsights({ totals: { ...parentInsights().totals, savingsCents: 777 } })),
    );
    expect(tileOf('In Savings').textContent).toContain('$7.77');
  });

  it('ignores a slow answer for a kid the parent already left', async () => {
    const u = user();
    await showParent();
    const slow = deferred<ParentInvestmentInsights>();
    mocks.getParentInvestmentInsights.mockReturnValueOnce(slow.promise);
    await u.selectOptions(screen.getByLabelText('Kid'), 'Leo');
    mocks.getParentInvestmentInsights.mockResolvedValue(
      parentInsights({ totals: { ...parentInsights().totals, savingsCents: 500 } }),
    );
    await u.selectOptions(screen.getByLabelText('Kid'), 'Maya');
    await waitFor(() => expect(tileOf('In Savings').textContent).toContain('$5.00'));
    await act(async () =>
      slow.resolve(
        parentInsights({ totals: { ...parentInsights().totals, savingsCents: 99_900 } }),
      ),
    );
    expect(tileOf('In Savings').textContent).toContain('$5.00');
    expect(tileOf('In Savings').textContent).not.toContain('$999.00');
  });

  it('says it needs a connection and does not read, with no loading spinner', () => {
    render(<ParentInvestmentInsightsTab theme="g10" offline />);
    expect(screen.getByText('Investment insights need a connection.')).toBeTruthy();
    expect(mocks.getParentInvestmentInsights).not.toHaveBeenCalled();
    expect(screen.queryByText('Loading investment insights')).toBeNull();
    expect(screen.queryByText('In Savings')).toBeNull();
  });

  it('reads once the connection comes back, and drops the notice', async () => {
    const { rerender } = render(<ParentInvestmentInsightsTab theme="g10" offline />);
    rerender(<ParentInvestmentInsightsTab theme="g10" offline={false} />);
    expect(await screen.findByText('In Savings')).toBeTruthy();
    expect(screen.queryByText('Investment insights need a connection.')).toBeNull();
    expect(mocks.getParentInvestmentInsights).toHaveBeenCalledTimes(1);
  });

  it('says what went wrong when the first read fails, with no numbers and no spinner', async () => {
    mocks.getParentInvestmentInsights.mockRejectedValue(new Error('boom'));
    render(<ParentInvestmentInsightsTab theme="g10" offline={false} />);
    expect(await screen.findByText(LOAD_ERROR)).toBeTruthy();
    expect(screen.queryByText('Loading investment insights')).toBeNull();
    expect(screen.queryByText('In Savings')).toBeNull();
  });

  it('keeps the last numbers and shows the error when a later read fails, then recovers', async () => {
    const u = user();
    await showParent();
    mocks.getParentInvestmentInsights.mockRejectedValue(new Error('boom'));
    await u.selectOptions(screen.getByLabelText('Kid'), 'Leo');
    expect(await screen.findByText(LOAD_ERROR)).toBeTruthy();
    expect(tileOf('In Savings').textContent).toContain('$125.00');

    mocks.getParentInvestmentInsights.mockResolvedValue(parentInsights());
    await u.selectOptions(screen.getByLabelText('Kid'), 'All kids');
    await waitFor(() => expect(screen.queryByText(LOAD_ERROR)).toBeNull());
    expect(screen.getByText('In Savings')).toBeTruthy();
  });
});

describe('Parent Investments tab money tiles', () => {
  it('shows Savings as dollars from cents, with the interest paid and the interest still pending', async () => {
    await showParent();
    expect(tileOf('In Savings').textContent).toContain('$125.00');
    expect(tileOf('In Savings').textContent).toContain('$2.50 interest paid · +$1.25 pending');
  });

  it('shows Time Vaults with the active count, and the ready count only when something is ready', async () => {
    const { unmount } = await showParent();
    expect(tileOf('In Time Vaults').textContent).toContain('$30.00');
    expect(tileOf('In Time Vaults').textContent).toContain('2 active');
    expect(tileOf('In Time Vaults').textContent).not.toContain('ready to redeem');
    unmount();

    await showParent({ totals: { ...parentInsights().totals, readyCount: 1 } });
    expect(tileOf('In Time Vaults').textContent).toContain('2 active · 1 ready to redeem');
  });

  it('shows the pending bonuses with a plus, and the date of the next maturity', async () => {
    await showParent();
    expect(tileOf('Pending bonuses').textContent).toContain('+$3.00');
    expect(tileOf('Pending bonuses').textContent).toContain('Next maturity: Jan 10');
  });

  it('says there are no active vaults when none will mature', async () => {
    await showParent({ totals: { ...parentInsights().totals, nextMaturityAt: null } });
    expect(tileOf('Pending bonuses').textContent).toContain('No active Time Vaults');
    expect(tileOf('Pending bonuses').textContent).not.toContain('Next maturity');
  });

  it('adds the bonus paid and the interest paid into one total', async () => {
    await showParent();
    expect(tileOf('Total bonus & interest paid').textContent).toContain('$6.50');
  });

  it('shows the follow-through percentage and the redeemed count', async () => {
    await showParent();
    expect(tileOf('Total bonus & interest paid').textContent).toContain(
      '75% vault follow-through (3 redeemed)',
    );
  });

  it('says there are no resolved vaults yet when there is no follow-through, but shows 0%', async () => {
    const { unmount } = await showParent({
      totals: { ...parentInsights().totals, followThroughPct: null },
    });
    expect(tileOf('Total bonus & interest paid').textContent).toContain(
      'No resolved Time Vaults yet',
    );
    expect(tileOf('Total bonus & interest paid').textContent).not.toContain('%');
    unmount();

    await showParent({ totals: { ...parentInsights().totals, followThroughPct: 0 } });
    expect(tileOf('Total bonus & interest paid').textContent).toContain('0% vault follow-through');
  });
});

describe('Parent Investments tab split chart', () => {
  const kids = [
    split({
      kidId: 1,
      displayName: 'Maya',
      spendableCents: 1000,
      savingsCents: 2050,
      investingCents: 5,
    }),
    split({
      kidId: 2,
      displayName: 'Leo',
      spendableCents: 0,
      savingsCents: 100,
      investingCents: 1999,
    }),
  ];

  it('says there are no kids, and draws no chart, when the split is empty', async () => {
    await showParent();
    expect(
      within(tileWith('Spendable vs. Savings vs. Time Vaults')).getByText('No active kids yet.'),
    ).toBeTruthy();
    expect(hasChart(SPLIT)).toBe(false);
  });

  it('stacks spendable, savings and Time Vaults per kid, as dollars from cents, in order', async () => {
    await showParent({ kidSplit: kids });
    const option = chart(SPLIT);
    expect(option.xAxis.data).toEqual(['Maya', 'Leo']);
    expect(option.series.map((s) => s.name)).toEqual(['Spendable', 'Savings', 'Time Vaults']);
    expect(option.series.map((s) => s.data)).toEqual([
      [10, 0],
      [20.5, 1],
      [0.05, 19.99],
    ]);
    expect(new Set(option.series.map((s) => s.stack)).size).toBe(1);
    expect(option.series[0]!.stack).toBeTruthy();
  });

  it('gives each series its own color, differently in the light and dark themes', async () => {
    const colors = () => chart(SPLIT).series.map((s) => s.itemStyle.color);
    const { unmount } = await showParent({ kidSplit: kids }, 'g10');
    const light = colors();
    unmount();
    mocks.charts.clear();
    await showParent({ kidSplit: kids }, 'g100');
    const dark = colors();
    expect(light).toEqual(['#0f62fe', '#24a148', '#007d79']);
    expect(dark).toEqual(['#78a9ff', '#42be65', '#08bdba']);
  });

  it('writes the axis and the tooltip as dollars', async () => {
    await showParent({ kidSplit: kids });
    const option = chart(SPLIT);
    const axis = option.yAxis.axisLabel!.formatter!;
    expect(axis(5)).toBe('$5');
    expect(axis(2.5)).toBe('$2.50');
    expect(axis(-1.5)).toBe('-$1.50');
    expect(option.tooltip.valueFormatter!(19.99)).toBe('$19.99');
    expect(option.tooltip.valueFormatter!(0.1)).toBe('$0.10');
    expect(option.tooltip.valueFormatter!(null)).toBe('$0.00');
  });
});

describe('Parent Investments tab duration chart', () => {
  const byDuration = [duration(14, [1, 2, 3]), duration(30, [0, 4, 0]), duration(90)];

  it('says no vault was opened, and draws no chart, when every count is zero', async () => {
    await showParent({ byDuration: [duration(14), duration(30), duration(90)] });
    expect(screen.getByText('No Time Vaults opened yet.')).toBeTruthy();
    expect(hasChart(DURATION)).toBe(false);
  });

  it('says no vault was opened when there is no duration at all', async () => {
    await showParent({ byDuration: [] });
    expect(screen.getByText('No Time Vaults opened yet.')).toBeTruthy();
    expect(hasChart(DURATION)).toBe(false);
  });

  it.each([
    ['active', [1, 0, 0]],
    ['redeemed', [0, 1, 0]],
    ['cancelled', [0, 0, 1]],
  ] as const)('draws the chart when only one %s vault exists', async (_name, counts) => {
    await showParent({ byDuration: [duration(14, [...counts]), duration(30)] });
    expect(hasChart(DURATION)).toBe(true);
    expect(screen.queryByText('No Time Vaults opened yet.')).toBeNull();
  });

  it('gives the chart the counts for each duration, in order, with whole numbers on its axis', async () => {
    await showParent({ byDuration });
    const option = chart(DURATION);
    expect(option.xAxis.data).toEqual(['14d', '30d', '90d']);
    expect(option.series.map((s) => s.name)).toEqual(['Active', 'Redeemed', 'Cancelled']);
    expect(option.series.map((s) => s.data)).toEqual([
      [1, 0, 0],
      [2, 4, 0],
      [3, 0, 0],
    ]);
    expect(option.yAxis.minInterval).toBe(1);
  });

  it('colors active, redeemed and cancelled apart, differently in the light and dark themes', async () => {
    const colors = () => chart(DURATION).series.map((s) => s.itemStyle.color);
    const { unmount } = await showParent({ byDuration }, 'g10');
    const light = colors();
    unmount();
    mocks.charts.clear();
    await showParent({ byDuration }, 'g100');
    const dark = colors();
    expect(light).toEqual(['#0f62fe', '#007d79', '#6f6f6f']);
    expect(dark).toEqual(['#33b1ff', '#08bdba', '#8d8d8d']);
  });
});

describe('Parent Investments tab vault lists', () => {
  const ACTIVE = 'Active Time Vaults';
  const RESOLVED = 'Recent resolved';

  it('says there are none when no vault is active, and none resolved', async () => {
    await showParent();
    expect(within(tileWith(ACTIVE)).getByText('No active Time Vaults right now.')).toBeTruthy();
    expect(
      within(tileWith(RESOLVED)).getByText('No redeemed or cancelled Time Vaults yet.'),
    ).toBeTruthy();
  });

  it('shows what was put in, what comes out, and how many days, with the kid when all kids are shown', async () => {
    await showParent({ active: [vault({ kidName: 'Leo', kidId: 2 })] });
    const [row] = rowsIn(ACTIVE);
    expect(row!.textContent).toContain('Leo · $10.00 → $11.00 (30d)');
  });

  it('leaves the kid out of the row when one kid is picked', async () => {
    const u = user();
    await showParent({ active: [vault({ kidName: 'Leo', kidId: 2 })] });
    mocks.getParentInvestmentInsights.mockResolvedValue(
      parentInsights({ kidId: 2, active: [vault({ kidName: 'Leo', kidId: 2 })] }),
    );
    await u.selectOptions(screen.getByLabelText('Kid'), 'Leo');
    await waitFor(() =>
      expect(mocks.getParentInvestmentInsights).toHaveBeenLastCalledWith({ kidId: 2 }),
    );
    const [row] = rowsIn(ACTIVE);
    expect(row!.textContent).toContain('$10.00 → $11.00 (30d)');
    expect(row!.textContent).not.toContain('Leo');
  });

  it('shows a waiting vault with when it matures and the bonus it will earn', async () => {
    await showParent({ active: [vault({ bonusCents: 40, maturityCents: 1040 })] });
    const [row] = rowsIn(ACTIVE);
    expect(row!.textContent).toMatch(/Matures Jan 31, 2027/);
    expect(row!.textContent).not.toContain('Matured');
    expect(row!.textContent).toContain('Active · +$0.40');
    expect(row!.textContent).not.toContain('Ready to redeem');
  });

  it('shows a matured vault as ready to redeem', async () => {
    await showParent({ active: [vault({ matured: true })] });
    const [row] = rowsIn(ACTIVE);
    expect(row!.textContent).toMatch(/Matured Jan 31, 2027/);
    expect(row!.textContent).toContain('Ready to redeem');
    expect(row!.textContent).not.toContain('Active ·');
  });

  it('shows a redeemed vault with the day and the bonus earned', async () => {
    await showParent({
      recentResolved: [
        vault({ status: 'redeemed', resolvedAt: at('2027-02-02'), bonusCents: 250 }),
      ],
    });
    const [row] = rowsIn(RESOLVED);
    expect(row!.textContent).toContain('Redeemed Feb 2 · Earned +$2.50');
    expect(row!.textContent).toContain('Redeemed');
    expect(row!.textContent).not.toContain('Cancelled');
  });

  it('shows a cancelled vault with the day and that the principal came back', async () => {
    await showParent({
      recentResolved: [vault({ status: 'cancelled', resolvedAt: at('2027-02-03') })],
    });
    const [row] = rowsIn(RESOLVED);
    expect(row!.textContent).toContain('Cancelled Feb 3 · Principal returned');
    expect(row!.textContent).not.toContain('Earned');
    expect(row!.textContent).not.toContain('Redeemed');
  });

  it('marks a parent-gifted vault with a Gift tag and its message, omitting quotes when note is null', async () => {
    await showParent({
      active: [
        vault({ id: 1, isGift: true, giftNote: 'Great week of chores!' }),
        vault({ id: 3, isGift: true, giftNote: null }),
      ],
      recentResolved: [vault({ id: 2, status: 'redeemed', resolvedAt: at('2027-02-02') })],
    });
    const [withNote, withoutNote] = rowsIn(ACTIVE);
    expect(withNote!.textContent).toContain('Gift');
    expect(withNote!.textContent).toContain('“Great week of chores!”');
    expect(withoutNote!.textContent).toContain('Gift');
    expect(withoutNote!.textContent).not.toContain('“');
    const [plain] = rowsIn(RESOLVED);
    expect(plain!.textContent).not.toContain('Gift');
  });

  it('keeps the order the server gave, one row per vault', async () => {
    await showParent({
      active: [
        vault({ id: 1, principalCents: 500, maturityCents: 520 }),
        vault({ id: 2, principalCents: 2000, maturityCents: 2200 }),
      ],
    });
    const rows = rowsIn(ACTIVE);
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain('$5.00 → $5.20');
    expect(rows[1]!.textContent).toContain('$20.00 → $22.00');
  });

  it('says there are no kids in the goals card when the household has none', async () => {
    await showParent();
    expect(within(tileWith('Savings goals')).getByText('No active kids yet.')).toBeTruthy();
  });
});

describe('Kid Investments tab loading, offline and errors', () => {
  const LOAD_ERROR = 'Could not load your investment progress right now. Try again.';

  it('shows progress while the first read is in flight, then the tiles', async () => {
    const read = deferred<KidInvestmentInsights>();
    mocks.getKidInvestmentInsights.mockReturnValue(read.promise);
    render(<KidInvestmentInsightsTab theme="g10" offline={false} />);
    expect(screen.getByText('Loading your investment progress')).toBeTruthy();
    expect(screen.queryByText('Next vault payout')).toBeNull();
    await act(async () => read.resolve(kidInsights()));
    expect(screen.getByText('Next vault payout')).toBeTruthy();
    expect(screen.queryByText('Loading your investment progress')).toBeNull();
  });

  it("asks for the kid's own progress, or for the kid being previewed", async () => {
    const { unmount } = await showKid();
    expect(mocks.getKidInvestmentInsights).toHaveBeenCalledTimes(1);
    expect(mocks.getKidInvestmentInsights).toHaveBeenCalledWith({ previewKidId: undefined });
    unmount();

    mocks.getKidInvestmentInsights.mockClear();
    render(
      <KidInvestmentInsightsTab
        preview={{ id: 7, displayName: 'Maya', avatarVersion: null }}
        theme="g10"
        offline={false}
      />,
    );
    await screen.findByText('Next vault payout');
    expect(mocks.getKidInvestmentInsights).toHaveBeenCalledWith({ previewKidId: 7 });
  });

  it('reads again for another kid being previewed, and keeps the numbers while it loads', async () => {
    const first = { id: 7, displayName: 'Maya', avatarVersion: null };
    const { rerender } = render(
      <KidInvestmentInsightsTab preview={first} theme="g10" offline={false} />,
    );
    await screen.findByText('Next vault payout');
    const next = deferred<KidInvestmentInsights>();
    mocks.getKidInvestmentInsights.mockReturnValue(next.promise);
    rerender(
      <KidInvestmentInsightsTab
        preview={{ id: 8, displayName: 'Leo', avatarVersion: null }}
        theme="g10"
        offline={false}
      />,
    );
    expect(mocks.getKidInvestmentInsights).toHaveBeenLastCalledWith({ previewKidId: 8 });
    expect(screen.getByText('Next vault payout')).toBeTruthy();
    expect(screen.queryByText('Loading your investment progress')).toBeNull();
    await act(async () =>
      next.resolve(kidInsights({ totals: { ...kidInsights().totals, savingsCents: 777 } })),
    );
    expect(tileOf('In Savings').textContent).toContain('$7.77');
  });

  it('says it needs a connection and does not read, with no loading spinner', () => {
    render(<KidInvestmentInsightsTab theme="g10" offline />);
    expect(screen.getByText('Investment progress needs a connection.')).toBeTruthy();
    expect(mocks.getKidInvestmentInsights).not.toHaveBeenCalled();
    expect(screen.queryByText('Loading your investment progress')).toBeNull();
    expect(screen.queryByText('Next vault payout')).toBeNull();
  });

  it('reads once the connection comes back, and drops the notice', async () => {
    const { rerender } = render(<KidInvestmentInsightsTab theme="g10" offline />);
    rerender(<KidInvestmentInsightsTab theme="g10" offline={false} />);
    expect(await screen.findByText('Next vault payout')).toBeTruthy();
    expect(screen.queryByText('Investment progress needs a connection.')).toBeNull();
    expect(mocks.getKidInvestmentInsights).toHaveBeenCalledTimes(1);
  });

  it('says what went wrong when the read fails, with no numbers and no spinner', async () => {
    mocks.getKidInvestmentInsights.mockRejectedValue(new Error('boom'));
    render(<KidInvestmentInsightsTab theme="g10" offline={false} />);
    expect(await screen.findByText(LOAD_ERROR)).toBeTruthy();
    expect(screen.queryByText('Loading your investment progress')).toBeNull();
    expect(screen.queryByText('Next vault payout')).toBeNull();
  });

  it('keeps the last numbers and shows the error when a later read fails', async () => {
    const { rerender } = render(
      <KidInvestmentInsightsTab
        preview={{ id: 7, displayName: 'Maya', avatarVersion: null }}
        theme="g10"
        offline={false}
      />,
    );
    await screen.findByText('Next vault payout');
    mocks.getKidInvestmentInsights.mockRejectedValue(new Error('boom'));
    rerender(
      <KidInvestmentInsightsTab
        preview={{ id: 8, displayName: 'Leo', avatarVersion: null }}
        theme="g10"
        offline={false}
      />,
    );
    expect(await screen.findByText(LOAD_ERROR)).toBeTruthy();
    expect(tileOf('In Savings').textContent).toContain('$40.00');
  });
});

describe('Kid Investments tab money tiles', () => {
  it('shows Savings as dollars from cents, with the interest earned and no "coming" when nothing is pending', async () => {
    await showKid();
    expect(tileOf('In Savings').textContent).toContain('$40.00');
    expect(tileOf('In Savings').textContent).toContain('$1.50 interest earned');
    expect(tileOf('In Savings').textContent).not.toContain('coming');
  });

  it('shows the interest still coming when some is pending', async () => {
    await showKid({ totals: { ...kidInsights().totals, pendingSavingsInterestCents: 25 } });
    expect(tileOf('In Savings').textContent).toContain('$1.50 interest earned · +$0.25 coming');
  });

  it('shows Time Vaults with the active count, and the ready count only when something is ready', async () => {
    const { unmount } = await showKid();
    expect(tileOf('In Time Vaults').textContent).toContain('$20.00');
    expect(tileOf('In Time Vaults').textContent).toContain('1 active');
    expect(tileOf('In Time Vaults').textContent).not.toContain('ready to redeem');
    unmount();

    await showKid({ totals: { ...kidInsights().totals, readyCount: 1 } });
    expect(tileOf('In Time Vaults').textContent).toContain('1 active · 1 ready to redeem');
  });

  it('shows the next payout as dollars with the date it matures', async () => {
    await showKid();
    expect(tileOf('Next vault payout').textContent).toContain('$22.00');
    expect(tileOf('Next vault payout').textContent).toContain('Matures Jan 10');
  });

  it('shows a dash and no date when there is no active vault, but $0.00 when the payout is zero', async () => {
    const { unmount } = await showKid({
      totals: { ...kidInsights().totals, nextPayoutCents: null, nextMaturityAt: null },
    });
    expect(tileOf('Next vault payout').textContent).toContain('—');
    expect(tileOf('Next vault payout').textContent).not.toContain('$');
    expect(tileOf('Next vault payout').textContent).toContain('No active Time Vaults');
    unmount();

    await showKid({ totals: { ...kidInsights().totals, nextPayoutCents: 0 } });
    expect(tileOf('Next vault payout').textContent).toContain('$0.00');
  });

  it('adds the interest and the bonuses earned into one total', async () => {
    await showKid();
    expect(tileOf('Total interest & bonuses').textContent).toContain('$5.00');
  });

  it('says one vault completed, singular, and several, plural', async () => {
    const { unmount } = await showKid({
      totals: { ...kidInsights().totals, redeemedCount: 1 },
    });
    expect(tileOf('Total interest & bonuses').textContent).toContain('1 vault completed');
    expect(tileOf('Total interest & bonuses').textContent).not.toContain('1 vaults');
    unmount();

    const again = await showKid();
    expect(tileOf('Total interest & bonuses').textContent).toContain('2 vaults completed');
    again.unmount();

    await showKid({ totals: { ...kidInsights().totals, redeemedCount: 0 } });
    expect(tileOf('Total interest & bonuses').textContent).toContain('0 vaults completed');
  });
});

describe('Kid Investments tab charts and lists', () => {
  it('tells the kid how to open a vault, and draws no chart, when none was ever opened', async () => {
    await showKid({ byDuration: [duration(14), duration(30), duration(90)] });
    expect(screen.getByText(/Open a Time Vault on the Investments or Rewards tab/)).toBeTruthy();
    expect(hasChart(KID_DURATION)).toBe(false);
  });

  it('gives the chart the counts for each duration, in order, with the same colors in both themes as a parent sees', async () => {
    const byDuration = [duration(14, [1, 2, 3]), duration(30, [0, 4, 0])];
    const { unmount } = await showKid({ byDuration }, 'g10');
    const option = chart(KID_DURATION);
    expect(option.xAxis.data).toEqual(['14d', '30d']);
    expect(option.series.map((s) => s.name)).toEqual(['Active', 'Redeemed', 'Cancelled']);
    expect(option.series.map((s) => s.data)).toEqual([
      [1, 0],
      [2, 4],
      [3, 0],
    ]);
    const light = option.series.map((s) => s.itemStyle.color);
    unmount();
    mocks.charts.clear();
    await showKid({ byDuration }, 'g100');
    const dark = chart(KID_DURATION).series.map((s) => s.itemStyle.color);
    expect(light).toEqual(['#0f62fe', '#007d79', '#6f6f6f']);
    expect(dark).toEqual(['#33b1ff', '#08bdba', '#8d8d8d']);
  });

  it('says there are no active vaults, and nothing in the past, when the lists are empty', async () => {
    await showKid();
    expect(
      within(tileWith('Active Time Vaults')).getByText('No active Time Vaults right now.'),
    ).toBeTruthy();
    expect(
      within(tileWith('Past Time Vaults')).getByText(
        'Your redeemed Time Vaults will show up here.',
      ),
    ).toBeTruthy();
  });

  it('shows an active vault without a kid name, and a ready one as ready to redeem', async () => {
    await showKid({
      active: [
        vault({ id: 1 }),
        vault({ id: 2, matured: true, principalCents: 500, maturityCents: 550 }),
      ],
    });
    const rows = rowsIn('Active Time Vaults');
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain('$10.00 → $11.00 (30d)');
    expect(rows[0]!.textContent).not.toContain('Maya');
    expect(rows[0]!.textContent).toContain('Active · +$1.00');
    expect(rows[1]!.textContent).toContain('$5.00 → $5.50');
    expect(rows[1]!.textContent).toContain('Ready to redeem');
  });

  it('shows the past vaults as redeemed with the bonus earned, or cancelled with the principal returned', async () => {
    await showKid({
      past: [
        vault({ id: 1, status: 'redeemed', resolvedAt: at('2027-02-02'), bonusCents: 250 }),
        vault({ id: 2, status: 'cancelled', resolvedAt: at('2027-02-03') }),
      ],
    });
    const rows = rowsIn('Past Time Vaults');
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain('Redeemed Feb 2 · Earned +$2.50');
    expect(rows[1]!.textContent).toContain('Cancelled Feb 3 · Principal returned');
    expect(rows[1]!.textContent).not.toContain('Maya');
  });
});
