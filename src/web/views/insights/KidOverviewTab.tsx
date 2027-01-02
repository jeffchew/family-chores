// Kid-facing "My progress" Overview tab with ECharts visualizations (ADR 0031). Permanent.
//
// Kept separate from KidInsights.tsx so opening My progress directly on the Achievements tab
// neither fetches `/api/me/insights` nor downloads the ECharts charting bundle.
import { useEffect, useMemo, useState } from 'react';
import type { EChartsCoreOption } from 'echarts/core';
import { palettesDark, palettesLight } from '@carbon/echarts-theme';
import { ContentSwitcher, InlineLoading, InlineNotification, Switch, Tile } from '@carbon/react';
import {
  getKidInsights,
  type InsightsBucketUnit,
  type KidInsightsRange,
  type KidInsightsSummary,
  type SpendingKind,
} from '../../api';
import { choreCategoryLabel } from '../../lib/categories';
import { EChart, type AppCarbonTheme } from '../../components/EChart';
import { formatDate, formatDollars } from '../../lib/format';

const RANGE_OPTIONS: { value: KidInsightsRange; label: string }[] = [
  { value: '7', label: '7 days' },
  { value: '30', label: '30 days' },
  { value: '90', label: '90 days' },
];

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

function formatWeekDelta(deltaCents: number, lastWeekCents: number): string {
  if (lastWeekCents === 0 && deltaCents === 0) return 'New week — get started!';
  if (deltaCents === 0) return 'Same as last week';
  const sign = deltaCents > 0 ? '+' : '-';
  return `${sign}${formatDollars(Math.abs(deltaCents))} vs. last week`;
}

export function KidOverviewTab({
  previewId,
  theme,
  offline,
}: {
  previewId?: number;
  theme: AppCarbonTheme;
  offline: boolean;
}) {
  const [range, setRange] = useState<KidInsightsRange>('30');
  const [categoryMetric, setCategoryMetric] = useState<'earned' | 'count'>('earned');
  const [topChoresMetric, setTopChoresMetric] = useState<'earned' | 'count'>('earned');
  const [spendingMetric, setSpendingMetric] = useState<'spent' | 'count'>('spent');

  const loadKey = `${range}:${previewId ?? 'me'}`;
  const [state, setState] = useState<{
    key: string;
    data: KidInsightsSummary | null;
    error: string | null;
  }>({ key: '', data: null, error: null });

  const data = state.data;
  const loading = !offline && state.key !== loadKey;
  const error = state.key === loadKey ? state.error : null;

  useEffect(() => {
    if (offline) return;
    let cancelled = false;
    getKidInsights({ days: range, previewKidId: previewId })
      .then((res) => {
        if (!cancelled) setState({ key: loadKey, data: res, error: null });
      })
      .catch(() => {
        if (!cancelled) {
          setState((prev) => ({
            key: loadKey,
            data: prev.data,
            error: 'Could not load your progress right now. Try again.',
          }));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [range, previewId, offline, loadKey]);

  const palette = theme === 'g10' ? palettesLight.categorical : palettesDark.categorical;
  const lineColor = palette[0] ?? (theme === 'g10' ? '#0f62fe' : '#78a9ff');
  const areaOpacity = theme === 'g10' ? 0.14 : 0.18;

  const balanceOption = useMemo<EChartsCoreOption>(() => {
    if (!data) return {};
    const labels = data.balanceHistory.buckets.map((b) => formatBucketLabel(b, data.bucketUnit));
    return {
      tooltip: {
        trigger: 'axis',
        valueFormatter: (v: unknown) => formatDollars(Math.round(Number(v ?? 0) * 100)),
      },
      grid: { top: 16, right: 16, bottom: 28, left: 54 },
      xAxis: {
        type: 'category',
        boundaryGap: false,
        data: labels,
        axisLabel: { interval: 'auto', hideOverlap: true },
      },
      yAxis: {
        type: 'value',
        axisLabel: { formatter: (v: number) => formatAxisDollars(v) },
      },
      series: [
        {
          name: 'Balance',
          type: 'line',
          showSymbol: data.balanceHistory.balancesCents.length <= 14,
          symbolSize: 6,
          lineStyle: { width: 2.5, color: lineColor },
          itemStyle: { color: lineColor },
          areaStyle: { color: lineColor, opacity: areaOpacity },
          data: data.balanceHistory.balancesCents.map((c) => Number((c / 100).toFixed(2))),
        },
      ],
    };
  }, [data, lineColor, areaOpacity]);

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
          barMaxWidth: 22,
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
    <div className="insights-panel-body">
      {offline && (
        <InlineNotification
          className="insights-notice"
          kind="warning"
          lowContrast
          hideCloseButton
          title="My progress needs a connection."
          subtitle="Reconnect to see your streaks, balance chart, and chore stats."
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
        <ContentSwitcher
          className="insights-range-switcher"
          size="sm"
          selectedIndex={RANGE_OPTIONS.findIndex((o) => o.value === range)}
          onChange={({ index }) => {
            setRange(RANGE_OPTIONS[index ?? 1]?.value ?? '30');
          }}
        >
          {RANGE_OPTIONS.map((opt) => (
            <Switch key={opt.value} name={opt.value} text={opt.label} />
          ))}
        </ContentSwitcher>
      </div>

      {loading && !data && !offline && <InlineLoading description="Loading your progress" />}

      {data && (
        <>
          <div className="insights-motivation-grid">
            <Tile className="insights-kpi-tile">
              <span className="insights-kpi-label">Chore streak</span>
              <span className="insights-kpi-value">
                {data.motivation.currentStreakDays}{' '}
                {data.motivation.currentStreakDays === 1 ? 'day' : 'days'}
              </span>
              <span className="insights-kpi-sub">
                Best: {data.motivation.bestStreakDays}{' '}
                {data.motivation.bestStreakDays === 1 ? 'day' : 'days'}
                {data.motivation.completedToday
                  ? ' · Done today!'
                  : data.motivation.currentStreakDays > 0
                    ? ' · Do 1 chore today to keep it going'
                    : ''}
              </span>
            </Tile>

            <Tile className="insights-kpi-tile">
              <span className="insights-kpi-label">Earned this week</span>
              <span className="insights-kpi-value">
                {formatDollars(data.motivation.thisWeekEarnedCents)}
              </span>
              <span className="insights-kpi-sub">
                {formatWeekDelta(
                  data.motivation.weekDeltaCents,
                  data.motivation.lastWeekEarnedCents,
                )}
              </span>
            </Tile>

            <Tile className="insights-kpi-tile">
              <span className="insights-kpi-label">Savings rate</span>
              <span className="insights-kpi-value">
                {data.motivation.savingsRatePct === null
                  ? '—'
                  : `${data.motivation.savingsRatePct}%`}
              </span>
              <span className="insights-kpi-sub">
                Earned {formatDollars(data.motivation.earnedCents)} · Spent{' '}
                {formatDollars(data.motivation.spentCents)}
              </span>
            </Tile>
          </div>

          <div className="insights-charts-grid">
            <Tile className="insights-chart-tile insights-chart-wide">
              <div className="insights-tile-head">
                <h2>My balance journey</h2>
                <span className="chore-meta">
                  {data.bucketUnit === 'week' ? 'Weekly total value' : 'Daily total value'}
                </span>
              </div>
              <EChart
                option={balanceOption}
                theme={theme}
                height={230}
                ariaLabel="My balance over time line chart"
              />
            </Tile>

            <Tile className="insights-chart-tile">
              <div className="insights-tile-head">
                <h2>My chores by category</h2>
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
                  height={Math.max(170, orderedCategories.length * 36 + 32)}
                  ariaLabel="My chores by category bar chart"
                />
              )}
            </Tile>

            <Tile className="insights-chart-tile">
              <div className="insights-tile-head">
                <h2>My top chores</h2>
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
                <p className="chore-meta">Finish chores to see your top chores here.</p>
              ) : (
                <EChart
                  option={topChoresOption}
                  theme={theme}
                  height={Math.max(170, orderedTopChores.length * 36 + 32)}
                  ariaLabel={
                    topChoresMetric === 'earned'
                      ? 'My top chores by total earned bar chart'
                      : 'My top chores by completions bar chart'
                  }
                />
              )}
            </Tile>

            <Tile className="insights-chart-tile insights-chart-wide">
              <div className="insights-tile-head">
                <h2>What I spent on</h2>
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
              <span className="chore-meta">Shop rewards &amp; other spending</span>
              {orderedSpending.length === 0 ? (
                <p className="chore-meta">Nothing spent in this window — great saving!</p>
              ) : (
                <EChart
                  option={spendingOption}
                  theme={theme}
                  height={Math.max(170, orderedSpending.length * 36 + 32)}
                  ariaLabel={
                    spendingMetric === 'spent'
                      ? 'What I spent on by total spent bar chart'
                      : 'What I spent on by count bar chart'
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
