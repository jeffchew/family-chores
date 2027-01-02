// Parent-only Chat insights page (ADR 0030). Permanent.
//
// Why this exists: gives parents visibility into how often kids use the read-only assistant,
// when they ask, what topics they explore, and what the assistant replies—without changing
// kid data isolation (ADR 0003) or blowing the $0 free-tier budget (ADR 0002).
// Why lazy-loaded: imports `echarts` and `@carbon/echarts-theme` via `EChart.tsx`, so kids and
// normal page loads never download charting code.
import { useCallback, useEffect, useMemo, useState } from 'react';
import type { ECElementEvent } from 'echarts/core';
import {
  Button,
  ContentSwitcher,
  InlineLoading,
  InlineNotification,
  Modal,
  Select,
  SelectItem,
  Switch,
  Tag,
  Tile,
} from '@carbon/react';
import {
  getChatInsightsLogs,
  getChatInsightsSummary,
  pruneChatLogs,
  type ChatInsightsRange,
  type ChatInsightsSummary,
  type ChatLogsResponse,
  type ChatTopic,
} from '../../api';
import { Avatar } from '../../components/Avatar';
import { EChart, type AppCarbonTheme } from '../../components/EChart';
import { formatDateTime } from '../../lib/format';
import {
  buildActivityOption,
  buildDepthOption,
  buildHeatmapOption,
  buildStyleSplitOption,
  buildTopicOption,
} from './chatInsightsCharts';
import { ChatInsightsDigestCard } from './ChatInsightsDigest';
import { ChatInsightsLogSection } from './ChatInsightsLog';

const RANGE_OPTIONS: { value: ChatInsightsRange; label: string }[] = [
  { value: '7', label: '7 days' },
  { value: '30', label: '30 days' },
  { value: '90', label: '90 days' },
  { value: 'all', label: 'All time' },
];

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
  const [reloadTick, setReloadTick] = useState(0);

  const summaryKey = `${range}:${selectedKidId ?? 'all'}:${reloadTick}`;
  const logsKey = `${range}:${selectedKidId ?? 'all'}:${selectedTopic ?? 'all'}:${page}:${pageSize}:${reloadTick}`;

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

  const orderedTopics = useMemo(() => (summary ? [...summary.byTopic].reverse() : []), [summary]);

  const activityOption = useMemo(
    () => (summary ? buildActivityOption(summary, selectedKidId, theme) : {}),
    [summary, selectedKidId, theme],
  );
  const topicOption = useMemo(
    () => (summary ? buildTopicOption(orderedTopics, selectedTopic, theme) : {}),
    [summary, orderedTopics, selectedTopic, theme],
  );
  const heatmapOption = useMemo(
    () => (summary ? buildHeatmapOption(summary, theme) : {}),
    [summary, theme],
  );
  const styleSplitOption = useMemo(
    () => (summary ? buildStyleSplitOption(summary, theme) : {}),
    [summary, theme],
  );
  const depthOption = useMemo(
    () => (summary ? buildDepthOption(summary, theme) : {}),
    [summary, theme],
  );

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

          <ChatInsightsDigestCard
            range={range}
            selectedKidId={selectedKidId}
            offline={offline}
            hasMessages={summary.totals.messages > 0}
          />
        </>
      )}

      <ChatInsightsLogSection
        selectedTopic={selectedTopic}
        onSelectTopic={(next) => {
          setSelectedTopic(next);
          setPage(1);
        }}
        logs={logs}
        logsLoading={logsLoading}
        logsError={logsError}
        offline={offline}
        page={page}
        pageSize={pageSize}
        onPageChange={(nextPage, nextSize) => {
          setPage(nextPage);
          setPageSize(nextSize);
        }}
      />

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
