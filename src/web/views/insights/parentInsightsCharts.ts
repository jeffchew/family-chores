// Pure chart formatting helpers and ECharts option builders for Parent Insights -> Chores & money
// (ADR 0031). Permanent.
// Why it exists: keeps the five ECharts configurations and ordering logic separate from React
// fetching/state in ParentHouseholdTab.tsx so chart rules are easy to read and test.
// Run by: ParentHouseholdTab.tsx.

import type { EChartsCoreOption } from 'echarts/core';
import { palettesDark, palettesLight } from '@carbon/echarts-theme';
import type {
  CategoryBreakdownItem,
  InsightsBucketUnit,
  ParentInsightsOverview,
  SpendingBreakdownItem,
  SpendingKind,
  TopChoreItem,
} from '../../api';
import { choreCategoryLabel } from '../../lib/categories';
import type { AppCarbonTheme } from '../../components/EChart';
import { formatDate, formatDollars } from '../../lib/format';

export function formatSignedDollars(cents: number): string {
  if (cents === 0) return formatDollars(0);
  return `${cents > 0 ? '+' : '-'}${formatDollars(Math.abs(cents))}`;
}

export function formatBucketLabel(key: string, unit: InsightsBucketUnit): string {
  const short = formatDate(key);
  return unit === 'week' ? `Wk ${short}` : short;
}

export function truncateLabel(text: string, max = 22): string {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

export function formatAxisDollars(val: number): string {
  const abs = Math.abs(val);
  const formatted = Number.isInteger(abs) ? `$${abs}` : `$${abs.toFixed(2)}`;
  return val < 0 ? `-${formatted}` : formatted;
}

/** Semantic Carbon chart colors for spending kinds, respecting light/dark theme contrast. */
export function spendingColor(kind: SpendingKind, theme: AppCarbonTheme, fallback: string): string {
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

export function parentInsightsPalette(theme: AppCarbonTheme): readonly string[] {
  return theme === 'g10' ? palettesLight.categorical : palettesDark.categorical;
}

/** 1. Earned vs. spent cash flow grouped bar chart. */
export function buildCashFlowOption(
  data: ParentInsightsOverview,
  theme: AppCarbonTheme,
): EChartsCoreOption {
  const earnedColor = theme === 'g10' ? '#007d79' : '#08bdba';
  const spentColor = theme === 'g10' ? '#d02670' : '#ff7eb6';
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
}

/** 2. Balance over time multi-line chart (one line per kid). */
export function buildBalanceOption(
  data: ParentInsightsOverview,
  theme: AppCarbonTheme,
): EChartsCoreOption {
  const palette = parentInsightsPalette(theme);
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
}

/** Orders categories bottom-to-top for the horizontal bar chart. */
export function orderCategories(
  items: readonly CategoryBreakdownItem[],
  metric: 'earned' | 'count',
): CategoryBreakdownItem[] {
  const sorted = [...items].sort((a, b) =>
    metric === 'earned'
      ? b.earnedCents - a.earnedCents || b.count - a.count
      : b.count - a.count || b.earnedCents - a.earnedCents,
  );
  return sorted.reverse();
}

/** 3. Chores by category horizontal bar chart ($ earned or count toggle). */
export function buildCategoryOption(
  orderedCategories: readonly CategoryBreakdownItem[],
  metric: 'earned' | 'count',
  theme: AppCarbonTheme,
): EChartsCoreOption {
  if (orderedCategories.length === 0) return {};
  const palette = parentInsightsPalette(theme);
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
      minInterval: metric === 'count' ? 1 : 0,
      axisLabel:
        metric === 'earned' ? { formatter: (v: number) => formatAxisDollars(v) } : undefined,
    },
    yAxis: {
      type: 'category',
      data: orderedCategories.map((c) => choreCategoryLabel(c.category)),
    },
    series: [
      {
        name: metric === 'earned' ? 'Earned' : 'Chores',
        type: 'bar',
        barMaxWidth: 22,
        data: orderedCategories.map((c, idx) => ({
          value: metric === 'earned' ? Number((c.earnedCents / 100).toFixed(2)) : c.count,
          itemStyle: { color: palette[idx % palette.length] },
        })),
      },
    ],
  };
}

/** Orders top chores bottom-to-top for the horizontal bar chart. */
export function orderTopChores(
  data: Pick<ParentInsightsOverview, 'topChores' | 'topChoresByCount'>,
  metric: 'earned' | 'count',
): TopChoreItem[] {
  const list =
    metric === 'count'
      ? (data.topChoresByCount ??
        [...data.topChores].sort(
          (a, b) =>
            b.count - a.count || b.earnedCents - a.earnedCents || a.title.localeCompare(b.title),
        ))
      : data.topChores;
  return [...list].reverse();
}

/** 4. Top chores horizontal bar chart ($ earned or completions toggle). */
export function buildTopChoresOption(
  orderedTopChores: readonly TopChoreItem[],
  metric: 'earned' | 'count',
  theme: AppCarbonTheme,
): EChartsCoreOption {
  if (orderedTopChores.length === 0) return {};
  const palette = parentInsightsPalette(theme);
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
          metric === 'count'
            ? `${item.count} ${item.count === 1 ? 'completion' : 'completions'} · ${formatDollars(item.earnedCents)}`
            : `${formatDollars(item.earnedCents)} · ${item.count} ${item.count === 1 ? 'completion' : 'completions'}`;
        return `${item.title}<br/>${summary}`;
      },
    },
    grid: { top: 8, right: 24, bottom: 20, left: 148 },
    xAxis: {
      type: 'value',
      minInterval: metric === 'count' ? 1 : 0,
      axisLabel:
        metric === 'earned' ? { formatter: (v: number) => formatAxisDollars(v) } : undefined,
    },
    yAxis: {
      type: 'category',
      data: orderedTopChores.map((c) => truncateLabel(c.title, 20)),
    },
    series: [
      {
        name: metric === 'earned' ? 'Earned' : 'Completions',
        type: 'bar',
        barMaxWidth: 20,
        itemStyle: {
          color: metric === 'earned' ? palette[0] : (palette[1] ?? palette[0]),
        },
        data: orderedTopChores.map((c) =>
          metric === 'earned' ? Number((c.earnedCents / 100).toFixed(2)) : c.count,
        ),
      },
    ],
  };
}

/** Orders spending breakdown items bottom-to-top for the horizontal bar chart. */
export function orderSpending(
  items: readonly SpendingBreakdownItem[],
  metric: 'spent' | 'count',
): SpendingBreakdownItem[] {
  const sorted = [...items].sort((a, b) =>
    metric === 'spent'
      ? b.spentCents - a.spentCents || b.count - a.count || a.label.localeCompare(b.label)
      : b.count - a.count || b.spentCents - a.spentCents || a.label.localeCompare(b.label),
  );
  return sorted.reverse();
}

/** 5. Rewards & spending breakdown horizontal bar chart ($ spent or count toggle). */
export function buildSpendingOption(
  orderedSpending: readonly SpendingBreakdownItem[],
  metric: 'spent' | 'count',
  theme: AppCarbonTheme,
): EChartsCoreOption {
  if (orderedSpending.length === 0) return {};
  const palette = parentInsightsPalette(theme);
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
          metric === 'count'
            ? `${item.count} ${item.count === 1 ? 'time' : 'times'} · ${formatDollars(item.spentCents)}`
            : `${formatDollars(item.spentCents)} · ${item.count} ${item.count === 1 ? 'time' : 'times'}`;
        return `${item.label}<br/>${summary}`;
      },
    },
    grid: { top: 8, right: 24, bottom: 20, left: 148 },
    xAxis: {
      type: 'value',
      minInterval: metric === 'count' ? 1 : 0,
      axisLabel:
        metric === 'spent' ? { formatter: (v: number) => formatAxisDollars(v) } : undefined,
    },
    yAxis: {
      type: 'category',
      data: orderedSpending.map((s) => truncateLabel(s.label, 20)),
    },
    series: [
      {
        name: metric === 'spent' ? 'Spent' : 'Count',
        type: 'bar',
        barMaxWidth: 22,
        data: orderedSpending.map((s, idx) => ({
          value: metric === 'spent' ? Number((s.spentCents / 100).toFixed(2)) : s.count,
          itemStyle: {
            color: spendingColor(s.kind, theme, palette[idx % palette.length] ?? '#0f62fe'),
          },
        })),
      },
    ],
  };
}
