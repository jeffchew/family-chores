// Goal pane for the kid Investments view (ADR 0041 steps 4–5). Permanent.
//
// Why it exists: the third sub-pane of the Investments ContentSwitcher shows a kid's active
// savings goal — a progress ring (counted vs. target), a status chip, a headline sentence, a
// what-if panel (allocation bar + steppers + lever cards), a forecast chart (expected line,
// slow-weeks band, what-if line, ghost baseline line, target line, vault maturity markers), and
// recent goal history. A kid with no goal sees an explainer and a Set a goal button.
// Run by: Investments.tsx when the "Goal" pane is active.

import {
  type CSSProperties,
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useMemo,
  useState,
} from 'react';
import type { EChartsCoreOption } from 'echarts/core';
import { palettesDark, palettesLight } from '@carbon/echarts-theme';
import {
  Button,
  InlineLoading,
  InlineNotification,
  Select,
  SelectItem,
  Slider,
  Tag,
  Tile,
} from '@carbon/react';
import {
  ArrowRight,
  Calendar,
  CheckmarkFilled,
  IncreaseLevel,
  Subtract,
  Target,
} from '@carbon/icons-react';
import { LazyViewErrorBoundary } from '../../components/AppErrorBoundary';
import type { AppCarbonTheme } from '../../components/EChart';
import { formatDate, formatDollars } from '../../lib/format';
import { hasRewardMedia, RewardMedia } from '../../components/RewardMedia';
import { INVESTMENT_TERM_PRESETS } from '../../lib/investments';
import {
  classifyStatus,
  daysSooner,
  type PlannerInput,
  type PlannerPlan,
  projectPlan,
  type Projection,
  type SeriesPoint,
} from '../../lib/goalPlanner';
import {
  type GoalForecastResponse,
  type GoalForecastStatus,
  type GoalPlannerInputs,
  type KidGoal,
  type KidGoalPayload,
  type PlannerSeriesPoint,
} from '../../api';

const EChart = lazy(() => import('../../components/EChart').then((m) => ({ default: m.EChart })));

// --- Status helpers ---

const STATUS_LABEL: Record<GoalForecastStatus, string> = {
  reached: 'Reached!',
  ahead: 'Ahead of pace',
  on_track: 'On track',
  behind: 'Behind',
};

const STATUS_TAG_TYPE: Record<GoalForecastStatus, 'green' | 'teal' | 'blue' | 'red'> = {
  reached: 'green',
  ahead: 'teal',
  on_track: 'blue',
  behind: 'red',
};

/** Returns the headline sentence below the status chip. */
function headlineSentence(goal: KidGoal, forecast: GoalForecastResponse): string {
  const { status } = forecast;
  if (status === 'reached') {
    return goal.kind === 'reward'
      ? `You have enough for ${goal.title}!`
      : "You've reached your savings goal!";
  }
  const target = formatDate(goal.targetDate);
  if (status === 'ahead' && forecast.expected.projectedDate) {
    const proj = formatDate(forecast.expected.projectedDate);
    const daysEarly = daysBetween(forecast.expected.projectedDate, goal.targetDate);
    return `You'll hit it on ${proj}, ${daysEarly} ${daysEarly === 1 ? 'day' : 'days'} early!`;
  }
  if (status === 'on_track' && forecast.expected.projectedDate) {
    const proj = formatDate(forecast.expected.projectedDate);
    return `You're on track to reach it by ${proj}!`;
  }
  // behind
  if (!forecast.expected.projectedDate) {
    return `At this pace you won't reach it by ${target}. Try saving a little more each week.`;
  }
  const proj = formatDate(forecast.expected.projectedDate);
  return `At this pace you'll reach it on ${proj}, after your goal date of ${target}.`;
}

function daysBetween(fromYmd: string, toYmd: string): number {
  const MS = 86_400_000;
  const parse = (s: string): number => {
    const [y = 1970, m = 1, d = 1] = s.split('-').map(Number);
    return Date.UTC(y, m - 1, d) / MS;
  };
  return parse(toYmd) - parse(fromYmd);
}

// --- Progress ring (SVG) ---

interface ProgressRingProps {
  countedCents: number;
  targetCents: number;
}

function ProgressRing({ countedCents, targetCents }: ProgressRingProps) {
  const pct = targetCents > 0 ? Math.min(1, countedCents / targetCents) : 0;
  const r = 44;
  const circum = 2 * Math.PI * r;
  const dash = pct * circum;

  return (
    <svg className="goal-ring" viewBox="0 0 100 100" aria-hidden="true" focusable="false">
      {/* Track */}
      <circle cx="50" cy="50" r={r} fill="none" stroke="var(--cds-layer-02)" strokeWidth="8" />
      {/* Progress arc, starts at top (−90°) */}
      <circle
        cx="50"
        cy="50"
        r={r}
        fill="none"
        stroke="var(--cds-interactive)"
        strokeWidth="8"
        strokeLinecap="round"
        strokeDasharray={`${dash} ${circum}`}
        transform="rotate(-90 50 50)"
      />
    </svg>
  );
}

// --- What-if panel state ---

/** Most extra chores a week the what-if slider can add. */
const MAX_EXTRA_CHORES = 20;

interface WhatIfState {
  savingsCents: number;
  vaultCents: number;
  vaultTermDays: 14 | 30 | 90;
  extraChoresPerWeek: number;
  spendingCents: number;
}

type WhatIfAction =
  | { type: 'savings'; cents: number }
  | { type: 'vault'; cents: number }
  | { type: 'term'; days: 14 | 30 | 90 }
  | { type: 'chores'; count: number }
  | { type: 'spending'; cents: number }
  /** Replaces the whole what-if, for Reset and for lever cards that move several controls. */
  | { type: 'set'; state: WhatIfState };

function whatIfReducer(state: WhatIfState, action: WhatIfAction): WhatIfState {
  switch (action.type) {
    case 'savings':
      return { ...state, savingsCents: Math.max(0, action.cents) };
    case 'vault':
      return { ...state, vaultCents: Math.max(0, action.cents) };
    case 'term':
      return { ...state, vaultTermDays: action.days };
    case 'chores':
      return {
        ...state,
        extraChoresPerWeek: Math.min(MAX_EXTRA_CHORES, Math.max(0, action.count)),
      };
    case 'spending':
      return { ...state, spendingCents: Math.max(0, action.cents) };
    case 'set':
      return action.state;
  }
}

/** Narrows a number to a Time Vault term the planner supports. */
function asVaultTerm(days: number): 14 | 30 | 90 | null {
  return days === 14 || days === 30 || days === 90 ? days : null;
}

/**
 * Top of the money sliders in whole dollars: what the kid could earn in a week (usual income plus
 * the most extra chores), or any value already in play if that is higher. A multiple of $5, never
 * under $20, so the slider is not cramped for a kid with little income.
 */
function sliderMaxDollars(pi: GoalPlannerInputs, whatIf: WhatIfState): number {
  const highestCents = Math.max(
    pi.incomeCents + MAX_EXTRA_CHORES * pi.choreValueCents,
    pi.baselinePlan.savingsCents,
    pi.baselinePlan.vaultCents,
    pi.baselinePlan.spendingCents,
    whatIf.savingsCents,
    whatIf.vaultCents,
    whatIf.spendingCents,
  );
  return Math.max(20, Math.ceil(highestCents / 500) * 5);
}

const dollarLabel = (value: number): string => `$${value}`;

function planFromState(s: WhatIfState): PlannerPlan {
  return {
    savingsCents: s.savingsCents,
    vaultCents: s.vaultCents,
    vaultTermDays: s.vaultTermDays,
    extraChoresPerWeek: s.extraChoresPerWeek,
    spendingCents: s.spendingCents,
  };
}

function inputFromApi(pi: GoalPlannerInputs): PlannerInput {
  return {
    todayYmd: pi.todayYmd,
    targetCents: pi.targetCents,
    targetDate: pi.targetDate,
    savingsCents: pi.savingsCents,
    vaults: pi.vaults,
    incomeCents: pi.incomeCents,
    slowIncomeCents: pi.slowIncomeCents,
    choreValueCents: pi.choreValueCents,
    activeWeeks: pi.activeWeeks,
  };
}

// --- Forecast chart (ECharts line + area band + what-if ghost) ---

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

interface ChartColors {
  expected: string;
  band: string;
  noGrowth: string;
  whatIf: string;
  target: string;
}

/** One palette for the chart and its key, so the swatches always match the lines. */
function chartColors(theme: AppCarbonTheme): ChartColors {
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
        description: `Forecast chart for ${goal.title}: ${STATUS_LABEL[baseline.status]}`,
      },
    },
  };
}

interface ChartKeyProps {
  theme: AppCarbonTheme;
  hasWhatIf: boolean;
  showBand: boolean;
}

/** The chart's key, drawn in HTML so the swatches reuse the chart's own colors. */
function ChartKey({ theme, hasWhatIf, showBand }: ChartKeyProps) {
  const colors = chartColors(theme);
  const items: Array<{
    key: string;
    label: string;
    shape: 'line' | 'dotted' | 'band';
    color: string;
  }> = [
    {
      key: 'expected',
      label: hasWhatIf ? 'Current plan' : 'Expected',
      shape: 'line',
      color: colors.expected,
    },
    ...(showBand
      ? [{ key: 'band', label: 'Slow weeks', shape: 'band' as const, color: colors.band }]
      : []),
    { key: 'nogrowth', label: 'No growth', shape: 'dotted', color: colors.noGrowth },
    ...(hasWhatIf
      ? [{ key: 'whatif', label: 'New plan', shape: 'line' as const, color: colors.whatIf }]
      : []),
  ];
  return (
    <ul className="goal-chart-key">
      {items.map((item) => (
        <li key={item.key}>
          <span
            className={`goal-chart-swatch goal-chart-swatch-${item.shape}`}
            style={{ '--goal-swatch': item.color } as CSSProperties}
            aria-hidden="true"
          />
          {item.label}
        </li>
      ))}
    </ul>
  );
}

// --- History list ---

interface GoalHistoryProps {
  recent: KidGoalPayload['recent'];
}

function GoalHistory({ recent }: GoalHistoryProps) {
  if (recent.length === 0) return null;
  return (
    <Tile className="savings-interest-tile">
      <div className="savings-interest-head">
        <h3>Past goals</h3>
      </div>
      <div className="invest-insight-list">
        {recent.map((entry) => (
          <div key={entry.id} className="invest-insight-row">
            <div className="invest-insight-copy">
              <div className="invest-insight-title">{entry.title}</div>
              <div className="chore-meta">
                {formatDollars(entry.targetCents)} · Target {formatDate(entry.targetDate)}
              </div>
            </div>
            <Tag size="sm" type={entry.status === 'completed' ? 'green' : 'gray'}>
              {entry.status === 'completed' ? 'Completed' : 'Cancelled'}
            </Tag>
          </div>
        ))}
      </div>
    </Tile>
  );
}

// --- Lever cards ---

/** One idea the kid could do to reach the goal sooner. */
interface Lever {
  key: string;
  icon: ReactNode;
  text: string;
  /** The plan after the idea. Null for the idea about moving the goal date. */
  next: WhatIfState | null;
  /** Days sooner than the plan now. Infinity when the idea turns "never" into a date. */
  impact: number;
}

/** Most ideas shown at once, best first. */
const MAX_LEVERS = 5;

/** Days sooner `next` reaches the goal than `current`. 0 when it does not help. */
function impactDays(current: Projection, next: Projection): number {
  if (next.reachedDay === null) return 0;
  if (current.reachedDay === null) return Number.POSITIVE_INFINITY;
  return current.reachedDay - next.reachedDay;
}

function soonerText(days: number): string {
  if (!Number.isFinite(days)) return 'Gets you there';
  return `${days} ${days === 1 ? 'day' : 'days'} sooner`;
}

/**
 * Builds the ideas from the kid's own chores and spending. Each idea moves the controls it
 * really affects: an extra chore also puts its pay into Savings, and skipping a reward moves that
 * money from spending into Savings. Savings is capped by what the week can afford, so changing
 * only one side would do nothing.
 */
function buildLevers(
  plannerInputs: GoalPlannerInputs,
  whatIf: WhatIfState,
  goalTitle: string,
  canEditGoal: boolean,
): Lever[] {
  const input = inputFromApi(plannerInputs);
  const current = projectPlan(input, planFromState(whatIf));
  const levers: Lever[] = [];
  const add = (key: string, icon: ReactNode, text: string, next: WhatIfState) => {
    levers.push({
      key,
      icon,
      text,
      next,
      impact: impactDays(current, projectPlan(input, planFromState(next))),
    });
  };

  // "More chores" ideas, one per repeatable chore with headroom.
  // Credit the specific chore's payout directly to weekly income and Savings instead of adding an
  // average-priced extra chore, so high-payout chores are not clamped by a lower average chore value.
  if (whatIf.extraChoresPerWeek < MAX_EXTRA_CHORES) {
    for (let i = 0; i < plannerInputs.choreHeadroom.length; i += 1) {
      const chore = plannerInputs.choreHeadroom[i]!;
      if (chore.valueCents <= 0) continue;
      const choreInput: PlannerInput = {
        ...input,
        incomeCents: input.incomeCents + chore.valueCents,
      };
      const next: WhatIfState = {
        ...whatIf,
        savingsCents: whatIf.savingsCents + chore.valueCents,
      };
      levers.push({
        key: `chore-${i}-${chore.title}`,
        icon: <IncreaseLevel size={16} aria-hidden="true" />,
        text: `Do 1 more "${chore.title}" a week (+${formatDollars(chore.valueCents)}/week into Savings)`,
        next,
        impact: impactDays(current, projectPlan(choreInput, planFromState(next))),
      });
    }
  }

  // "Spend less on a reward" ideas. Never suggest skipping the goal reward itself.
  if (whatIf.spendingCents > 0) {
    for (const item of plannerInputs.spendingBreakdown) {
      if (item.title === goalTitle || item.weeklyMedianCents <= 0) continue;
      const saved = Math.min(item.weeklyMedianCents, whatIf.spendingCents);
      add(
        `skip-${item.title}`,
        <Subtract size={16} aria-hidden="true" />,
        `Skip one "${item.title}" a week (+${formatDollars(saved)}/week into Savings)`,
        {
          ...whatIf,
          spendingCents: whatIf.spendingCents - saved,
          savingsCents: whatIf.savingsCents + saved,
        },
      );
    }
  }

  // "Save more from leftover" idea.
  const leftover = Math.max(
    0,
    input.incomeCents +
      whatIf.extraChoresPerWeek * input.choreValueCents -
      whatIf.savingsCents -
      whatIf.vaultCents -
      whatIf.spendingCents,
  );
  if (leftover >= 100) {
    add(
      'save-leftover',
      <ArrowRight size={16} aria-hidden="true" />,
      `Move ${formatDollars(leftover)} of your leftover money into Savings each week`,
      { ...whatIf, savingsCents: whatIf.savingsCents + leftover },
    );
  }

  // "Move the date" idea: the date is part of the goal (Edit goal), not of the plan.
  if (canEditGoal && current.projectedDate && current.projectedDate !== input.targetDate) {
    levers.push({
      key: 'move-date',
      icon: <Calendar size={16} aria-hidden="true" />,
      text: `At your usual pace you'd reach it by ${formatDate(current.projectedDate)}. You could move your goal date to match.`,
      next: null,
      impact: 0,
    });
  }

  return levers;
}

interface IdeaListProps {
  plannerInputs: GoalPlannerInputs;
  /** The kid's real plan today. Ideas are measured against it, so the list does not move as the sliders do. */
  baseline: WhatIfState;
  goalTitle: string;
  canEditGoal: boolean;
}

/** A plain list of things the kid could do. It is advice to read, so nothing in it is tappable. */
function IdeaList({ plannerInputs, baseline, goalTitle, canEditGoal }: IdeaListProps) {
  const ideas = useMemo(() => {
    const all = buildLevers(plannerInputs, baseline, goalTitle, canEditGoal);
    // Only ideas that help, best first. The date idea is about the goal, so it stays last.
    const helpful = all
      .filter((l) => l.next !== null && l.impact > 0)
      .sort((a, b) => b.impact - a.impact)
      .slice(0, MAX_LEVERS);
    return [...helpful, ...all.filter((l) => l.next === null)];
  }, [plannerInputs, baseline, goalTitle, canEditGoal]);

  if (ideas.length === 0) return null;

  return (
    <Tile className="savings-interest-tile">
      <div className="savings-interest-head">
        <h3>Ideas to get there faster</h3>
      </div>
      <ul className="goal-lever-list">
        {ideas.map((idea) => (
          <li key={idea.key} className="goal-lever-card">
            <span className="goal-lever-icon">{idea.icon}</span>
            <span className="goal-lever-text">{idea.text}</span>
            {idea.next !== null && (
              <Tag size="sm" type="green">
                {soonerText(idea.impact)}
              </Tag>
            )}
          </li>
        ))}
      </ul>
    </Tile>
  );
}
// --- Main component ---

interface GoalPaneProps {
  data: KidGoalPayload;
  theme: AppCarbonTheme;
  onSetGoal: () => void;
  onCancelGoal: () => void;
  onCompleteGoal: () => void;
}

/**
 * Third sub-pane of the kid Investments screen. Shows the active goal with a progress ring,
 * status chip, headline sentence, what-if panel (steps, allocation bar, lever cards), and ECharts
 * forecast chart. A kid with no goal sees an explainer and a Set a goal button.
 */
export function GoalPane({ data, theme, onSetGoal, onCancelGoal, onCompleteGoal }: GoalPaneProps) {
  const { goal, countedCents, plannerInputs, forecast } = data;
  const [chartRetry, setChartRetry] = useState(0);

  // What-if state: starts at the baseline plan, reset when the goal changes.
  const baselineState: WhatIfState = useMemo(
    () =>
      plannerInputs
        ? {
            savingsCents: plannerInputs.baselinePlan.savingsCents,
            vaultCents: plannerInputs.baselinePlan.vaultCents,
            vaultTermDays: plannerInputs.baselinePlan.vaultTermDays,
            extraChoresPerWeek: plannerInputs.baselinePlan.extraChoresPerWeek,
            spendingCents: plannerInputs.baselinePlan.spendingCents,
          }
        : {
            savingsCents: 0,
            vaultCents: 0,
            vaultTermDays: 14 as const,
            extraChoresPerWeek: 0,
            spendingCents: 0,
          },
    [plannerInputs],
  );

  // What-if draft: keyed by the active goal and baseline plan so any refresh, deposit, or goal
  // change resets cleanly to the fresh baseline without a state-syncing effect.
  const baselineKey = `${goal?.id ?? 'none'}:${baselineState.savingsCents}:${baselineState.vaultCents}:${baselineState.vaultTermDays}:${baselineState.extraChoresPerWeek}:${baselineState.spendingCents}`;
  const [whatIfDraft, setWhatIfDraft] = useState<{ baseKey: string; state: WhatIfState } | null>(
    null,
  );
  const whatIf =
    whatIfDraft && whatIfDraft.baseKey === baselineKey ? whatIfDraft.state : baselineState;

  const dispatchWhatIf = useCallback(
    (action: WhatIfAction) => {
      setWhatIfDraft((prev) => {
        const current = prev && prev.baseKey === baselineKey ? prev.state : baselineState;
        return { baseKey: baselineKey, state: whatIfReducer(current, action) };
      });
    },
    [baselineKey, baselineState],
  );

  // Rerun the single expected projection in the browser for every what-if change.
  const whatIfResult = useMemo(() => {
    if (!plannerInputs) return null;
    const input = inputFromApi(plannerInputs);
    const plan = planFromState(whatIf);
    return projectPlan(input, plan);
  }, [plannerInputs, whatIf]);

  // Days sooner (or later) relative to the baseline expected projection.
  const daysSoonerNum = useMemo(() => {
    if (!forecast || !whatIfResult) return null;
    const baselineProjection: Projection = {
      reachedDay: forecast.expected.reachedDay,
      projectedDate: forecast.expected.projectedDate,
      series: forecast.expected.series,
      maturities: forecast.expected.maturities,
      countedAtTargetCents: forecast.expected.countedAtTargetCents,
      overBudgetCents: forecast.expected.overBudgetCents,
    };
    return daysSooner(baselineProjection, whatIfResult);
  }, [forecast, whatIfResult]);

  // Classify the what-if plan from its single projection (no redundant slow/noGrowth/pace search).
  const whatIfStatus = useMemo(() => {
    if (!plannerInputs || !whatIfResult) return null;
    const startCounted = whatIfResult.series[0]?.countedCents ?? countedCents;
    return classifyStatus(
      startCounted,
      plannerInputs.targetCents,
      whatIfResult.projectedDate,
      plannerInputs.targetDate,
    );
  }, [plannerInputs, whatIfResult, countedCents]);

  // Check whether the what-if differs from baseline (to decide whether to show the ghost line).
  const isWhatIfChanged = useMemo(() => {
    return (
      whatIf.savingsCents !== baselineState.savingsCents ||
      whatIf.vaultCents !== baselineState.vaultCents ||
      whatIf.vaultTermDays !== baselineState.vaultTermDays ||
      whatIf.extraChoresPerWeek !== baselineState.extraChoresPerWeek ||
      whatIf.spendingCents !== baselineState.spendingCents
    );
  }, [whatIf, baselineState]);

  const handleResetWhatIf = useCallback(() => {
    setWhatIfDraft(null);
  }, []);

  const chartOption = useMemo(() => {
    if (!goal || !forecast) return null;
    return buildChartOption(goal, forecast, isWhatIfChanged ? whatIfResult : null, theme);
  }, [goal, forecast, whatIfResult, isWhatIfChanged, theme]);

  const ariaLabel = useMemo(() => {
    if (!goal || !forecast) return 'Savings goal forecast chart';
    return `${goal.title}: ${STATUS_LABEL[forecast.status]}. ${headlineSentence(goal, forecast)}`;
  }, [goal, forecast]);

  if (!goal) {
    // Empty state: explainer and set-goal button.
    return (
      <div className="invest-section">
        <Tile className="invest-empty">
          <Target size={32} aria-hidden="true" />
          <h2>Set a savings goal</h2>
          <p>
            Pick a dollar amount or a reward from the shop, choose a date, and see exactly what you
            need to save each week to get there.
          </p>
          <Button kind="primary" size="md" onClick={onSetGoal}>
            Set a goal
          </Button>
        </Tile>
        <GoalHistory recent={data.recent} />
      </div>
    );
  }

  const targetCents = goal.targetCents;
  const pctNum =
    targetCents > 0 ? Math.min(100, Math.round((countedCents / targetCents) * 100)) : 0;
  const isReached = goal.reached;
  const isBought = goal.kind === 'reward' && goal.purchase === 'approved';
  const canComplete = isReached || isBought;
  // Amount goals edit name, target, and date; reward goals edit target date only (ADR 0041).
  const canEditGoal = true;

  // Slider scales. Extra chores move in steps of one average chore's pay.
  const moneyMaxDollars = plannerInputs ? sliderMaxDollars(plannerInputs, whatIf) : 20;
  const choreStepDollars = plannerInputs ? plannerInputs.choreValueCents / 100 : 0;

  // Income total including what-if extra chores.
  const totalIncomeCents = plannerInputs
    ? plannerInputs.incomeCents + whatIf.extraChoresPerWeek * plannerInputs.choreValueCents
    : 0;
  const overBudgetCents = Math.max(
    0,
    whatIf.savingsCents + whatIf.vaultCents - totalIncomeCents + whatIf.spendingCents,
  );
  // Off target when the what-if plan lands after the goal date.
  const offTarget = whatIfStatus === 'behind';
  const leftOverCents = Math.max(
    0,
    totalIncomeCents - whatIf.savingsCents - whatIf.vaultCents - whatIf.spendingCents,
  );

  return (
    <div className="invest-section">
      {/* Progress ring + amounts */}
      <Tile className="goal-progress-tile">
        <div className="goal-ring-row">
          <div className="goal-ring-wrap" aria-hidden="true">
            <ProgressRing countedCents={countedCents} targetCents={targetCents} />
            <span className="goal-ring-pct">{pctNum}%</span>
          </div>
          <div className="goal-ring-info">
            <div className="goal-ring-head">
              {goal.kind === 'reward' &&
                goal.reward &&
                hasRewardMedia(goal.reward.icon, goal.reward.imageVersion) && (
                  <RewardMedia
                    rewardId={goal.reward.id}
                    icon={goal.reward.icon}
                    imageVersion={goal.reward.imageVersion}
                    size="lg"
                  />
                )}
              <h2 className="goal-ring-title">{goal.title}</h2>
            </div>
            <div className="goal-ring-amounts">
              <span>
                {formatDollars(countedCents)}{' '}
                <span className="chore-meta">of {formatDollars(targetCents)}</span>
              </span>
            </div>
            <div className="goal-chip-row">
              {forecast && (
                <Tag
                  size="sm"
                  type={STATUS_TAG_TYPE[forecast.status]}
                  renderIcon={
                    forecast.status === 'reached' || isBought ? CheckmarkFilled : undefined
                  }
                >
                  {isBought ? 'Bought!' : STATUS_LABEL[forecast.status]}
                </Tag>
              )}
              {goal.reward?.oneTime && (
                <Tag size="sm" type="purple">
                  One-time
                </Tag>
              )}
              {goal.kind === 'reward' && goal.purchase === 'pending' && (
                <Tag size="sm" type="blue">
                  Awaiting approval
                </Tag>
              )}
              <span className="chore-meta">By {formatDate(goal.targetDate)}</span>
            </div>
          </div>
        </div>

        {/* Headline sentence */}
        {forecast && <p className="goal-headline">{headlineSentence(goal, forecast)}</p>}
        {forecast?.confidence === 'low' && (
          <p className="chore-meta">
            Early estimate — fewer than 4 weeks of activity. The forecast improves as you earn and
            save more.
          </p>
        )}
        {forecast?.vaultMaturesAfterTarget && (
          <p className="chore-meta">
            ⚠ One of your Time Vaults matures after your goal date. Its bonus lands later than your
            target.
          </p>
        )}
      </Tile>

      {/* What-if panel */}
      {plannerInputs && !goal.reached && (
        <Tile className="savings-interest-tile">
          <div className="savings-interest-head">
            <h3>Try a different plan</h3>
            {isWhatIfChanged && (
              <Button kind="ghost" size="sm" onClick={handleResetWhatIf}>
                Reset
              </Button>
            )}
          </div>
          <p className="chore-meta">Move the sliders to see what changes. Nothing is saved.</p>

          {/* Goal readout: says what the date is, so it never stands alone */}
          <div className="goal-whatif-result" aria-live="polite">
            {whatIfResult?.projectedDate && whatIfResult.reachedDay !== null ? (
              <>
                <span className="chore-meta">At this pace you&apos;ll reach your goal in</span>
                <span
                  className={`goal-whatif-days ${offTarget ? 'goal-whatif-days-off' : ''}`}
                  data-testid="goal-whatif-days"
                >
                  {whatIfResult.reachedDay} {whatIfResult.reachedDay === 1 ? 'day' : 'days'}
                </span>
                <span className="goal-whatif-date">({formatDate(whatIfResult.projectedDate)})</span>
                <div className="goal-whatif-result-row">
                  <Tag size="sm" type={offTarget ? 'red' : 'green'}>
                    {offTarget ? 'Off track' : 'On track'}
                  </Tag>
                  {daysSoonerNum !== null && daysSoonerNum !== 0 && (
                    <Tag
                      size="sm"
                      type={daysSoonerNum > 0 ? 'green' : 'red'}
                      className="goal-whatif-delta"
                    >
                      {daysSoonerNum > 0
                        ? `${daysSoonerNum} day${daysSoonerNum === 1 ? '' : 's'} sooner`
                        : `${Math.abs(daysSoonerNum)} day${Math.abs(daysSoonerNum) === 1 ? '' : 's'} later`}
                    </Tag>
                  )}
                  {daysSoonerNum === 0 && isWhatIfChanged && (
                    <Tag size="sm" type="gray" className="goal-whatif-delta">
                      Same date
                    </Tag>
                  )}
                </div>
              </>
            ) : (
              <span className="chore-meta">At this pace you won&apos;t reach your goal yet.</span>
            )}
          </div>

          {overBudgetCents > 0 && (
            <InlineNotification
              className="goal-whatif-over-budget"
              kind="warning"
              lowContrast
              hideCloseButton
              title="This plan costs more than you usually earn."
              subtitle={`You'd need to earn ${formatDollars(overBudgetCents)} more per week to cover it.`}
            />
          )}

          {/* Sliders. Every money control shares one scale so they are easy to compare. */}
          <div className="goal-whatif-fields">
            <Slider
              id="whatif-savings"
              labelText="Weekly savings"
              min={0}
              max={moneyMaxDollars}
              step={1}
              value={whatIf.savingsCents / 100}
              formatLabel={dollarLabel}
              onChange={({ value }) =>
                dispatchWhatIf({ type: 'savings', cents: Math.round(value * 100) })
              }
            />
            <div className="goal-whatif-field">
              <Slider
                id="whatif-vault"
                labelText="Lock away each week"
                min={0}
                max={moneyMaxDollars}
                step={5}
                value={whatIf.vaultCents / 100}
                formatLabel={dollarLabel}
                onChange={({ value }) =>
                  dispatchWhatIf({ type: 'vault', cents: Math.round(value * 100) })
                }
              />
              <span className="chore-meta">
                Goes into Time Vaults. You can&apos;t spend it until the vault ends, then it comes
                back with a bonus.
              </span>
            </div>
            <Select
              id="whatif-term"
              labelText="Lock it away for"
              // A term only matters when money goes into Time Vaults.
              disabled={whatIf.vaultCents === 0}
              value={String(whatIf.vaultTermDays)}
              onChange={(e) => {
                const days = asVaultTerm(Number(e.target.value));
                if (days) dispatchWhatIf({ type: 'term', days });
              }}
            >
              {INVESTMENT_TERM_PRESETS.map((preset) => (
                <SelectItem
                  key={preset.durationDays}
                  value={String(preset.durationDays)}
                  text={preset.label}
                />
              ))}
            </Select>
            {choreStepDollars > 0 && (
              <Slider
                id="whatif-chores"
                labelText="Extra earnings in chores per week"
                min={0}
                max={Number((MAX_EXTRA_CHORES * choreStepDollars).toFixed(2))}
                step={choreStepDollars}
                value={Number((whatIf.extraChoresPerWeek * choreStepDollars).toFixed(2))}
                formatLabel={(value) => `$${value.toFixed(2)}`}
                onChange={({ value }) =>
                  dispatchWhatIf({ type: 'chores', count: Math.round(value / choreStepDollars) })
                }
              />
            )}
            <div className="goal-whatif-field">
              <Slider
                id="whatif-spending"
                labelText="Weekly rewards spending"
                min={0}
                max={moneyMaxDollars}
                step={1}
                value={whatIf.spendingCents / 100}
                formatLabel={dollarLabel}
                onChange={({ value }) =>
                  dispatchWhatIf({ type: 'spending', cents: Math.round(value * 100) })
                }
              />
              <div className="goal-whatif-hint">
                <span className="chore-meta">
                  {baselineState.spendingCents > 0
                    ? `You are currently spending on average ${formatDollars(baselineState.spendingCents)} per week.`
                    : "You haven't spent any rewards money lately."}
                </span>
                {whatIf.spendingCents !== baselineState.spendingCents && (
                  <Button
                    kind="ghost"
                    size="sm"
                    onClick={() =>
                      dispatchWhatIf({ type: 'spending', cents: baselineState.spendingCents })
                    }
                  >
                    Reset to {formatDollars(baselineState.spendingCents)}
                  </Button>
                )}
              </div>
            </div>
          </div>

          {/* The week in words, so it is clear what the sliders add up to. */}
          <InlineNotification
            className="goal-whatif-summary"
            kind="info"
            lowContrast
            hideCloseButton
            title="Your typical week"
            subtitle={`In a typical week you'd earn about ${formatDollars(totalIncomeCents)}, save ${formatDollars(whatIf.savingsCents)}, lock away ${formatDollars(whatIf.vaultCents)} in Time Vaults and spend ${formatDollars(whatIf.spendingCents)} on rewards. That leaves ${formatDollars(leftOverCents)}.`}
          />
        </Tile>
      )}

      {/* Forecast chart */}
      {chartOption && (
        <Tile className="savings-interest-tile">
          <div className="savings-interest-head">
            <h3>Forecast</h3>
            <span className="chore-meta">Based on your last 8 weeks</span>
          </div>
          {/* The wrapper clips the SVG so it can never spill past the tile on a narrow screen. */}
          <div className="goal-chart-wrap">
            <LazyViewErrorBoundary
              key={chartRetry}
              title="Could not load forecast chart."
              offlineTitle="Forecast chart needs a connection."
              backLabel="Try again"
              onBack={() => setChartRetry((n) => n + 1)}
            >
              <Suspense fallback={<InlineLoading description="Loading chart" />}>
                <EChart option={chartOption} theme={theme} height={280} ariaLabel={ariaLabel} />
              </Suspense>
            </LazyViewErrorBoundary>
          </div>
          <ChartKey
            theme={theme}
            hasWhatIf={isWhatIfChanged}
            showBand={forecast?.confidence !== 'low'}
          />
        </Tile>
      )}

      {/* Behind: gap + weekly pace */}
      {forecast?.status === 'behind' && forecast.gapCents > 0 && (
        <Tile className="savings-interest-tile">
          <div className="savings-interest-grid">
            <div>
              <span className="invest-amount-label">Gap by goal date</span>
              <strong>{formatDollars(forecast.gapCents)}</strong>
            </div>
            {forecast.weeklyNeededCents !== null && (
              <div>
                <span className="invest-amount-label">Weekly pace needed</span>
                <strong>{formatDollars(forecast.weeklyNeededCents)}</strong>
              </div>
            )}
          </div>
        </Tile>
      )}

      {/* Ideas: a plain list to read, measured against the plan the kid has now */}
      {plannerInputs && !goal.reached && (
        <IdeaList
          plannerInputs={plannerInputs}
          baseline={baselineState}
          goalTitle={goal.title}
          canEditGoal={canEditGoal}
        />
      )}

      {/*
        Actions, following the Carbon button-group rules: one primary per screen, and Cancel goal
        is destructive so it is a danger button. Carbon pairs a danger tertiary with a primary
        (or primary + tertiary), never with a tertiary or ghost on its own. Edit goal is therefore
        the primary, and steps down to tertiary when Celebrate takes the primary spot. No button
        has an icon, so the group stays consistent.
      */}
      <div className="savings-actions-row">
        {canComplete && (
          <Button kind="primary" size="md" onClick={onCompleteGoal}>
            {isBought ? 'Done — mark complete' : 'Celebrate!'}
          </Button>
        )}
        {canEditGoal && (
          <Button kind={canComplete ? 'tertiary' : 'primary'} size="md" onClick={onSetGoal}>
            Edit goal
          </Button>
        )}
        <Button kind="danger--tertiary" size="md" onClick={onCancelGoal}>
          Cancel goal
        </Button>
      </div>

      {/* Past goals */}
      <GoalHistory recent={data.recent} />
    </div>
  );
}
