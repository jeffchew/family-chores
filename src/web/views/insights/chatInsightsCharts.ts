// Topic metadata and pure ECharts option builders for parent Chat insights (ADR 0030). Permanent.
// Why it exists: keeps the five chart configurations and topic display labels separate from
// fetching, digest generation, and log pagination in ChatInsights.tsx.
// Run by: ChatInsights.tsx and ChatInsightsLog.tsx.

import type { EChartsCoreOption } from 'echarts/core';
import { palettesDark, palettesLight, sequentialBlue } from '@carbon/echarts-theme';
import type { ChatInsightsSummary, ChatTopic } from '../../api';
import type { AppCarbonTheme } from '../../components/EChart';
import { formatDate } from '../../lib/format';

export const TOPIC_META: Record<
  ChatTopic,
  {
    label: string;
    tagType: 'blue' | 'teal' | 'purple' | 'cyan' | 'magenta' | 'cool-gray';
  }
> = {
  chores: { label: 'Chores', tagType: 'blue' },
  balance: { label: 'Balance & money', tagType: 'teal' },
  rewards: { label: 'Rewards & shop', tagType: 'purple' },
  transfers: { label: 'Transfers', tagType: 'cyan' },
  bonuses: { label: 'Bonuses', tagType: 'magenta' },
  general: { label: 'General / off-topic', tagType: 'cool-gray' },
};

const WEEKDAY_LABELS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'];
const TIME_SLOT_LABELS = [
  'Morning (5a–12p)',
  'Afternoon (12–5p)',
  'Evening (5–9p)',
  'Late (9p–5a)',
];

/** Formats a period key (`YYYY-MM-DD`) cleanly for the activity X-axis. */
function formatPeriodLabel(period: string, granularity: 'day' | 'week'): string {
  const short = formatDate(period);
  return granularity === 'week' ? `Wk ${short}` : short;
}

function chatPalette(theme: AppCarbonTheme): readonly string[] {
  return theme === 'g10' ? palettesLight.categorical : palettesDark.categorical;
}

function chatMutedColor(theme: AppCarbonTheme): string {
  return theme === 'g10' ? '#525252' : '#c6c6c6';
}

/** 1. Stacked daily/weekly bar chart colored per kid. */
export function buildActivityOption(
  summary: ChatInsightsSummary,
  selectedKidId: number | undefined,
  theme: AppCarbonTheme,
): EChartsCoreOption {
  const palette = chatPalette(theme);
  const kidsInSeries =
    selectedKidId !== undefined
      ? summary.byKid.filter((k) => k.kidId === selectedKidId)
      : summary.byKid;
  const labels = summary.byPeriod.map((b) => formatPeriodLabel(b.period, summary.granularity));
  const series =
    kidsInSeries.length > 0
      ? kidsInSeries.map((kid, idx) => ({
          name: kid.displayName,
          type: 'bar',
          stack: 'questions',
          barMaxWidth: 28,
          itemStyle: { color: palette[idx % palette.length] },
          data: summary.byPeriod.map((bucket) => bucket.byKid[String(kid.kidId)] ?? 0),
        }))
      : [
          {
            name: 'Questions',
            type: 'bar',
            barMaxWidth: 28,
            data: summary.byPeriod.map((bucket) => bucket.total),
          },
        ];

  return {
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
    legend: { bottom: 0, left: 0 },
    grid: { top: 16, right: 12, bottom: 44, left: 36 },
    xAxis: {
      type: 'category',
      data: labels,
      axisLabel: { interval: 'auto', hideOverlap: true },
    },
    yAxis: {
      type: 'value',
      minInterval: 1,
    },
    series,
  };
}

/** 2. Interactive horizontal Topic Mix bar chart. */
export function buildTopicOption(
  orderedTopics: readonly { topic: ChatTopic; count: number }[],
  selectedTopic: ChatTopic | undefined,
  theme: AppCarbonTheme,
): EChartsCoreOption {
  const palette = chatPalette(theme);
  const mutedColor = chatMutedColor(theme);
  return {
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
    grid: { top: 8, right: 28, bottom: 16, left: 118 },
    xAxis: { type: 'value', minInterval: 1 },
    yAxis: {
      type: 'category',
      data: orderedTopics.map((t) => TOPIC_META[t.topic].label),
    },
    series: [
      {
        name: 'Questions',
        type: 'bar',
        barMaxWidth: 22,
        cursor: 'pointer',
        data: orderedTopics.map((t, idx) => ({
          value: t.count,
          topic: t.topic,
          itemStyle: {
            color: palette[(orderedTopics.length - 1 - idx) % palette.length],
            opacity: selectedTopic && selectedTopic !== t.topic ? 0.35 : 1,
          },
        })),
        label: {
          show: true,
          position: 'right',
          color: mutedColor,
          formatter: (p: { value?: unknown }) => (Number(p.value) > 0 ? String(p.value) : ''),
        },
      },
    ],
  };
}

/** 3. 7x4 Day-of-week x Time-of-day heatmap. */
export function buildHeatmapOption(
  summary: ChatInsightsSummary,
  theme: AppCarbonTheme,
): EChartsCoreOption {
  const maxCount = Math.max(1, ...summary.heatmap.map((h) => h.count));
  const heatColors =
    theme === 'g10'
      ? ['#e0e0e0', sequentialBlue[2], sequentialBlue[4], sequentialBlue[6], sequentialBlue[8]]
      : ['#262626', '#002d9c', '#0043ce', '#4589ff', '#a6c8ff'];
  const data = summary.heatmap.map((cell) => [cell.weekday, 3 - cell.slot, cell.count]);

  return {
    tooltip: {
      position: 'top',
      formatter: (params: { value?: [number, number, number] }) => {
        const [wd = 0, invSlot = 0, count = 0] = params.value ?? [];
        const dayName = WEEKDAY_LABELS[wd] ?? '';
        const slotName = TIME_SLOT_LABELS[3 - invSlot] ?? '';
        return `${dayName}, ${slotName}: <strong>${count}</strong> ${count === 1 ? 'question' : 'questions'}`;
      },
    },
    grid: { top: 8, right: 12, bottom: 28, left: 118 },
    xAxis: {
      type: 'category',
      data: WEEKDAY_LABELS,
      splitArea: { show: false },
    },
    yAxis: {
      type: 'category',
      data: [...TIME_SLOT_LABELS].reverse(),
      splitArea: { show: false },
    },
    visualMap: {
      show: false,
      min: 0,
      max: maxCount,
      inRange: { color: heatColors },
    },
    series: [
      {
        name: 'Questions',
        type: 'heatmap',
        data,
        itemStyle: {
          borderColor: theme === 'g10' ? '#ffffff' : '#161616',
          borderWidth: 2,
        },
        label: {
          show: true,
          formatter: (params: { value?: [number, number, number] }) => {
            const count = params.value?.[2] ?? 0;
            return count > 0 ? String(count) : '';
          },
        },
      },
    ],
  };
}

/** 4a. Custom typed vs. Starter chip horizontal stacked bar. */
export function buildStyleSplitOption(
  summary: ChatInsightsSummary,
  theme: AppCarbonTheme,
): EChartsCoreOption {
  const palette = chatPalette(theme);
  const totalMsg = Math.max(1, summary.totals.messages);
  const customPct = Math.round((summary.totals.customCount / totalMsg) * 100);
  const starterPct = summary.totals.messages === 0 ? 0 : 100 - customPct;

  return {
    tooltip: {
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      formatter: () =>
        `Custom typed: <strong>${summary.totals.customCount}</strong> (${customPct}%)<br/>Starter chip: <strong>${summary.totals.starterCount}</strong> (${starterPct}%)`,
    },
    legend: { bottom: 0, left: 0 },
    grid: { top: 8, right: 16, bottom: 34, left: 8 },
    xAxis: { type: 'value', max: 100, show: false },
    yAxis: { type: 'category', data: ['Questions'], show: false },
    series: [
      {
        name: `Custom typed (${summary.totals.customCount})`,
        type: 'bar',
        stack: 'kind',
        barWidth: 24,
        itemStyle: { color: palette[0] },
        data: [customPct],
      },
      {
        name: `Starter chip (${summary.totals.starterCount})`,
        type: 'bar',
        stack: 'kind',
        barWidth: 24,
        itemStyle: { color: palette[1] },
        data: [starterPct],
      },
    ],
  };
}

/** 4b. Conversation depth horizontal bar chart. */
export function buildDepthOption(
  summary: ChatInsightsSummary,
  theme: AppCarbonTheme,
): EChartsCoreOption {
  const palette = chatPalette(theme);
  const mutedColor = chatMutedColor(theme);
  const { singleTurn, short, deep } = summary.conversationDepth;
  return {
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
    grid: { top: 8, right: 24, bottom: 18, left: 82 },
    xAxis: { type: 'value', minInterval: 1 },
    yAxis: {
      type: 'category',
      data: ['4+ turns', '2–3 turns', '1 turn'],
    },
    series: [
      {
        name: 'Conversations',
        type: 'bar',
        barMaxWidth: 20,
        itemStyle: { color: palette[2] },
        data: [deep, short, singleTurn],
        label: {
          show: true,
          position: 'right',
          color: mutedColor,
          formatter: (p: { value?: unknown }) => (Number(p.value) > 0 ? String(p.value) : ''),
        },
      },
    ],
  };
}
