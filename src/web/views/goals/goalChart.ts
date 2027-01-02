// ECharts option builder for the Kid Savings Goal forecast chart (ADR 0041). Permanent.
// Extracted from GoalPane.tsx so chart geometry and palette logic stay separate from React state.
import type { EChartsCoreOption } from 'echarts/core';
import { palettesDark, palettesLight } from '@carbon/echarts-theme';
import type { AppCarbonTheme } from '../../components/EChart';
import { formatDate, formatDollars } from '../../lib/format';
import type { Projection, SeriesPoint } from '../../../shared/goalPlanner';
import type {
  GoalForecastResponse,
  GoalForecastStatus,
  KidGoal,
  PlannerSeriesPoint,
} from '../../api';

export const GOAL_STATUS_LABEL: Record<GoalForecastStatus, string> = {
  reached: 'Reached!',
  ahead: 'Ahead of pace',
  on_track: 'On track',
  behind: 'Behind',
};
const MS_PER_DAY = 86_400_000;

/** A `YYYY-MM-DD` date as UTC midnight in ms, so the chart axis never shifts with the time zone. */
function ymdToMs(ymd: string): number {
  const [y = 1970, m = 1, d = 1] = ymd.split('-').map(Number);
  return Date.UTC(y, m - 1, d);
}

/** Rounds up to a tidy axis top: a multiple of $5, or of half the leading power of ten. */
function niceCeil(value: number): number {
  if (value <= 0) return 10;
  const step = Math.max(5, 10 ** Math.floor(Math.log10(value)) / 2);
  return Math.ceil(value / step) * step;
}

export interface ChartColors {
  expected: string;
  band: string;
  noGrowth: string;
  whatIf: string;
  target: string;
}

/** One palette for the chart and its key, so the swatches always match the lines. */
export function chartColors(theme: AppCarbonTheme): ChartColors {
  const paletteSet = theme === 'g100' ? palettesDark : palettesLight;
  const palette = paletteSet.categorical;
  return {
    expected: palette[0] ?? '#4589ff',
    band: palette[1] ?? '#78a9ff',
    noGrowth: palette[2] ?? '#a8c8ff',
    whatIf: palette[6] ?? '#42be65',
    target: paletteSet.alert[2] ?? '#f1c21b',
  };
}

/** A chart point: plain `[x, y]`, or one with its own symbol (the dot at a line's end). */
type ChartPoint =
  | [number, number]
  | {
      value: [number, number];
      symbol: string;
      symbolSize: number;
      itemStyle: { color: string; opacity: number };
    };

/**
 * Builds the forecast chart. The x axis runs from today to the latest of the goal date and the
 * projected dates, no further: the slow-weeks run can go on for three years when the kid never
 * gets there, and drawing all of it squashes the part that matters into a corner.
 */
export function buildChartOption(
  goal: KidGoal,
  baseline: GoalForecastResponse,
  whatIfProjection: Projection | null,
  theme: AppCarbonTheme,
): EChartsCoreOption {
  const colors = chartColors(theme);
  const hasWhatIf = whatIfProjection !== null;

  const startMs = ymdToMs(baseline.expected.series[0]?.date ?? goal.targetDate);
  const lastYmd = [
    goal.targetDate,
    baseline.expected.projectedDate,
    whatIfProjection?.projectedDate,
  ].reduce<string>((latest, d) => (d && d > latest ? d : latest), goal.targetDate);
  const endMs = Math.max(ymdToMs(lastYmd), startMs + 7 * MS_PER_DAY);
  // A little room on the right so the goal-date line is not pinned to the edge.
  const axisEndMs = endMs + Math.round((endMs - startMs) * 0.03);

  const toXY = (pts: PlannerSeriesPoint[] | SeriesPoint[]): [number, number][] =>
    pts
      .map((p): [number, number] => [ymdToMs(p.date), p.countedCents / 100])
      .filter(([x]) => x <= endMs);

  const targetValue = goal.targetCents / 100;
  const expectedData = toXY(baseline.expected.series);
  const noGrowthData = toXY(baseline.noGrowth.series);
  const whatIfData = hasWhatIf ? toXY(whatIfProjection.series) : [];

  // Each line that gets there ends in a dot; hovering it says how many days that takes.
  const endDays: Record<string, { x: number; days: number }> = {};
  const withEndDot = (
    name: string,
    data: [number, number][],
    projection: Projection | GoalForecastResponse['expected'],
    color: string,
    opacity = 1,
  ): ChartPoint[] => {
    const last = data[data.length - 1];
    if (
      !last ||
      projection.reachedDay === null ||
      !projection.projectedDate ||
      last[0] !== ymdToMs(projection.projectedDate)
    ) {
      return data;
    }
    endDays[name] = { x: last[0], days: projection.reachedDay };
    return [
      ...data.slice(0, -1),
      {
        value: last,
        symbol: 'circle',
        symbolSize: 10,
        itemStyle: { color, opacity },
      },
    ];
  };
  const expectedName = hasWhatIf ? 'Current plan' : 'Expected';
  const expectedLineData = withEndDot(
    expectedName,
    expectedData,
    baseline.expected,
    colors.expected,
    hasWhatIf ? 0.4 : 1,
  );
  const noGrowthLineData = withEndDot(
    'No growth',
    noGrowthData,
    baseline.noGrowth,
    colors.noGrowth,
  );
  const whatIfLineData = whatIfProjection
    ? withEndDot('New plan', whatIfData, whatIfProjection, colors.whatIf)
    : [];

  // The slow-weeks band, on the expected line's own dates so the two stacked series line up.
  const slowAll = baseline.slow.series.map((p): [number, number] => [
    ymdToMs(p.date),
    p.countedCents / 100,
  ]);
  const slowAt = (ms: number): number => {
    let value = slowAll[0]?.[1] ?? 0;
    for (const [x, y] of slowAll) {
      if (x > ms) break;
      value = y;
    }
    return value;
  };
  const bandLower = expectedData.map(([x, y]): [number, number] => [x, Math.min(y, slowAt(x))]);
  const bandGap = expectedData.map(([x, y], i): [number, number] => [
    x,
    Math.max(0, y - (bandLower[i]?.[1] ?? y)),
  ]);

  const yMax = niceCeil(
    Math.max(
      targetValue,
      ...expectedData.map(([, y]) => y),
      ...noGrowthData.map(([, y]) => y),
      ...whatIfData.map(([, y]) => y),
    ) * 1.05,
  );

  const series: EChartsCoreOption['series'] = [
    // Lower bound of band (slow weeks). Fill under it.
    {
      name: '_lower',
      type: 'line' as const,
      data: bandLower,
      lineStyle: { opacity: 0 },
      areaStyle: { color: 'transparent' },
      symbol: 'none',
      stack: 'band',
      stackStrategy: 'all' as const,
      z: 1,
    },
    // Gap between slow and expected. Fill with band color.
    {
      name: '_band',
      type: 'line' as const,
      data: bandGap,
      lineStyle: { opacity: 0 },
      areaStyle: { color: colors.band, opacity: 0.25 },
      symbol: 'none',
      stack: 'band',
      stackStrategy: 'all' as const,
      z: 1,
    },
    // Expected / current-plan line (faded to ghost when what-if differs).
    {
      name: expectedName,
      type: 'line' as const,
      data: expectedLineData,
      lineStyle: {
        color: colors.expected,
        width: hasWhatIf ? 1 : 2,
        opacity: hasWhatIf ? 0.4 : 1,
        type: hasWhatIf ? ('dashed' as const) : ('solid' as const),
      },
      itemStyle: { color: colors.expected, opacity: hasWhatIf ? 0.4 : 1 },
      symbol: 'none',
      z: 2,
      markLine:
        !hasWhatIf && baseline.expected.projectedDate
          ? {
              silent: true,
              symbol: ['none', 'arrow'],
              lineStyle: { color: colors.expected, type: 'dashed' },
              data: [{ name: 'Goal reached', xAxis: ymdToMs(baseline.expected.projectedDate) }],
              label: { formatter: 'Goal!' },
            }
          : undefined,
    },
    // No-growth line (faint).
    {
      name: 'No growth',
      type: 'line' as const,
      data: noGrowthLineData,
      lineStyle: { color: colors.noGrowth, width: 1, type: 'dotted' },
      itemStyle: { color: colors.noGrowth },
      symbol: 'none',
      z: 2,
    },
    // What-if line (green, only when changed from baseline).
    ...(hasWhatIf
      ? [
          {
            name: 'New plan',
            type: 'line' as const,
            data: whatIfLineData,
            lineStyle: { color: colors.whatIf, width: 2 },
            itemStyle: { color: colors.whatIf },
            symbol: 'none',
            z: 3,
            markLine: whatIfProjection.projectedDate
              ? {
                  silent: true,
                  symbol: ['none', 'arrow'],
                  lineStyle: { color: colors.whatIf, type: 'dashed' },
                  data: [{ name: 'What-if goal', xAxis: ymdToMs(whatIfProjection.projectedDate) }],
                  label: { formatter: 'Goal!', color: colors.whatIf },
                }
              : undefined,
          },
        ]
      : []),
    // Target horizontal + vertical lines.
    {
      name: '_target',
      type: 'line' as const,
      data: [],
      markLine: {
        silent: true,
        symbol: 'none',
        lineStyle: { color: colors.target, type: 'dashed', width: 1 },
        data: [
          {
            name: `Target ${formatDollars(goal.targetCents)}`,
            yAxis: targetValue,
            label: {
              show: true,
              formatter: `Goal ${formatDollars(goal.targetCents)}`,
              position: 'insideStartTop',
            },
          },
          { name: `Goal date ${formatDate(goal.targetDate)}`, xAxis: ymdToMs(goal.targetDate) },
        ],
        label: { show: false },
      },
      z: 4,
    },
  ];

  // Whole-year spans label the axis with month and year, shorter ones with month and day.
  const dateFormat: Intl.DateTimeFormatOptions =
    (axisEndMs - startMs) / MS_PER_DAY > 300
      ? { month: 'short', year: 'numeric', timeZone: 'UTC' }
      : { month: 'short', day: 'numeric', timeZone: 'UTC' };

  return {
    tooltip: {
      trigger: 'axis',
      confine: true,
      formatter: (params: unknown) => {
        if (!Array.isArray(params)) return '';
        const rows: string[] = [];
        for (const p of params) {
          if (typeof p === 'object' && p !== null && 'seriesName' in p && 'value' in p) {
            const item = p as { seriesName: string; value: [number, number] };
            if (item.seriesName && !item.seriesName.startsWith('_')) {
              rows.push(
                `<strong>${item.seriesName}:</strong> $${Number(item.value[1]).toFixed(2)}`,
              );
              const end = endDays[item.seriesName];
              if (end && end.x === item.value[0]) {
                rows.push(`Goal reached in ${end.days} ${end.days === 1 ? 'day' : 'days'}`);
              }
            }
          }
        }
        const first = params[0] as { axisValue: number } | undefined;
        if (!first) return '';
        const day = new Date(first.axisValue).toLocaleDateString('en-US', {
          month: 'short',
          day: 'numeric',
          year: 'numeric',
          timeZone: 'UTC',
        });
        return `${day}<br/>${rows.join('<br/>')}`;
      },
    },
    legend: { show: false },
    // containLabel keeps the axis labels inside the chart on a narrow phone screen.
    grid: { top: 24, bottom: 8, left: 8, right: 16, containLabel: true },
    xAxis: {
      type: 'time',
      min: startMs,
      max: axisEndMs,
      splitNumber: 4,
      axisLabel: {
        hideOverlap: true,
        formatter: (value: number) => new Date(value).toLocaleDateString('en-US', dateFormat),
      },
      splitLine: { show: false },
    },
    yAxis: {
      type: 'value',
      axisLabel: { formatter: (value: number) => `$${value.toFixed(0)}` },
      splitLine: { lineStyle: { type: 'dashed' } },
      min: 0,
      max: yMax,
    },
    series,
    aria: {
      enabled: true,
      label: {
        description: `Forecast chart for ${goal.title}: ${GOAL_STATUS_LABEL[baseline.status]}`,
      },
    },
  };
}
