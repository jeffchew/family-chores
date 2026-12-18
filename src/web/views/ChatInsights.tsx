// Parent-only Chat insights page (ADR 0030). Permanent.
//
// Why this exists: gives parents visibility into how often kids use the read-only assistant,
// when they ask, what topics they explore, and what the assistant replies—without changing
// kid data isolation (ADR 0003) or blowing the $0 free-tier budget (ADR 0002).
// Why lazy-loaded: imports `echarts` and `@carbon/echarts-theme` via `EChart.tsx`, so kids and
// normal page loads never download charting code.
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import type { ECElementEvent, EChartsCoreOption } from 'echarts/core';
import { palettesDark, palettesLight, sequentialBlue } from '@carbon/echarts-theme';
import {
  Button,
  ContentSwitcher,
  InlineLoading,
  InlineNotification,
  Modal,
  Pagination,
  Select,
  SelectItem,
  Switch,
  Tag,
  Tile,
} from '@carbon/react';
import {
  ApiError,
  generateChatDigest,
  getChatInsightsLogs,
  getChatInsightsSummary,
  pruneChatLogs,
  type ChatDigestResponse,
  type ChatInsightsRange,
  type ChatInsightsSummary,
  type ChatLogItem,
  type ChatLogsResponse,
  type ChatTopic,
} from '../api';
import { Avatar } from '../Avatar';
import { EChart, type AppCarbonTheme } from '../components/EChart';
import { formatDate, formatDateTime } from '../format';

const RANGE_OPTIONS: { value: ChatInsightsRange; label: string }[] = [
  { value: '7', label: '7 days' },
  { value: '30', label: '30 days' },
  { value: '90', label: '90 days' },
  { value: 'all', label: 'All time' },
];

const TOPIC_META: Record<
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
const PAGE_SIZES = [10, 25, 50];

/** Renders inline `**bold**` segments safely without HTML injection. */
function renderInlineBold(text: string): ReactNode[] {
  const parts = text.split(/(\*\*[^*]+\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
      return <strong key={idx}>{part.slice(2, -2)}</strong>;
    }
    return <span key={idx}>{part}</span>;
  });
}

/** Renders the short Markdown bullet summary returned by Gemini safely as React elements. */
function DigestMarkdown({ text }: { text: string }) {
  const lines = text
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.length > 0);

  const blocks: ReactNode[] = [];
  let bullets: string[] = [];

  const flushBullets = (keyPrefix: string) => {
    if (bullets.length === 0) return;
    blocks.push(
      <ul className="insights-digest-list" key={`${keyPrefix}-ul`}>
        {bullets.map((item, idx) => (
          <li key={idx}>{renderInlineBold(item)}</li>
        ))}
      </ul>,
    );
    bullets = [];
  };

  lines.forEach((line, idx) => {
    if (/^[-*•]\s+/.test(line)) {
      bullets.push(line.replace(/^[-*•]\s+/, ''));
      return;
    }
    flushBullets(`b-${idx}`);
    if (/^#{1,3}\s+/.test(line)) {
      blocks.push(
        <h3 className="insights-digest-heading" key={`h-${idx}`}>
          {renderInlineBold(line.replace(/^#{1,3}\s+/, ''))}
        </h3>,
      );
      return;
    }
    blocks.push(
      <p className="insights-digest-paragraph" key={`p-${idx}`}>
        {renderInlineBold(line)}
      </p>,
    );
  });
  flushBullets('end');

  return <div className="insights-digest-body">{blocks}</div>;
}

/** Turns a Worker error on the AI digest route into clear parent-facing guidance. */
function describeDigestError(err: unknown): string {
  if (err instanceof ApiError) {
    if (err.code === 'chat_unavailable') {
      return 'Gemini is not set up yet. Add GEMINI_API_KEY to the Worker to generate summaries.';
    }
    if (err.code === 'chat_rate_limited') {
      return 'Gemini hit its free-tier rate limit for now. Please try again in a minute.';
    }
  }
  return 'Could not generate a summary right now. Try again in a moment.';
}

/** Formats a period key (`YYYY-MM-DD`) cleanly for the activity X-axis. */
function formatPeriodLabel(period: string, granularity: 'day' | 'week'): string {
  const short = formatDate(period);
  return granularity === 'week' ? `Wk ${short}` : short;
}

/** Formats a tool name like `query_chore_completions` as `Chore completions`. */
function formatToolName(tool: string): string {
  if (tool === 'reject_off_topic') return 'Off-topic blocked';
  return tool
    .replace(/^(query_|list_)/, '')
    .replace(/_/g, ' ')
    .replace(/^\w/, (c) => c.toUpperCase());
}

/**
 * Parent-only Chat insights dashboard. Shows usage trends, topic mix, day/time heatmap,
 * starter-vs-custom balance, an on-demand Gemini theme summary, and a paginated Q&A log.
 */
export function ChatInsights({
  theme,
  offline,
  embedded = false,
}: {
  theme: AppCarbonTheme;
  offline: boolean;
  /** When rendered inside ParentInsights' Chat tab, omit the top-level <h1>. */
  embedded?: boolean;
}) {
  const [range, setRange] = useState<ChatInsightsRange>('30');
  const [selectedKidId, setSelectedKidId] = useState<number | undefined>(undefined);
  const [selectedTopic, setSelectedTopic] = useState<ChatTopic | undefined>(undefined);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [reloadTick, setReloadTick] = useState(0);

  const summaryKey = `${range}:${selectedKidId ?? 'all'}:${reloadTick}`;
  const logsKey = `${range}:${selectedKidId ?? 'all'}:${selectedTopic ?? 'all'}:${page}:${pageSize}:${reloadTick}`;
  const digestKey = `${range}:${selectedKidId ?? 'all'}`;

  const [summaryState, setSummaryState] = useState<{
    key: string;
    data: ChatInsightsSummary | null;
    error: string | null;
  }>({ key: '', data: null, error: null });

  const [logsState, setLogsState] = useState<{
    key: string;
    data: ChatLogsResponse | null;
    error: string | null;
  }>({ key: '', data: null, error: null });

  const [digestState, setDigestState] = useState<{
    key: string;
    loading: boolean;
    data: ChatDigestResponse | null;
    error: string | null;
  }>({ key: '', loading: false, data: null, error: null });

  const [dismissedSummaryError, setDismissedSummaryError] = useState(false);
  const [pruneOpen, setPruneOpen] = useState(false);
  const [pruning, setPruning] = useState(false);
  const [pruneResult, setPruneResult] = useState<string | null>(null);
  const [pruneError, setPruneError] = useState<string | null>(null);

  const summary = summaryState.data;
  const summaryLoading = !offline && summaryState.key !== summaryKey;
  const summaryError =
    pruneError ??
    (!dismissedSummaryError && summaryState.key === summaryKey ? summaryState.error : null);

  const logs = logsState.data;
  const logsLoading = !offline && logsState.key !== logsKey;
  const logsError = logsState.key === logsKey ? logsState.error : null;

  const digest = digestState.key === digestKey ? digestState.data : null;
  const digestLoading = digestState.key === digestKey && digestState.loading;
  const digestError = digestState.key === digestKey ? digestState.error : null;

  // Load summary metrics and chart datasets whenever timeframe or kid filter changes.
  useEffect(() => {
    if (offline) return;
    let cancelled = false;
    getChatInsightsSummary({ days: range, kidId: selectedKidId })
      .then((data) => {
        if (!cancelled) {
          setDismissedSummaryError(false);
          setSummaryState({ key: summaryKey, data, error: null });
        }
      })
      .catch(() => {
        if (!cancelled) {
          setDismissedSummaryError(false);
          setSummaryState((prev) => ({
            key: summaryKey,
            data: prev.data,
            error: 'Could not load chat insights. Try again.',
          }));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [range, selectedKidId, offline, summaryKey]);

  // Load paginated question & reply rows whenever filters or page change.
  useEffect(() => {
    if (offline) return;
    let cancelled = false;
    getChatInsightsLogs({
      days: range,
      kidId: selectedKidId,
      topic: selectedTopic,
      limit: pageSize,
      offset: (page - 1) * pageSize,
    })
      .then((data) => {
        if (!cancelled) setLogsState({ key: logsKey, data, error: null });
      })
      .catch(() => {
        if (!cancelled) {
          setLogsState((prev) => ({
            key: logsKey,
            data: prev.data,
            error: 'Could not load chat history. Try again.',
          }));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [range, selectedKidId, selectedTopic, page, pageSize, offline, logsKey]);

  const handleGenerateDigest = useCallback(async () => {
    setDigestState({ key: digestKey, loading: true, data: null, error: null });
    try {
      const data = await generateChatDigest({ days: range, kidId: selectedKidId });
      setDigestState({ key: digestKey, loading: false, data, error: null });
    } catch (err) {
      setDigestState({
        key: digestKey,
        loading: false,
        data: null,
        error: describeDigestError(err),
      });
    }
  }, [range, selectedKidId, digestKey]);

  const handlePrune = useCallback(async () => {
    setPruning(true);
    setPruneResult(null);
    setPruneError(null);
    try {
      const { deleted } = await pruneChatLogs(90);
      setPruneOpen(false);
      setPruneResult(
        deleted === 0
          ? 'No chat logs were older than 90 days.'
          : `Cleared ${deleted} chat ${deleted === 1 ? 'entry' : 'entries'} older than 90 days.`,
      );
      setPage(1);
      setReloadTick((n) => n + 1);
    } catch {
      setPruneOpen(false);
      setPruneError('Could not clear older logs. Try again.');
    } finally {
      setPruning(false);
    }
  }, []);

  const palette = theme === 'g10' ? palettesLight.categorical : palettesDark.categorical;
  const mutedColor = theme === 'g10' ? '#525252' : '#c6c6c6';

  // 1. Stacked daily/weekly bar chart colored per kid.
  const activityOption = useMemo<EChartsCoreOption>(() => {
    if (!summary) return {};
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
  }, [summary, selectedKidId, palette]);

  // 2. Interactive horizontal Topic Mix bar chart.
  const orderedTopics = useMemo(() => (summary ? [...summary.byTopic].reverse() : []), [summary]);

  const topicOption = useMemo<EChartsCoreOption>(() => {
    if (!summary) return {};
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
  }, [summary, orderedTopics, palette, selectedTopic, mutedColor]);

  const handleTopicChartClick = useCallback(
    (params: ECElementEvent) => {
      const idx = params.dataIndex;
      const clicked = orderedTopics[idx]?.topic;
      if (!clicked) return;
      setSelectedTopic((prev) => (prev === clicked ? undefined : clicked));
      setPage(1);
    },
    [orderedTopics],
  );

  // 3. 7x4 Day-of-week x Time-of-day heatmap.
  const heatmapOption = useMemo<EChartsCoreOption>(() => {
    if (!summary) return {};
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
  }, [summary, theme]);

  // 4. How kids chat: Custom vs. Starter split + Conversation depth horizontal stacked bars.
  const styleSplitOption = useMemo<EChartsCoreOption>(() => {
    if (!summary) return {};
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
  }, [summary, palette]);

  const depthOption = useMemo<EChartsCoreOption>(() => {
    if (!summary) return {};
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
  }, [summary, palette, mutedColor]);

  const totalMessages = summary?.totals.messages ?? 0;
  const customPct =
    totalMessages === 0
      ? 0
      : Math.round(((summary?.totals.customCount ?? 0) / totalMessages) * 100);
  const issuesCount = (summary?.totals.errorCount ?? 0) + (summary?.totals.rateLimitedCount ?? 0);

  return (
    <div className="insights-page">
      {!embedded && (
        <div className="page-head">
          <h1>Chat insights</h1>
        </div>
      )}
      <p className="chore-meta insights-subtitle">
        Tracks how kids use the read-only assistant. Parent chats are never logged.
      </p>

      {offline && (
        <InlineNotification
          className="insights-notice"
          kind="warning"
          lowContrast
          hideCloseButton
          title="Chat insights need a connection."
          subtitle="Reconnect to load kid chat activity and generate theme summaries."
        />
      )}

      {summaryError && (
        <InlineNotification
          className="insights-notice"
          kind="error"
          lowContrast
          title={summaryError}
          onClose={() => {
            setPruneError(null);
            setDismissedSummaryError(true);
            return false;
          }}
        />
      )}

      {pruneResult && (
        <InlineNotification
          className="insights-notice"
          kind="info"
          lowContrast
          title={pruneResult}
          onClose={() => {
            setPruneResult(null);
            return false;
          }}
        />
      )}

      <div className="insights-controls">
        <ContentSwitcher
          className="insights-range-switcher"
          size="sm"
          selectedIndex={RANGE_OPTIONS.findIndex((o) => o.value === range)}
          onChange={({ index }) => {
            const next = RANGE_OPTIONS[index ?? 1]?.value ?? '30';
            setRange(next);
            setPage(1);
          }}
        >
          {RANGE_OPTIONS.map((opt) => (
            <Switch key={opt.value} name={opt.value} text={opt.label} />
          ))}
        </ContentSwitcher>

        <Select
          id="insights-kid-filter"
          className="insights-kid-select"
          labelText="Filter by kid"
          hideLabel
          size="sm"
          value={selectedKidId === undefined ? '' : String(selectedKidId)}
          onChange={(e) => {
            const val = e.target.value;
            setSelectedKidId(val === '' ? undefined : Number(val));
            setPage(1);
          }}
        >
          <SelectItem value="" text="All kids" />
          {(summary?.byKid ?? []).map((kid) => (
            <SelectItem key={kid.kidId} value={String(kid.kidId)} text={kid.displayName} />
          ))}
        </Select>
      </div>

      {summaryLoading && !summary && !offline && <InlineLoading description="Loading insights" />}

      {summary && (
        <>
          <div className="insights-kpi-grid">
            <Tile className="insights-kpi-tile">
              <span className="insights-kpi-label">Questions</span>
              <span className="insights-kpi-value">{summary.totals.messages}</span>
              <span className="insights-kpi-sub">
                {issuesCount > 0 ? (
                  <Tag type="red" size="sm">
                    {issuesCount} {issuesCount === 1 ? 'error / limit' : 'errors / limits'}
                  </Tag>
                ) : (
                  `${summary.totals.customCount} custom · ${summary.totals.starterCount} starter`
                )}
              </span>
            </Tile>

            <Tile className="insights-kpi-tile">
              <span className="insights-kpi-label">Conversations</span>
              <span className="insights-kpi-value">{summary.totals.conversations}</span>
              <span className="insights-kpi-sub">
                {summary.totals.avgTurnsPerConversation} avg turns per chat
              </span>
            </Tile>

            <Tile className="insights-kpi-tile">
              <span className="insights-kpi-label">Active days</span>
              <span className="insights-kpi-value">{summary.totals.activeDays}</span>
              <span className="insights-kpi-sub">
                {range === 'all' ? 'All time' : `Out of last ${range} days`}
              </span>
            </Tile>

            <Tile className="insights-kpi-tile">
              <span className="insights-kpi-label">Custom questions</span>
              <span className="insights-kpi-value">{customPct}%</span>
              <span className="insights-kpi-sub">Typed by kids vs. starter chips</span>
            </Tile>
          </div>

          {summary.byKid.length > 0 && (
            <div className="insights-kid-cards" aria-label="Activity by kid">
              {summary.byKid.map((kid) => {
                const isSelected = selectedKidId === kid.kidId;
                return (
                  <button
                    key={kid.kidId}
                    type="button"
                    className={`insights-kid-card${isSelected ? ' insights-kid-card-selected' : ''}`}
                    aria-pressed={isSelected}
                    onClick={() => {
                      setSelectedKidId((prev) => (prev === kid.kidId ? undefined : kid.kidId));
                      setPage(1);
                    }}
                  >
                    <Avatar
                      person={{
                        id: kid.kidId,
                        displayName: kid.displayName,
                        avatarVersion: kid.avatarVersion,
                      }}
                      size="md"
                    />
                    <div className="insights-kid-card-body">
                      <span className="insights-kid-card-name">{kid.displayName}</span>
                      <span className="chore-meta">
                        {kid.messages} {kid.messages === 1 ? 'question' : 'questions'} ·{' '}
                        {kid.conversations}{' '}
                        {kid.conversations === 1 ? 'conversation' : 'conversations'}
                      </span>
                      <span className="chore-meta">
                        {kid.lastActiveAt
                          ? `Last asked ${formatDateTime(kid.lastActiveAt)}`
                          : 'No questions in this window'}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          {summary.totals.messages === 0 ? (
            <Tile className="insights-empty-tile">
              <h2>No kid chat activity yet</h2>
              <p className="chore-meta">
                When kids ask the assistant questions, their activity charts, topics, and full
                questions &amp; replies will appear here.
              </p>
            </Tile>
          ) : (
            <div className="insights-charts-grid">
              <Tile className="insights-chart-tile insights-chart-wide">
                <div className="insights-tile-head">
                  <h2>Activity over time</h2>
                  <span className="chore-meta">
                    {summary.granularity === 'day' ? 'Questions per day' : 'Questions per week'}
                  </span>
                </div>
                <EChart
                  option={activityOption}
                  theme={theme}
                  height={240}
                  ariaLabel="Stacked bar chart of kid chat questions over time"
                />
              </Tile>

              <Tile className="insights-chart-tile">
                <div className="insights-tile-head">
                  <h2>Topics asked</h2>
                  <span className="chore-meta">Click a topic to filter the log below</span>
                </div>
                <EChart
                  option={topicOption}
                  theme={theme}
                  height={230}
                  ariaLabel="Horizontal bar chart of kid chat question topics"
                  onItemClick={handleTopicChartClick}
                />
              </Tile>

              <Tile className="insights-chart-tile">
                <div className="insights-tile-head">
                  <h2>When kids ask</h2>
                  <span className="chore-meta">Day of week × time of day (New York time)</span>
                </div>
                <EChart
                  option={heatmapOption}
                  theme={theme}
                  height={230}
                  ariaLabel="Heatmap of kid chat questions by day of week and time of day"
                />
              </Tile>

              <Tile className="insights-chart-tile insights-chart-wide">
                <div className="insights-tile-head">
                  <h2>How kids chat</h2>
                  <span className="chore-meta">
                    Typed vs. starter chips and conversation length
                  </span>
                </div>
                <div className="insights-split-charts">
                  <div>
                    <h3 className="insights-subhead">Question style</h3>
                    <EChart
                      option={styleSplitOption}
                      theme={theme}
                      height={92}
                      ariaLabel="Stacked bar comparing custom typed questions against starter chips"
                    />
                  </div>
                  <div>
                    <h3 className="insights-subhead">Conversation depth</h3>
                    <EChart
                      option={depthOption}
                      theme={theme}
                      height={140}
                      ariaLabel="Bar chart of conversation lengths in turns"
                    />
                  </div>
                </div>
              </Tile>
            </div>
          )}

          <Tile className="insights-digest-tile">
            <div className="insights-digest-head">
              <div>
                <h2>AI theme summary</h2>
                <p className="chore-meta">
                  Runs on demand with Gemini to highlight themes, confusion, or off-topic questions.
                </p>
              </div>
              <Button
                kind="tertiary"
                size="sm"
                disabled={offline || digestLoading || summary.totals.messages === 0}
                onClick={() => void handleGenerateDigest()}
              >
                {digest ? 'Refresh summary' : 'Summarize themes'}
              </Button>
            </div>
            {digestLoading && <InlineLoading description="Summarizing kid questions" />}
            {digestError && (
              <InlineNotification
                className="insights-notice"
                kind="error"
                lowContrast
                hideCloseButton
                title={digestError}
              />
            )}
            {digest && !digestLoading && (
              <>
                <DigestMarkdown text={digest.summary} />
                <p className="chore-meta">
                  Analyzed {digest.promptCount}{' '}
                  {digest.promptCount === 1 ? 'question' : 'questions'}
                  {digest.truncated ? ' (most recent 100)' : ''}.
                </p>
              </>
            )}
          </Tile>
        </>
      )}

      <section className="insights-log-section" aria-label="Question and reply log">
        <div className="insights-log-head">
          <h2>Questions &amp; replies</h2>
          <div className="insights-topic-filters" role="group" aria-label="Filter by topic">
            <button
              type="button"
              className={`insights-topic-chip${selectedTopic === undefined ? ' insights-topic-chip-active' : ''}`}
              aria-pressed={selectedTopic === undefined}
              onClick={() => {
                setSelectedTopic(undefined);
                setPage(1);
              }}
            >
              All topics
            </button>
            {(Object.keys(TOPIC_META) as ChatTopic[]).map((topic) => {
              const active = selectedTopic === topic;
              return (
                <button
                  key={topic}
                  type="button"
                  className={`insights-topic-chip${active ? ' insights-topic-chip-active' : ''}`}
                  aria-pressed={active}
                  onClick={() => {
                    setSelectedTopic((prev) => (prev === topic ? undefined : topic));
                    setPage(1);
                  }}
                >
                  {TOPIC_META[topic].label}
                </button>
              );
            })}
          </div>
        </div>

        {logsError && (
          <InlineNotification
            className="insights-notice"
            kind="error"
            lowContrast
            hideCloseButton
            title={logsError}
          />
        )}

        {logsLoading && !logs && !offline && <InlineLoading description="Loading questions" />}

        {logs && logs.items.length === 0 && (
          <p className="chore-meta">No questions match these filters.</p>
        )}

        {logs && logs.items.length > 0 && (
          <>
            <div className="insights-log-list">
              {logs.items.map((item: ChatLogItem) => {
                const isExpanded = expandedId === item.id;
                const topicInfo = TOPIC_META[item.topic];
                return (
                  <Tile key={item.id} className="insights-log-card">
                    <div className="insights-log-meta">
                      <span className="insights-log-kid">{item.kidName}</span>
                      <span className="chore-meta">{formatDateTime(item.createdAt)}</span>
                      <Tag type={topicInfo.tagType} size="sm">
                        {topicInfo.label}
                      </Tag>
                      <Tag type={item.usedStarter ? 'gray' : 'high-contrast'} size="sm">
                        {item.usedStarter ? 'Starter' : 'Custom'}
                      </Tag>
                      {item.turnIndex > 1 && (
                        <Tag type="outline" size="sm">
                          Turn {item.turnIndex}
                        </Tag>
                      )}
                      {item.status === 'rate_limited' && (
                        <Tag type="warm-gray" size="sm">
                          Rate limited
                        </Tag>
                      )}
                      {item.status === 'error' && (
                        <Tag type="red" size="sm">
                          Error
                        </Tag>
                      )}
                    </div>

                    <p className="insights-log-prompt">{item.promptText}</p>

                    <div className="insights-log-actions">
                      <Button
                        kind="ghost"
                        size="sm"
                        aria-expanded={isExpanded}
                        onClick={() => setExpandedId(isExpanded ? null : item.id)}
                      >
                        {isExpanded ? 'Hide reply' : 'Show reply & details'}
                      </Button>
                    </div>

                    {isExpanded && (
                      <div className="insights-log-reply">
                        <p className="insights-log-reply-label">Assistant reply</p>
                        <p className="insights-log-reply-text">
                          {item.replyText ?? 'No reply was generated for this turn.'}
                        </p>
                        <p className="chore-meta">
                          {item.toolsUsed.length > 0
                            ? `Tools used: ${item.toolsUsed.map(formatToolName).join(', ')}`
                            : 'Answered from live account summary (no tool calls)'}
                          {item.latencyMs !== null
                            ? ` · ${(item.latencyMs / 1000).toFixed(1)}s`
                            : ''}
                        </p>
                      </div>
                    )}
                  </Tile>
                );
              })}
            </div>

            {logs.total > pageSize && (
              <Pagination
                className="home-pagination"
                page={page}
                pageSize={pageSize}
                pageSizes={PAGE_SIZES}
                totalItems={logs.total}
                onChange={({ page: nextPage, pageSize: nextSize }) => {
                  setPage(nextPage);
                  setPageSize(nextSize);
                }}
              />
            )}
          </>
        )}
      </section>

      <div className="insights-footer">
        <Button
          kind="ghost"
          size="sm"
          disabled={offline || pruning}
          onClick={() => setPruneOpen(true)}
        >
          Clear logs older than 90 days
        </Button>
      </div>

      <Modal
        open={pruneOpen}
        danger
        modalHeading="Clear older chat logs?"
        primaryButtonText={pruning ? 'Clearing…' : 'Clear older logs'}
        secondaryButtonText="Cancel"
        primaryButtonDisabled={pruning}
        onRequestClose={() => setPruneOpen(false)}
        onRequestSubmit={() => void handlePrune()}
      >
        <p>
          This permanently removes kid chat questions and replies older than 90 days. Recent
          activity from the last 90 days will stay.
        </p>
      </Modal>
    </div>
  );
}
