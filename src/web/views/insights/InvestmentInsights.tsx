// Investment Insights tabs for both Parent Insights and Kid "My progress" (ADR 0034). Permanent.
//
// Why a dedicated module: keeps ParentInsights.tsx and KidInsights.tsx concise while sharing the
// duration breakdown chart and Time Vault row rendering. Imported only by those two lazy-loaded
// views, so initial app load never downloads ECharts.

import { useEffect, useMemo, useState } from 'react';
import type { EChartsCoreOption } from 'echarts/core';
import {
  InlineLoading,
  InlineNotification,
  ProgressBar,
  Select,
  SelectItem,
  Tag,
  Tile,
} from '@carbon/react';
import {
  getKidInvestmentInsights,
  getParentInvestmentInsights,
  type InvestmentDurationBreakdown,
  type InvestmentInsightItem,
  type KidInvestmentInsights,
  type ParentGoalInsight,
  type ParentGoalSummary,
  type ParentInvestmentInsights,
} from '../../api';
import { Avatar } from '../../components/Avatar';
import { EChart, type AppCarbonTheme } from '../../components/EChart';
import { formatDate, formatDollars } from '../../lib/format';
import { formatMaturityDateTime, formatShortEpochDate } from '../../lib/investments';
import type { PreviewKid } from '../../hooks/useActiveKids';

function formatAxisDollars(val: number): string {
  const abs = Math.abs(val);
  const formatted = Number.isInteger(abs) ? `$${abs}` : `$${abs.toFixed(2)}`;
  return val < 0 ? `-${formatted}` : formatted;
}

function buildDurationOption(
  byDuration: InvestmentDurationBreakdown[],
  theme: AppCarbonTheme,
): EChartsCoreOption {
  const dark = theme === 'g100';
  const activeColor = dark ? '#33b1ff' : '#0f62fe';
  const redeemedColor = dark ? '#08bdba' : '#007d79';
  const cancelledColor = dark ? '#8d8d8d' : '#6f6f6f';

  return {
    tooltip: { trigger: 'axis', axisPointer: { type: 'shadow' } },
    legend: { bottom: 0, left: 0 },
    grid: { top: 16, right: 16, bottom: 44, left: 40 },
    xAxis: {
      type: 'category',
      data: byDuration.map((d) => d.label),
    },
    yAxis: {
      type: 'value',
      minInterval: 1,
    },
    series: [
      {
        name: 'Active',
        type: 'bar',
        barMaxWidth: 22,
        itemStyle: { color: activeColor },
        data: byDuration.map((d) => d.activeCount),
      },
      {
        name: 'Redeemed',
        type: 'bar',
        barMaxWidth: 22,
        itemStyle: { color: redeemedColor },
        data: byDuration.map((d) => d.redeemedCount),
      },
      {
        name: 'Cancelled',
        type: 'bar',
        barMaxWidth: 22,
        itemStyle: { color: cancelledColor },
        data: byDuration.map((d) => d.cancelledCount),
      },
    ],
  };
}

function InvestmentInsightRow({
  item,
  showKid,
}: {
  item: InvestmentInsightItem;
  showKid: boolean;
}) {
  return (
    <div className="invest-insight-row">
      <div className="invest-insight-main">
        {showKid && (
          <Avatar
            person={{
              id: item.kidId,
              displayName: item.kidName,
              avatarVersion: item.kidAvatarVersion,
            }}
            size="sm"
          />
        )}
        <div className="invest-insight-copy">
          <div className="invest-insight-title">
            {showKid ? `${item.kidName} · ` : ''}
            {formatDollars(item.principalCents)} &rarr; {formatDollars(item.maturityCents)}{' '}
            <span className="chore-meta">({item.durationDays}d)</span>
          </div>
          {item.isGift && item.giftNote && (
            <div className="chore-meta">&ldquo;{item.giftNote}&rdquo;</div>
          )}
          <div className="chore-meta">
            {item.status === 'active'
              ? item.matured
                ? `Matured ${formatMaturityDateTime(item.maturesAt)}`
                : `Matures ${formatMaturityDateTime(item.maturesAt)}`
              : item.status === 'redeemed'
                ? `Redeemed ${item.resolvedAt ? formatShortEpochDate(item.resolvedAt) : ''} · Earned +${formatDollars(item.bonusCents)}`
                : `Cancelled ${item.resolvedAt ? formatShortEpochDate(item.resolvedAt) : ''} · Principal returned`}
          </div>
        </div>
      </div>
      <div className="invest-insight-tags">
        {item.isGift && (
          <Tag size="sm" type="purple">
            Gift
          </Tag>
        )}
        {item.status === 'active' ? (
          item.matured ? (
            <Tag size="sm" type="teal">
              Ready to redeem
            </Tag>
          ) : (
            <Tag size="sm" type="blue">
              Active · +{formatDollars(item.bonusCents)}
            </Tag>
          )
        ) : item.status === 'redeemed' ? (
          <Tag size="sm" type="green">
            Redeemed
          </Tag>
        ) : (
          <Tag size="sm" type="gray">
            Cancelled
          </Tag>
        )}
      </div>
    </div>
  );
}

const GOAL_STATUS_LABEL: Record<ParentGoalSummary['status'], string> = {
  reached: 'Reached',
  ahead: 'Ahead of pace',
  on_track: 'On track',
  behind: 'Behind',
};

const GOAL_STATUS_TAG_TYPE: Record<ParentGoalSummary['status'], 'green' | 'teal' | 'blue' | 'red'> =
  {
    reached: 'green',
    ahead: 'teal',
    on_track: 'blue',
    behind: 'red',
  };

/** One line under the progress bar: the target date and where the kid's usual pace lands. */
function goalDateLine(goal: ParentGoalSummary): string {
  const target = `Goal date ${formatDate(goal.targetDate)}`;
  if (goal.reached) return target;
  return goal.projectedDate
    ? `${target} · At their pace: ${formatDate(goal.projectedDate)}`
    : `${target} · Not at their current pace`;
}

/** Read-only goal card for one kid. Parents change a goal only through View as kid (ADR 0041). */
function ParentGoalCard({ entry }: { entry: ParentGoalInsight }) {
  const { goal } = entry;
  return (
    <div className="invest-insight-row goal-insight-row">
      <div className="invest-insight-main">
        <Avatar
          person={{
            id: entry.kidId,
            displayName: entry.kidName,
            avatarVersion: entry.kidAvatarVersion,
          }}
          size="sm"
        />
        <div className="invest-insight-copy">
          <div className="invest-insight-title">
            {entry.kidName}
            {goal ? ` · ${goal.title}` : ''}
          </div>
          {goal ? (
            <>
              <ProgressBar
                className="goal-insight-progress"
                label={`${formatDollars(goal.countedCents)} of ${formatDollars(goal.targetCents)}`}
                value={Math.min(goal.countedCents, goal.targetCents)}
                max={goal.targetCents}
                size="small"
              />
              <div className="chore-meta">{goalDateLine(goal)}</div>
              {goal.status === 'behind' && goal.gapCents > 0 && (
                <div className="chore-meta">
                  {formatDollars(goal.gapCents)} short by the goal date at their current pace
                </div>
              )}
              {goal.kind === 'reward' && goal.rewardOffered === false && (
                <div className="chore-meta">
                  This reward has left the shop, so the goal now uses its saved price.
                </div>
              )}
              {goal.confidence === 'low' && <div className="chore-meta">Early estimate</div>}
            </>
          ) : (
            <div className="chore-meta">No active goal</div>
          )}
        </div>
      </div>
      {goal && (
        <div className="invest-insight-tags">
          <Tag size="sm" type={GOAL_STATUS_TAG_TYPE[goal.status]}>
            {GOAL_STATUS_LABEL[goal.status]}
          </Tag>
          {goal.purchase === 'pending' && (
            <Tag size="sm" type="gray">
              Waiting for a parent
            </Tag>
          )}
          {goal.purchase === 'approved' && (
            <Tag size="sm" type="green">
              Bought
            </Tag>
          )}
        </div>
      )}
    </div>
  );
}

/** Parent-only Investments tab inside ParentInsights. */
export function ParentInvestmentInsightsTab({
  theme,
  offline,
}: {
  theme: AppCarbonTheme;
  offline: boolean;
}) {
  const [selectedKidId, setSelectedKidId] = useState<number | undefined>(undefined);
  const loadKey = `${selectedKidId ?? 'all'}`;
  const [state, setState] = useState<{
    key: string;
    data: ParentInvestmentInsights | null;
    error: string | null;
  }>({ key: '', data: null, error: null });

  const data = state.data;
  const loading = !offline && state.key !== loadKey;
  const error = state.key === loadKey ? state.error : null;

  useEffect(() => {
    if (offline) return;
    let cancelled = false;
    getParentInvestmentInsights({ kidId: selectedKidId })
      .then((res) => {
        if (!cancelled) setState({ key: loadKey, data: res, error: null });
      })
      .catch(() => {
        if (!cancelled) {
          setState((prev) => ({
            key: loadKey,
            data: prev.data,
            error: 'Could not load investment insights right now. Try again.',
          }));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [selectedKidId, offline, loadKey]);

  const splitOption = useMemo<EChartsCoreOption>(() => {
    if (!data || data.kidSplit.length === 0) return {};
    const dark = theme === 'g100';
    const spendableColor = dark ? '#78a9ff' : '#0f62fe';
    const savingsColor = dark ? '#42be65' : '#24a148';
    const investingColor = dark ? '#08bdba' : '#007d79';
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
        data: data.kidSplit.map((k) => k.displayName),
      },
      yAxis: {
        type: 'value',
        axisLabel: { formatter: (v: number) => formatAxisDollars(v) },
      },
      series: [
        {
          name: 'Spendable',
          type: 'bar',
          stack: 'wealth',
          barMaxWidth: 36,
          itemStyle: { color: spendableColor },
          data: data.kidSplit.map((k) => Number((k.spendableCents / 100).toFixed(2))),
        },
        {
          name: 'Savings',
          type: 'bar',
          stack: 'wealth',
          barMaxWidth: 36,
          itemStyle: { color: savingsColor },
          data: data.kidSplit.map((k) => Number((k.savingsCents / 100).toFixed(2))),
        },
        {
          name: 'Time Vaults',
          type: 'bar',
          stack: 'wealth',
          barMaxWidth: 36,
          itemStyle: { color: investingColor },
          data: data.kidSplit.map((k) => Number((k.investingCents / 100).toFixed(2))),
        },
      ],
    };
  }, [data, theme]);

  const durationOption = useMemo<EChartsCoreOption>(
    () => (data ? buildDurationOption(data.byDuration, theme) : {}),
    [data, theme],
  );

  const hasAnyDurationActivity =
    data?.byDuration.some((d) => d.activeCount + d.redeemedCount + d.cancelledCount > 0) ?? false;

  return (
    <div className="insights-panel-body">
      {offline && (
        <InlineNotification
          className="offline-notice"
          kind="warning"
          lowContrast
          hideCloseButton
          title="Investment insights need a connection."
          subtitle="Connect to the internet to load household investment charts."
        />
      )}
      {error && (
        <InlineNotification
          className="offline-notice"
          kind="error"
          lowContrast
          hideCloseButton
          title={error}
        />
      )}

      {data && data.kids.length > 0 && (
        <div className="insights-controls">
          <Select
            id="invest-insights-kid"
            labelText="Kid"
            hideLabel
            size="sm"
            value={selectedKidId === undefined ? '' : String(selectedKidId)}
            onChange={(e) => {
              const raw = e.target.value;
              setSelectedKidId(raw === '' ? undefined : Number(raw));
            }}
          >
            <SelectItem value="" text="All kids" />
            {data.kids.map((k) => (
              <SelectItem key={k.id} value={String(k.id)} text={k.displayName} />
            ))}
          </Select>
        </div>
      )}

      {loading && !data && !offline && <InlineLoading description="Loading investment insights" />}

      {data && (
        <>
          <div className="insights-kpi-grid">
            <Tile className="insights-kpi-tile">
              <span className="insights-kpi-label">In Savings</span>
              <span className="insights-kpi-value">{formatDollars(data.totals.savingsCents)}</span>
              <span className="insights-kpi-sub">
                {formatDollars(data.totals.totalSavingsInterestPaidCents)} interest paid · +
                {formatDollars(data.totals.pendingSavingsInterestCents)} pending
              </span>
            </Tile>

            <Tile className="insights-kpi-tile">
              <span className="insights-kpi-label">In Time Vaults</span>
              <span className="insights-kpi-value">
                {formatDollars(data.totals.investingCents)}
              </span>
              <span className="insights-kpi-sub">
                {data.totals.activeCount} active
                {data.totals.readyCount > 0 ? ` · ${data.totals.readyCount} ready to redeem` : ''}
              </span>
            </Tile>

            <Tile className="insights-kpi-tile">
              <span className="insights-kpi-label">Pending bonuses</span>
              <span className="insights-kpi-value">
                +{formatDollars(data.totals.pendingBonusCents)}
              </span>
              <span className="insights-kpi-sub">
                {data.totals.nextMaturityAt
                  ? `Next maturity: ${formatShortEpochDate(data.totals.nextMaturityAt)}`
                  : 'No active Time Vaults'}
              </span>
            </Tile>

            <Tile className="insights-kpi-tile">
              <span className="insights-kpi-label">Total bonus &amp; interest paid</span>
              <span className="insights-kpi-value">
                {formatDollars(
                  data.totals.totalBonusPaidCents + data.totals.totalSavingsInterestPaidCents,
                )}
              </span>
              <span className="insights-kpi-sub">
                {data.totals.followThroughPct === null
                  ? 'No resolved Time Vaults yet'
                  : `${data.totals.followThroughPct}% vault follow-through (${data.totals.redeemedCount} redeemed)`}
              </span>
            </Tile>
          </div>

          <div className="insights-charts-grid">
            <Tile className="insights-chart-tile">
              <div className="insights-tile-head">
                <h2>Savings goals</h2>
                <span className="chore-meta">Read only. Change a goal with View as kid.</span>
              </div>
              {data.goals.length === 0 ? (
                <p className="chore-meta">No active kids yet.</p>
              ) : (
                <div className="invest-insight-list">
                  {data.goals.map((entry) => (
                    <ParentGoalCard key={entry.kidId} entry={entry} />
                  ))}
                </div>
              )}
            </Tile>

            <Tile className="insights-chart-tile">
              <div className="insights-tile-head">
                <h2>Spendable vs. Savings vs. Time Vaults</h2>
                <span className="chore-meta">Current balances by kid</span>
              </div>
              {data.kidSplit.length === 0 ? (
                <p className="chore-meta">No active kids yet.</p>
              ) : (
                <EChart
                  option={splitOption}
                  theme={theme}
                  height={230}
                  ariaLabel="Spendable, Savings, and Time Vaults stacked bar chart"
                />
              )}
            </Tile>

            <Tile className="insights-chart-tile">
              <div className="insights-tile-head">
                <h2>Time Vaults by duration</h2>
                <span className="chore-meta">14d, 30d, and 90d outcomes</span>
              </div>
              {!hasAnyDurationActivity ? (
                <p className="chore-meta">No Time Vaults opened yet.</p>
              ) : (
                <EChart
                  option={durationOption}
                  theme={theme}
                  height={230}
                  ariaLabel="Time Vault counts by duration bar chart"
                />
              )}
            </Tile>

            <Tile className="insights-chart-tile">
              <div className="insights-tile-head">
                <h2>Active Time Vaults</h2>
                <span className="chore-meta">Soonest maturing first</span>
              </div>
              {data.active.length === 0 ? (
                <p className="chore-meta">No active Time Vaults right now.</p>
              ) : (
                <div className="invest-insight-list">
                  {data.active.map((item) => (
                    <InvestmentInsightRow
                      key={item.id}
                      item={item}
                      showKid={selectedKidId === undefined}
                    />
                  ))}
                </div>
              )}
            </Tile>

            <Tile className="insights-chart-tile">
              <div className="insights-tile-head">
                <h2>Recent resolved</h2>
                <span className="chore-meta">Redeemed &amp; cancelled vaults</span>
              </div>
              {data.recentResolved.length === 0 ? (
                <p className="chore-meta">No redeemed or cancelled Time Vaults yet.</p>
              ) : (
                <div className="invest-insight-list">
                  {data.recentResolved.map((item) => (
                    <InvestmentInsightRow
                      key={item.id}
                      item={item}
                      showKid={selectedKidId === undefined}
                    />
                  ))}
                </div>
              )}
            </Tile>
          </div>
        </>
      )}
    </div>
  );
}

/** Kid-scoped Investments tab inside KidInsights ("My progress"). */
export function KidInvestmentInsightsTab({
  preview,
  theme,
  offline,
}: {
  preview?: PreviewKid;
  theme: AppCarbonTheme;
  offline: boolean;
}) {
  const previewId = preview?.id;
  const loadKey = `${previewId ?? 'me'}`;
  const [state, setState] = useState<{
    key: string;
    data: KidInvestmentInsights | null;
    error: string | null;
  }>({ key: '', data: null, error: null });

  const data = state.data;
  const loading = !offline && state.key !== loadKey;
  const error = state.key === loadKey ? state.error : null;

  useEffect(() => {
    if (offline) return;
    let cancelled = false;
    getKidInvestmentInsights({ previewKidId: previewId })
      .then((res) => {
        if (!cancelled) setState({ key: loadKey, data: res, error: null });
      })
      .catch(() => {
        if (!cancelled) {
          setState((prev) => ({
            key: loadKey,
            data: prev.data,
            error: 'Could not load your investment progress right now. Try again.',
          }));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [previewId, offline, loadKey]);

  const durationOption = useMemo<EChartsCoreOption>(
    () => (data ? buildDurationOption(data.byDuration, theme) : {}),
    [data, theme],
  );

  const hasAnyDurationActivity =
    data?.byDuration.some((d) => d.activeCount + d.redeemedCount + d.cancelledCount > 0) ?? false;

  return (
    <div className="insights-panel-body">
      {offline && (
        <InlineNotification
          className="offline-notice"
          kind="warning"
          lowContrast
          hideCloseButton
          title="Investment progress needs a connection."
          subtitle="Connect to the internet to load your Time Vault stats."
        />
      )}
      {error && (
        <InlineNotification
          className="offline-notice"
          kind="error"
          lowContrast
          hideCloseButton
          title={error}
        />
      )}
      {loading && !data && !offline && (
        <InlineLoading description="Loading your investment progress" />
      )}

      {data && (
        <>
          <div className="insights-kpi-grid">
            <Tile className="insights-kpi-tile">
              <span className="insights-kpi-label">In Savings</span>
              <span className="insights-kpi-value">{formatDollars(data.totals.savingsCents)}</span>
              <span className="insights-kpi-sub">
                {formatDollars(data.totals.totalSavingsInterestEarnedCents)} interest earned
                {data.totals.pendingSavingsInterestCents > 0
                  ? ` · +${formatDollars(data.totals.pendingSavingsInterestCents)} coming`
                  : ''}
              </span>
            </Tile>

            <Tile className="insights-kpi-tile">
              <span className="insights-kpi-label">In Time Vaults</span>
              <span className="insights-kpi-value">
                {formatDollars(data.totals.investingCents)}
              </span>
              <span className="insights-kpi-sub">
                {data.totals.activeCount} active
                {data.totals.readyCount > 0 ? ` · ${data.totals.readyCount} ready to redeem` : ''}
              </span>
            </Tile>

            <Tile className="insights-kpi-tile">
              <span className="insights-kpi-label">Next vault payout</span>
              <span className="insights-kpi-value">
                {data.totals.nextPayoutCents === null
                  ? '—'
                  : formatDollars(data.totals.nextPayoutCents)}
              </span>
              <span className="insights-kpi-sub">
                {data.totals.nextMaturityAt
                  ? `Matures ${formatShortEpochDate(data.totals.nextMaturityAt)}`
                  : 'No active Time Vaults'}
              </span>
            </Tile>

            <Tile className="insights-kpi-tile">
              <span className="insights-kpi-label">Total interest &amp; bonuses</span>
              <span className="insights-kpi-value">
                {formatDollars(
                  data.totals.totalBonusEarnedCents + data.totals.totalSavingsInterestEarnedCents,
                )}
              </span>
              <span className="insights-kpi-sub">
                {data.totals.redeemedCount}{' '}
                {data.totals.redeemedCount === 1 ? 'vault completed' : 'vaults completed'}
              </span>
            </Tile>
          </div>

          <div className="insights-charts-grid">
            <Tile className="insights-chart-tile insights-chart-wide">
              <div className="insights-tile-head">
                <h2>My Time Vaults by duration</h2>
                <span className="chore-meta">14d (+4%), 30d (+10%), and 90d (+35%)</span>
              </div>
              {!hasAnyDurationActivity ? (
                <p className="chore-meta">
                  Open a Time Vault on the Investments or Rewards tab to see your progress here.
                </p>
              ) : (
                <EChart
                  option={durationOption}
                  theme={theme}
                  height={220}
                  ariaLabel="My Time Vault counts by duration bar chart"
                />
              )}
            </Tile>

            <Tile className="insights-chart-tile">
              <div className="insights-tile-head">
                <h2>Active Time Vaults</h2>
                <span className="chore-meta">Soonest maturing first</span>
              </div>
              {data.active.length === 0 ? (
                <p className="chore-meta">No active Time Vaults right now.</p>
              ) : (
                <div className="invest-insight-list">
                  {data.active.map((item) => (
                    <InvestmentInsightRow key={item.id} item={item} showKid={false} />
                  ))}
                </div>
              )}
            </Tile>

            <Tile className="insights-chart-tile">
              <div className="insights-tile-head">
                <h2>Past Time Vaults</h2>
                <span className="chore-meta">Completed &amp; cancelled</span>
              </div>
              {data.past.length === 0 ? (
                <p className="chore-meta">Your redeemed Time Vaults will show up here.</p>
              ) : (
                <div className="invest-insight-list">
                  {data.past.map((item) => (
                    <InvestmentInsightRow key={item.id} item={item} showKid={false} />
                  ))}
                </div>
              )}
            </Tile>
          </div>
        </>
      )}
    </div>
  );
}
