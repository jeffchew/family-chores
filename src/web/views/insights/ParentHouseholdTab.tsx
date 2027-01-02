// Chores & money tab inside Parent Insights (ADR 0031). Permanent.
// Why it exists: keeps the household cash-flow, balance, category, top-chore, and spending
// analytics tab separate from the ParentInsights.tsx tab shell (mirroring KidOverviewTab.tsx).
// Run by: ParentInsights.tsx.

import { useEffect, useMemo, useState } from 'react';
import {
  ContentSwitcher,
  InlineLoading,
  InlineNotification,
  Select,
  SelectItem,
  Switch,
  Tile,
} from '@carbon/react';
import {
  getParentInsightsOverview,
  type ParentInsightsOverview,
  type ParentInsightsRange,
} from '../../api';
import { Avatar } from '../../components/Avatar';
import { EChart, type AppCarbonTheme } from '../../components/EChart';
import { formatDollars } from '../../lib/format';
import {
  buildBalanceOption,
  buildCashFlowOption,
  buildCategoryOption,
  buildSpendingOption,
  buildTopChoresOption,
  formatSignedDollars,
  orderCategories,
  orderSpending,
  orderTopChores,
} from './parentInsightsCharts';

const RANGE_OPTIONS: { value: ParentInsightsRange; label: string }[] = [
  { value: '1', label: 'Today' },
  { value: 'yesterday', label: 'Yesterday' },
  { value: '7', label: 'Last 7 days' },
  { value: '30', label: 'Last 30 days' },
  { value: '90', label: 'Last 90 days' },
  { value: 'all', label: 'All time' },
];

/** Chores & money tab inside Parent Insights. */
export function ParentHouseholdTab({
  theme,
  offline,
}: {
  theme: AppCarbonTheme;
  offline: boolean;
}) {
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

  const cashFlowOption = useMemo(
    () => (data ? buildCashFlowOption(data, theme) : {}),
    [data, theme],
  );
  const balanceOption = useMemo(() => (data ? buildBalanceOption(data, theme) : {}), [data, theme]);

  const orderedCategories = useMemo(
    () => (data ? orderCategories(data.choresByCategory, categoryMetric) : []),
    [data, categoryMetric],
  );
  const categoryOption = useMemo(
    () => buildCategoryOption(orderedCategories, categoryMetric, theme),
    [orderedCategories, categoryMetric, theme],
  );

  const orderedTopChores = useMemo(
    () => (data ? orderTopChores(data, topChoresMetric) : []),
    [data, topChoresMetric],
  );
  const topChoresOption = useMemo(
    () => buildTopChoresOption(orderedTopChores, topChoresMetric, theme),
    [orderedTopChores, topChoresMetric, theme],
  );

  const orderedSpending = useMemo(
    () => (data ? orderSpending(data.spendingBreakdown, spendingMetric) : []),
    [data, spendingMetric],
  );
  const spendingOption = useMemo(
    () => buildSpendingOption(orderedSpending, spendingMetric, theme),
    [orderedSpending, spendingMetric, theme],
  );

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
