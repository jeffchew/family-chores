// Parent-only unified Insights page (ADR 0031). Permanent.
//
// Why this exists: combines household Chores & money analytics with the existing Chat insights
// dashboard behind one header entry point (Option A), keeping the side nav focused on management
// tasks while giving parents a single place to inspect earnings, balances, categories, and chat.
// Why lazy-loaded: imports `echarts` and `@carbon/echarts-theme` via `EChart.tsx` and embeds
// `ChatInsights.tsx`, so initial app loads never download charting bundles.
import { useEffect, useMemo, useState } from 'react';
import type { EChartsCoreOption } from 'echarts/core';
import { palettesDark, palettesLight } from '@carbon/echarts-theme';
import {
  ContentSwitcher,
  InlineLoading,
  InlineNotification,
  Select,
  SelectItem,
  Switch,
  Tab,
  TabList,
  TabPanel,
  TabPanels,
  Tabs,
  Tile,
} from '@carbon/react';
import {
  getParentInsightsOverview,
  type InsightsBucketUnit,
  type ParentInsightsOverview,
  type ParentInsightsRange,
  type SpendingKind,
} from '../api';
import { Avatar } from '../Avatar';
import { choreCategoryLabel } from '../categories';
import { EChart, type AppCarbonTheme } from '../components/EChart';
import { formatDate, formatDollars } from '../format';
import { ParentAchievementsTab } from './AchievementsSection';
import { ChatInsights } from './ChatInsights';
import { ParentInvestmentInsightsTab } from './InvestmentInsights';

const RANGE_OPTIONS: { value: ParentInsightsRange; label: string }[] = [
  { value: '1', label: 'Today' },
  { value: 'yesterday', label: 'Yesterday' },
  { value: '7', label: 'Last 7 days' },
  { value: '30', label: 'Last 30 days' },
  { value: '90', label: 'Last 90 days' },
  { value: 'all', label: 'All time' },
];

function formatSignedDollars(cents: number): string {
  if (cents === 0) return formatDollars(0);
  return `${cents > 0 ? '+' : '-'}${formatDollars(Math.abs(cents))}`;
}

function formatBucketLabel(key: string, unit: InsightsBucketUnit): string {
  const short = formatDate(key);
  return unit === 'week' ? `Wk ${short}` : short;
}

function truncateLabel(text: string, max = 22): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function formatAxisDollars(val: number): string {
  const abs = Math.abs(val);
  const formatted = Number.isInteger(abs) ? `$${abs}` : `$${abs.toFixed(2)}`;
  return val < 0 ? `-${formatted}` : formatted;
}

/** Semantic Carbon chart colors for spending kinds, respecting light/dark theme contrast. */
function spendingColor(kind: SpendingKind, theme: AppCarbonTheme, fallback: string): string {
  const dark = theme === 'g100';
  switch (kind) {
    case 'consequence':
      return dark ? '#fa4d56' : '#da1e28';
    case 'purchase':
      return dark ? '#d4bbff' : '#8a3ffc';
    case 'transfer':
      return dark ? '#33b1ff' : '#1192e8';
    case 'correction':
    case 'other':
      return dark ? '#8d8d8d' : '#6f6f6f';
    case 'reward':
    default:
      return fallback;
  }
}

/** Chores & money tab inside Parent Insights. */
function HouseholdInsightsTab({ theme, offline }: { theme: AppCarbonTheme; offline: boolean }) {
  const [range, setRange] = useState<ParentInsightsRange>('30');
  const [selectedKidId, setSelectedKidId] = useState<number | undefined>(undefined);
  const [categoryMetric, setCategoryMetric] = useState<'earned' | 'count'>('earned');
  const [topChoresMetric, setTopChoresMetric] = useState<'earned' | 'count'>('earned');
  const [spendingMetric, setSpendingMetric] = useState<'spent' | 'count'>('spent');

  const loadKey = `${range}:${selectedKidId ?? 'all'}`;
  const [state, setState] = useState<{
    key: string;
    data: ParentInsightsOverview | null;
    error: string | null;
  }>({ key: '', data: null, error: null });

  const data = state.data;
  const loading = !offline && state.key !== loadKey;
  const error = state.key === loadKey ? state.error : null;

  useEffect(() => {
    if (offline) return;
    let cancelled = false;
    getParentInsightsOverview({ days: range, kidId: selectedKidId })
      .then((res) => {
        if (!cancelled) setState({ key: loadKey, data: res, error: null });
      })
      .catch(() => {
        if (!cancelled) {
          setState((prev) => ({
            key: loadKey,
            data: prev.data,
            error: 'Could not load insights right now. Try again.',
          }));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [range, selectedKidId, offline, loadKey]);

  const palette = theme === 'g10' ? palettesLight.categorical : palettesDark.categorical;
  const earnedColor = theme === 'g10' ? '#007d79' : '#08bdba';
  const spentColor = theme === 'g10' ? '#d02670' : '#ff7eb6';

  // 1. Earned vs. spent cash flow grouped bar chart.
  const cashFlowOption = useMemo<EChartsCoreOption>(() => {
    if (!data) return {};
    const labels = data.cashFlow.map((b) => formatBucketLabel(b.key, data.bucketUnit));
    return {
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        valueFormatter: (v: unknown) => formatDollars(Math.round(Number(v ?? 0) * 100)),
      },
      legend: { bottom: 0, left: 0 },
      grid: { top: 16, right: 16, bottom: 44, left: 54 },
      xAxis: {
        type: 'category',
        data: labels,
        axisLabel: { interval: 'auto', hideOverlap: true },
      },
      yAxis: {
        type: 'value',
        axisLabel: { formatter: (v: number) => formatAxisDollars(v) },
      },
      series: [
        {
          name: 'Earned',
          type: 'bar',
          barMaxWidth: 20,
          itemStyle: { color: earnedColor },
          data: data.cashFlow.map((b) => Number((b.earnedCents / 100).toFixed(2))),
        },
        {
          name: 'Spent',
          type: 'bar',
          barMaxWidth: 20,
          itemStyle: { color: spentColor },
          data: data.cashFlow.map((b) => Number((b.spentCents / 100).toFixed(2))),
        },
      ],
    };
  }, [data, earnedColor, spentColor]);

  // 2. Balance over time multi-line chart (one line per kid).
  const balanceOption = useMemo<EChartsCoreOption>(() => {
    if (!data) return {};
    const labels = data.cashFlow.map((b) => formatBucketLabel(b.key, data.bucketUnit));
    return {
      tooltip: {
        trigger: 'axis',
        valueFormatter: (v: unknown) => formatDollars(Math.round(Number(v ?? 0) * 100)),
      },
      legend: { bottom: 0, left: 0 },
      grid: { top: 16, right: 16, bottom: 44, left: 54 },
      xAxis: {
        type: 'category',
        boundaryGap: labels.length <= 1,
        data: labels,
        axisLabel: { interval: 'auto', hideOverlap: true },
      },
      yAxis: {
        type: 'value',
        axisLabel: { formatter: (v: number) => formatAxisDollars(v) },
      },
      series: data.balanceSeries.map((series, idx) => ({
        name: series.displayName,
        type: 'line',
        showSymbol: series.balancesCents.length <= 14,
        symbolSize: 6,
        lineStyle: { width: 2.5, color: palette[idx % palette.length] },
        itemStyle: { color: palette[idx % palette.length] },
        data: series.balancesCents.map((c) => Number((c / 100).toFixed(2))),
      })),
    };
  }, [data, palette]);

  // 3. Chores by category horizontal bar chart ($ earned or count toggle).
  const orderedCategories = useMemo(() => {
    if (!data) return [];
    const sorted = [...data.choresByCategory].sort((a, b) =>
      categoryMetric === 'earned'
        ? b.earnedCents - a.earnedCents || b.count - a.count
        : b.count - a.count || b.earnedCents - a.earnedCents,
    );
    return sorted.reverse();
  }, [data, categoryMetric]);

  const categoryOption = useMemo<EChartsCoreOption>(() => {
    if (orderedCategories.length === 0) return {};
    return {
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        formatter: (params: unknown) => {
          const first = Array.isArray(params) ? params[0] : params;
          const idx =
            typeof first === 'object' && first !== null && 'dataIndex' in first
              ? Number(first.dataIndex)
              : -1;
          const item = orderedCategories[idx];
          if (!item) return '';
          return `${choreCategoryLabel(item.category)}<br/>${formatDollars(item.earnedCents)} · ${item.count} ${item.count === 1 ? 'chore' : 'chores'}`;
        },
      },
      grid: { top: 8, right: 24, bottom: 20, left: 120 },
      xAxis: {
        type: 'value',
        minInterval: categoryMetric === 'count' ? 1 : 0,
        axisLabel:
          categoryMetric === 'earned'
            ? { formatter: (v: number) => formatAxisDollars(v) }
            : undefined,
      },
      yAxis: {
        type: 'category',
        data: orderedCategories.map((c) => choreCategoryLabel(c.category)),
      },
      series: [
        {
          name: categoryMetric === 'earned' ? 'Earned' : 'Chores',
          type: 'bar',
          barMaxWidth: 22,
          data: orderedCategories.map((c, idx) => ({
            value: categoryMetric === 'earned' ? Number((c.earnedCents / 100).toFixed(2)) : c.count,
            itemStyle: { color: palette[idx % palette.length] },
          })),
        },
      ],
    };
  }, [orderedCategories, categoryMetric, palette]);

  // 4. Top chores horizontal bar chart ($ earned or completions toggle).
  const orderedTopChores = useMemo(() => {
    if (!data) return [];
    const list =
      topChoresMetric === 'count'
        ? (data.topChoresByCount ??
          [...data.topChores].sort(
            (a, b) =>
              b.count - a.count || b.earnedCents - a.earnedCents || a.title.localeCompare(b.title),
          ))
        : data.topChores;
    return [...list].reverse();
  }, [data, topChoresMetric]);

  const topChoresOption = useMemo<EChartsCoreOption>(() => {
    if (orderedTopChores.length === 0) return {};
    return {
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        formatter: (params: unknown) => {
          const first = Array.isArray(params) ? params[0] : params;
          const idx =
            typeof first === 'object' && first !== null && 'dataIndex' in first
              ? Number(first.dataIndex)
              : -1;
          const item = orderedTopChores[idx];
          if (!item) return '';
          const summary =
            topChoresMetric === 'count'
              ? `${item.count} ${item.count === 1 ? 'completion' : 'completions'} · ${formatDollars(item.earnedCents)}`
              : `${formatDollars(item.earnedCents)} · ${item.count} ${item.count === 1 ? 'completion' : 'completions'}`;
          return `${item.title}<br/>${summary}`;
        },
      },
      grid: { top: 8, right: 24, bottom: 20, left: 148 },
      xAxis: {
        type: 'value',
        minInterval: topChoresMetric === 'count' ? 1 : 0,
        axisLabel:
          topChoresMetric === 'earned'
            ? { formatter: (v: number) => formatAxisDollars(v) }
            : undefined,
      },
      yAxis: {
        type: 'category',
        data: orderedTopChores.map((c) => truncateLabel(c.title, 20)),
      },
      series: [
        {
          name: topChoresMetric === 'earned' ? 'Earned' : 'Completions',
          type: 'bar',
          barMaxWidth: 20,
          itemStyle: {
            color: topChoresMetric === 'earned' ? palette[0] : (palette[1] ?? palette[0]),
          },
          data: orderedTopChores.map((c) =>
            topChoresMetric === 'earned' ? Number((c.earnedCents / 100).toFixed(2)) : c.count,
          ),
        },
      ],
    };
  }, [orderedTopChores, topChoresMetric, palette]);

  // 5. Rewards & spending breakdown horizontal bar chart ($ spent or count toggle).
  const orderedSpending = useMemo(() => {
    if (!data) return [];
    const sorted = [...data.spendingBreakdown].sort((a, b) =>
      spendingMetric === 'spent'
        ? b.spentCents - a.spentCents || b.count - a.count || a.label.localeCompare(b.label)
        : b.count - a.count || b.spentCents - a.spentCents || a.label.localeCompare(b.label),
    );
    return sorted.reverse();
  }, [data, spendingMetric]);

  const spendingOption = useMemo<EChartsCoreOption>(() => {
    if (orderedSpending.length === 0) return {};
    return {
      tooltip: {
        trigger: 'axis',
        axisPointer: { type: 'shadow' },
        formatter: (params: unknown) => {
          const first = Array.isArray(params) ? params[0] : params;
          const idx =
            typeof first === 'object' && first !== null && 'dataIndex' in first
              ? Number(first.dataIndex)
              : -1;
          const item = orderedSpending[idx];
          if (!item) return '';
          const summary =
            spendingMetric === 'count'
              ? `${item.count} ${item.count === 1 ? 'time' : 'times'} · ${formatDollars(item.spentCents)}`
              : `${formatDollars(item.spentCents)} · ${item.count} ${item.count === 1 ? 'time' : 'times'}`;
          return `${item.label}<br/>${summary}`;
        },
      },
      grid: { top: 8, right: 24, bottom: 20, left: 148 },
      xAxis: {
        type: 'value',
        minInterval: spendingMetric === 'count' ? 1 : 0,
        axisLabel:
          spendingMetric === 'spent'
            ? { formatter: (v: number) => formatAxisDollars(v) }
            : undefined,
      },
      yAxis: {
        type: 'category',
        data: orderedSpending.map((s) => truncateLabel(s.label, 20)),
      },
      series: [
        {
          name: spendingMetric === 'spent' ? 'Spent' : 'Count',
          type: 'bar',
          barMaxWidth: 22,
          data: orderedSpending.map((s, idx) => ({
            value: spendingMetric === 'spent' ? Number((s.spentCents / 100).toFixed(2)) : s.count,
            itemStyle: {
              color: spendingColor(s.kind, theme, palette[idx % palette.length] ?? '#0f62fe'),
            },
          })),
        },
      ],
    };
  }, [orderedSpending, spendingMetric, theme, palette]);

  return (
    <div className="insights-page">
      {offline && (
        <InlineNotification
          className="insights-notice"
          kind="warning"
          lowContrast
          hideCloseButton
          title="Insights need a connection."
          subtitle="Reconnect to load household chores, balances, and spending trends."
        />
      )}

      {error && (
        <InlineNotification
          className="insights-notice"
          kind="error"
          lowContrast
          hideCloseButton
          title={error}
        />
      )}

      <div className="insights-controls">
        <Select
          id="household-insights-range-filter"
          className="insights-kid-select"
          labelText="Filter by date range"
          hideLabel
          size="sm"
          value={range}
          onChange={(e) => {
            setRange(e.target.value as ParentInsightsRange);
          }}
        >
          {RANGE_OPTIONS.map((opt) => (
            <SelectItem key={opt.value} value={opt.value} text={opt.label} />
          ))}
        </Select>

        <Select
          id="household-insights-kid-filter"
          className="insights-kid-select"
          labelText="Filter by kid"
          hideLabel
          size="sm"
          value={selectedKidId === undefined ? '' : String(selectedKidId)}
          onChange={(e) => {
            const val = e.target.value;
            setSelectedKidId(val === '' ? undefined : Number(val));
          }}
        >
          <SelectItem value="" text="All kids" />
          {(data?.kids ?? []).map((kid) => (
            <SelectItem key={kid.id} value={String(kid.id)} text={kid.displayName} />
          ))}
        </Select>
      </div>

      {loading && !data && !offline && <InlineLoading description="Loading insights" />}

      {data && (
        <>
          <div className="insights-kpi-grid">
            <Tile className="insights-kpi-tile">
              <span className="insights-kpi-label">Earned</span>
              <span className="insights-kpi-value">{formatDollars(data.totals.earnedCents)}</span>
              <span className="insights-kpi-sub">Chores, bonuses &amp; additions</span>
            </Tile>

            <Tile className="insights-kpi-tile">
              <span className="insights-kpi-label">Spent</span>
              <span className="insights-kpi-value">{formatDollars(data.totals.spentCents)}</span>
              <span className="insights-kpi-sub">Rewards &amp; deductions</span>
            </Tile>

            <Tile className="insights-kpi-tile">
              <span className="insights-kpi-label">Net change</span>
              <span className="insights-kpi-value">
                {formatSignedDollars(data.totals.netCents)}
              </span>
              <span className="insights-kpi-sub">
                Current balance {formatDollars(data.totals.currentBalanceCents)}
              </span>
            </Tile>

            <Tile className="insights-kpi-tile">
              <span className="insights-kpi-label">Chores done</span>
              <span className="insights-kpi-value">{data.totals.choresDone}</span>
              <span className="insights-kpi-sub">
                {range === '1'
                  ? 'Approved today'
                  : range === 'yesterday'
                    ? 'Approved yesterday'
                    : range === 'all'
                      ? 'All time'
                      : `Approved in last ${range} days`}
              </span>
            </Tile>
          </div>

          {data.kids.length > 0 && (
            <div className="insights-kid-cards" aria-label="Kids summary">
              {data.kids.map((kid) => {
                const isSelected = selectedKidId === kid.id;
                return (
                  <button
                    key={kid.id}
                    type="button"
                    className={`insights-kid-card${isSelected ? ' insights-kid-card-selected' : ''}`}
                    aria-pressed={isSelected}
                    onClick={() =>
                      setSelectedKidId((prev) => (prev === kid.id ? undefined : kid.id))
                    }
                  >
                    <Avatar
                      person={{
                        id: kid.id,
                        displayName: kid.displayName,
                        avatarVersion: kid.avatarVersion,
                      }}
                      size="md"
                    />
                    <div className="insights-kid-card-body">
                      <span className="insights-kid-card-name">{kid.displayName}</span>
                      <span className="chore-meta">
                        Balance {formatDollars(kid.balanceCents)}
                        {kid.reservedCents > 0 ? ` · ${formatDollars(kid.reservedCents)} held` : ''}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          <div className="insights-charts-grid">
            <Tile className="insights-chart-tile insights-chart-wide">
              <div className="insights-tile-head">
                <h2>Earned vs. spent</h2>
                <span className="chore-meta">
                  {data.bucketUnit === 'week' ? 'Weekly totals' : 'Daily totals'}
                  {selectedKidId === undefined ? ' · sibling transfers excluded' : ''}
                </span>
              </div>
              {data.totals.earnedCents === 0 && data.totals.spentCents === 0 ? (
                <p className="chore-meta">No earnings or spending in this window yet.</p>
              ) : (
                <EChart
                  option={cashFlowOption}
                  theme={theme}
                  height={240}
                  ariaLabel="Earned versus spent cash flow bar chart"
                />
              )}
            </Tile>

            <Tile className="insights-chart-tile insights-chart-wide">
              <div className="insights-tile-head">
                <h2>Balance over time</h2>
                <span className="chore-meta">
                  {data.bucketUnit === 'week' ? 'End-of-week balance' : 'End-of-day balance'}
                </span>
              </div>
              {data.balanceSeries.length === 0 ? (
                <p className="chore-meta">Add a kid to track balance trends.</p>
              ) : (
                <EChart
                  option={balanceOption}
                  theme={theme}
                  height={240}
                  ariaLabel="Kid balances over time line chart"
                />
              )}
            </Tile>

            <Tile className="insights-chart-tile">
              <div className="insights-tile-head">
                <h2>Chores by category</h2>
                <ContentSwitcher
                  className="insights-metric-switcher"
                  size="sm"
                  selectedIndex={categoryMetric === 'earned' ? 0 : 1}
                  onChange={({ index }) => setCategoryMetric(index === 1 ? 'count' : 'earned')}
                >
                  <Switch name="earned" text="$ earned" />
                  <Switch name="count" text="Count" />
                </ContentSwitcher>
              </div>
              {orderedCategories.length === 0 ? (
                <p className="chore-meta">No approved chores in this window yet.</p>
              ) : (
                <EChart
                  option={categoryOption}
                  theme={theme}
                  height={Math.max(180, orderedCategories.length * 36 + 32)}
                  ariaLabel="Approved chores by category bar chart"
                />
              )}
            </Tile>

            <Tile className="insights-chart-tile">
              <div className="insights-tile-head">
                <h2>Top chores</h2>
                <ContentSwitcher
                  className="insights-metric-switcher"
                  size="sm"
                  selectedIndex={topChoresMetric === 'earned' ? 0 : 1}
                  onChange={({ index }) => setTopChoresMetric(index === 1 ? 'count' : 'earned')}
                >
                  <Switch name="earned" text="$ earned" />
                  <Switch name="count" text="Completions" />
                </ContentSwitcher>
              </div>
              {orderedTopChores.length === 0 ? (
                <p className="chore-meta">No approved chores in this window yet.</p>
              ) : (
                <EChart
                  option={topChoresOption}
                  theme={theme}
                  height={Math.max(180, orderedTopChores.length * 34 + 32)}
                  ariaLabel={
                    topChoresMetric === 'earned'
                      ? 'Top chores by total earned bar chart'
                      : 'Top chores by completions bar chart'
                  }
                />
              )}
            </Tile>

            <Tile className="insights-chart-tile insights-chart-wide">
              <div className="insights-tile-head">
                <h2>Rewards &amp; spending</h2>
                <ContentSwitcher
                  className="insights-metric-switcher"
                  size="sm"
                  selectedIndex={spendingMetric === 'spent' ? 0 : 1}
                  onChange={({ index }) => setSpendingMetric(index === 1 ? 'count' : 'spent')}
                >
                  <Switch name="spent" text="$ spent" />
                  <Switch name="count" text="Count" />
                </ContentSwitcher>
              </div>
              <span className="chore-meta">
                Shop rewards, off-shop purchases &amp; consequences
              </span>
              {orderedSpending.length === 0 ? (
                <p className="chore-meta">No rewards or deductions in this window.</p>
              ) : (
                <EChart
                  option={spendingOption}
                  theme={theme}
                  height={Math.max(180, orderedSpending.length * 36 + 32)}
                  ariaLabel={
                    spendingMetric === 'spent'
                      ? 'Rewards and spending breakdown by total spent bar chart'
                      : 'Rewards and spending breakdown by count bar chart'
                  }
                />
              )}
            </Tile>
          </div>
        </>
      )}
    </div>
  );
}

/**
 * Parent-only Insights view with four tabs: Chores & money (default), Investments, Habits & badges,
 * and Chat.
 */
export function ParentInsights({ theme, offline }: { theme: AppCarbonTheme; offline: boolean }) {
  const [tabIndex, setTabIndex] = useState(0);

  return (
    <section className="insights-page">
      <div className="page-head">
        <h1>Insights</h1>
      </div>

      <Tabs selectedIndex={tabIndex} onChange={({ selectedIndex }) => setTabIndex(selectedIndex)}>
        <TabList aria-label="Insights sections" contained>
          <Tab>Chores &amp; money</Tab>
          <Tab>Investments</Tab>
          <Tab>Streaks &amp; badges</Tab>
          <Tab>Chat</Tab>
        </TabList>
        <TabPanels>
          <TabPanel className="insights-tab-panel">
            {tabIndex === 0 ? <HouseholdInsightsTab theme={theme} offline={offline} /> : null}
          </TabPanel>
          <TabPanel className="insights-tab-panel">
            {tabIndex === 1 ? (
              <ParentInvestmentInsightsTab theme={theme} offline={offline} />
            ) : null}
          </TabPanel>
          <TabPanel className="insights-tab-panel">
            {tabIndex === 2 ? <ParentAchievementsTab offline={offline} /> : null}
          </TabPanel>
          <TabPanel className="insights-tab-panel">
            {tabIndex === 3 ? <ChatInsights theme={theme} offline={offline} embedded /> : null}
          </TabPanel>
        </TabPanels>
      </Tabs>
    </section>
  );
}
