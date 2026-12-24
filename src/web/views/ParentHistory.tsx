// Parent-only "History & ledger" screen (spec 5.8, ADR 0005). Permanent.
//
// Why this exists: Parent Home focuses on what needs approval right now, so previously a parent
// had to switch into "View as <kid>" to inspect decided items (single-kid only, capped at 30 days,
// and no running balance). This page gives parents a household-wide, searchable, filterable view
// with two tabs:
// - Activity: chores, rewards, adjustments, transfers, and bonuses (including pending & rejected).
// - Ledger: settled money movements directly from `point_ledger`, with summary totals and an exact
//   running balance after each entry when filtered to one kid.
// Run by: App.tsx, from "History & ledger" in the parent side nav or "View history" on ParentHome.

import { useEffect, useState } from 'react';
import {
  InlineLoading,
  InlineNotification,
  Pagination,
  Search,
  Select,
  SelectItem,
  Tab,
  TabList,
  TabPanel,
  TabPanels,
  Tabs,
  Tag,
  Tile,
  Toggle,
} from '@carbon/react';
import {
  getParentActivity,
  getParentLedger,
  type ActivityStatus,
  type HistoryKidRef,
  type HistoryKind,
  type HistoryRange,
  type ParentActivityItem,
  type ParentActivityResponse,
  type ParentLedgerEntry,
  type ParentLedgerResponse,
} from '../api';
import { Avatar } from '../Avatar';
import { Card } from '../Card';
import {
  adjustmentCategoryMeta,
  bonusCategoryMeta,
  choreCategoryMeta,
  type CategoryMeta,
} from '../categories';
import {
  formatChoreHistoryDescription,
  formatDateTime,
  formatDollars,
  isForEarlierDay,
} from '../format';
import { IconBadge } from '../IconBadge';
import { iconChoice } from '../icons';
import { hasRewardMedia, RewardMedia } from '../RewardMedia';

const RANGE_OPTIONS: { value: HistoryRange; label: string }[] = [
  { value: '1', label: 'Today' },
  { value: 'yesterday', label: 'Yesterday' },
  { value: '7', label: 'Last 7 days' },
  { value: '30', label: 'Last 30 days' },
  { value: '90', label: 'Last 90 days' },
  { value: 'all', label: 'All time' },
];

const KIND_OPTIONS: { value: HistoryKind; label: string }[] = [
  { value: 'all', label: 'All types' },
  { value: 'chore', label: 'Chores' },
  { value: 'reward', label: 'Rewards' },
  { value: 'adjustment', label: 'Adjustments' },
  { value: 'transfer', label: 'Transfers' },
  { value: 'bonus', label: 'Bonuses' },
  { value: 'investment', label: 'Investments' },
];

const STATUS_OPTIONS: { value: ActivityStatus; label: string }[] = [
  { value: 'all', label: 'All statuses' },
  { value: 'approved', label: 'Approved' },
  { value: 'rejected', label: 'Not approved' },
  { value: 'pending', label: 'Awaiting approval' },
];

const PAGE_SIZES = [10, 20, 50];

const STATUS_TAG = {
  pending: { text: 'Awaiting approval', type: 'blue' },
  approved: { text: 'Approved', type: 'green' },
  rejected: { text: 'Not approved', type: 'red' },
} as const;

const INVESTMENT_STATUS_TAG = {
  pending: { text: 'Active', type: 'teal' },
  approved: { text: 'Redeemed', type: 'green' },
  rejected: { text: 'Cancelled', type: 'gray' },
} as const;

const KIND_LABEL: Record<Exclude<HistoryKind, 'all'>, string> = {
  chore: 'Chore',
  reward: 'Reward',
  adjustment: 'Adjustment',
  transfer: 'Transfer',
  bonus: 'Bonus',
  investment: 'Investment',
};

function formatSignedDollars(cents: number): string {
  if (cents === 0) return formatDollars(0);
  return `${cents > 0 ? '+' : '-'}${formatDollars(Math.abs(cents))}`;
}

function categoryMetaFor(item: {
  choreCategory: string | null;
  adjustmentCategory: string | null;
  bonusCategory: string | null;
}): CategoryMeta | null {
  return (
    choreCategoryMeta(item.choreCategory) ??
    adjustmentCategoryMeta(item.adjustmentCategory) ??
    bonusCategoryMeta(item.bonusCategory)
  );
}

/** One Activity card (decided or pending chore, reward, adjustment, transfer, bonus, or investment). */
function ActivityCard({ item }: { item: ParentActivityItem }) {
  const categoryMeta = categoryMetaFor(item);
  const statusTag =
    item.kind === 'adjustment'
      ? null
      : item.kind === 'investment'
        ? INVESTMENT_STATUS_TAG[item.status]
        : STATUS_TAG[item.status];
  const isHouseholdTransfer = item.kind === 'transfer' && item.transferDirection === 'between';
  const amountTagType =
    isHouseholdTransfer || (item.kind === 'investment' && item.status === 'pending')
      ? 'blue'
      : item.amountCents < 0
        ? 'red'
        : 'green';
  const amountLabel =
    isHouseholdTransfer || (item.kind === 'investment' && item.status === 'pending')
      ? formatDollars(Math.abs(item.amountCents))
      : formatSignedDollars(item.amountCents);
  const description =
    item.kind === 'chore' && item.periodKey
      ? formatChoreHistoryDescription(
          item.periodKey,
          item.dueOn,
          item.at,
          item.status === 'approved'
            ? 'Approved'
            : item.status === 'rejected'
              ? 'Reviewed'
              : 'Sent',
        )
      : formatDateTime(item.at);
  const forEarlierDay =
    item.kind === 'chore' &&
    !!item.periodKey &&
    isForEarlierDay(item.periodKey, item.dueOn, item.at);
  const commentAuthor =
    item.kind === 'transfer' && item.transferDirection === 'received'
      ? (item.otherKidName ?? item.kidName)
      : item.kidName;

  return (
    <Card>
      <Card.Header>
        <Card.Title
          titleMedia={
            item.rewardId != null && hasRewardMedia(item.icon, item.imageVersion) ? (
              <RewardMedia
                rewardId={item.rewardId}
                icon={item.icon}
                imageVersion={item.imageVersion}
              />
            ) : iconChoice(item.icon) ? (
              <IconBadge iconKey={item.icon} />
            ) : undefined
          }
          description={description}
        >
          {item.title}
        </Card.Title>
      </Card.Header>
      <Card.Body>
        <div className="history-card-person">
          <Avatar
            person={{
              id: item.kidId,
              displayName: item.kidName,
              avatarVersion: item.kidAvatarVersion,
            }}
            size="sm"
          />
          <div className="history-card-person-text">
            <span className="history-card-person-name">
              {isHouseholdTransfer ? `${item.kidName} to ${item.otherKidName}` : item.kidName}
            </span>
            {item.kind === 'investment'
              ? (item.reviewerName ?? item.actedByName) && (
                  <span className="chore-meta">
                    {item.status === 'pending'
                      ? `Opened by ${item.actedByName}`
                      : item.status === 'approved'
                        ? `Redeemed by ${item.reviewerName ?? item.actedByName}`
                        : `Cancelled by ${item.reviewerName ?? item.actedByName}`}
                  </span>
                )
              : item.reviewerName && (
                  <span className="chore-meta">
                    {item.kind === 'adjustment'
                      ? `By ${item.reviewerName}`
                      : item.status === 'rejected'
                        ? `Rejected by ${item.reviewerName}`
                        : `Approved by ${item.reviewerName}`}
                  </span>
                )}
          </div>
        </div>
        <div className="card-meta">
          <Tag size="sm" type={amountTagType} className="chore-price">
            {amountLabel}
          </Tag>
          <Tag size="sm" type="gray">
            {KIND_LABEL[item.kind]}
          </Tag>
          {categoryMeta && (
            <Tag size="sm" type={categoryMeta.tagType}>
              {categoryMeta.label}
            </Tag>
          )}
          {forEarlierDay && (
            <Tag size="sm" type="purple">
              For an earlier day
            </Tag>
          )}
          {statusTag && (
            <Tag size="sm" type={statusTag.type}>
              {statusTag.text}
            </Tag>
          )}
        </div>
        {item.reviewComment && (
          <div className="card-text chore-note">
            {item.kind === 'adjustment' || item.kind === 'investment'
              ? item.reviewComment
              : `${item.reviewerName ?? 'Parent'} comments: ${item.reviewComment}`}
          </div>
        )}
        {item.kidComment && (
          <div className="card-text chore-note">
            {commentAuthor} comments: {item.kidComment}
          </div>
        )}
      </Card.Body>
    </Card>
  );
}

/** One settled point_ledger entry card, with running balance when filtered to one kid. */
function LedgerCard({ entry }: { entry: ParentLedgerEntry }) {
  const categoryMeta = categoryMetaFor(entry);
  const description =
    entry.kind === 'chore' && entry.periodKey
      ? formatChoreHistoryDescription(entry.periodKey, entry.dueOn, entry.createdAt, 'Paid')
      : formatDateTime(entry.createdAt);
  const forEarlierDay =
    entry.kind === 'chore' &&
    !!entry.periodKey &&
    isForEarlierDay(entry.periodKey, entry.dueOn, entry.createdAt);

  return (
    <Card>
      <Card.Header>
        <Card.Title
          titleMedia={
            entry.rewardId != null && hasRewardMedia(entry.icon, entry.imageVersion) ? (
              <RewardMedia
                rewardId={entry.rewardId}
                icon={entry.icon}
                imageVersion={entry.imageVersion}
              />
            ) : iconChoice(entry.icon) ? (
              <IconBadge iconKey={entry.icon} />
            ) : undefined
          }
          description={description}
        >
          {entry.title}
        </Card.Title>
      </Card.Header>
      <Card.Body>
        <div className="history-card-person">
          <Avatar
            person={{
              id: entry.kidId,
              displayName: entry.kidName,
              avatarVersion: entry.kidAvatarVersion,
            }}
            size="sm"
          />
          <div className="history-card-person-text">
            <span className="history-card-person-name">{entry.kidName}</span>
            <span className="chore-meta">By {entry.actorName}</span>
          </div>
        </div>
        <div className="card-meta">
          <Tag size="sm" type={entry.deltaCents < 0 ? 'red' : 'green'} className="chore-price">
            {formatSignedDollars(entry.deltaCents)}
          </Tag>
          {entry.balanceAfterCents !== null && (
            <Tag size="sm" type="cool-gray" className="chore-price">
              Balance {formatDollars(entry.balanceAfterCents)}
            </Tag>
          )}
          <Tag size="sm" type="gray">
            {KIND_LABEL[entry.kind]}
          </Tag>
          {categoryMeta && (
            <Tag size="sm" type={categoryMeta.tagType}>
              {categoryMeta.label}
            </Tag>
          )}
          {forEarlierDay && (
            <Tag size="sm" type="purple">
              For an earlier day
            </Tag>
          )}
        </div>
        {entry.note && (
          <div className="card-text chore-note">
            {entry.kind === 'adjustment' || entry.kind === 'investment'
              ? entry.note
              : `${entry.actorName} comments: ${entry.note}`}
          </div>
        )}
        {entry.kidComment && (
          <div className="card-text chore-note">
            {entry.kidName} comments: {entry.kidComment}
          </div>
        )}
      </Card.Body>
    </Card>
  );
}

/**
 * Parent-only History & ledger screen. `initialKidId` lets ParentHome jump straight to one kid's
 * history while still allowing the parent to switch to All kids or the other kid.
 */
export function ParentHistory({ initialKidId }: { initialKidId?: number }) {
  const [tabIndex, setTabIndex] = useState(0);
  const [selectedKidId, setSelectedKidId] = useState<number | undefined>(initialKidId);
  const [range, setRange] = useState<HistoryRange>('30');
  const [kind, setKind] = useState<HistoryKind>('all');
  const [status, setStatus] = useState<ActivityStatus>('all');
  // Activity only: match chores by the day they are for instead of when they were sent.
  const [choreDay, setChoreDay] = useState(false);
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(PAGE_SIZES[1] ?? 20);

  // Debounce text search so typing does not fire a request on every keystroke.
  useEffect(() => {
    const trimmed = searchInput.trim();
    if (trimmed === debouncedQuery) return;
    const timer = window.setTimeout(() => {
      setDebouncedQuery(trimmed);
      setPage(1);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [searchInput, debouncedQuery]);

  const offset = (page - 1) * pageSize;

  const activityKey = `a:${range}:${selectedKidId ?? 'all'}:${kind}:${status}:${choreDay}:${debouncedQuery}:${pageSize}:${offset}`;
  const [activityState, setActivityState] = useState<{
    key: string;
    data: ParentActivityResponse | null;
    error: string | null;
  }>({ key: '', data: null, error: null });

  const ledgerKey = `l:${range}:${selectedKidId ?? 'all'}:${kind}:${debouncedQuery}:${pageSize}:${offset}`;
  const [ledgerState, setLedgerState] = useState<{
    key: string;
    data: ParentLedgerResponse | null;
    error: string | null;
  }>({ key: '', data: null, error: null });

  useEffect(() => {
    if (tabIndex !== 0) return;
    let cancelled = false;
    getParentActivity({
      days: range,
      kidId: selectedKidId,
      kind,
      status,
      choreDay,
      q: debouncedQuery,
      limit: pageSize,
      offset,
    }).then(
      (data) => {
        if (!cancelled) setActivityState({ key: activityKey, data, error: null });
      },
      () => {
        if (!cancelled) {
          setActivityState((prev) => ({
            key: activityKey,
            data: prev.data,
            error: 'Could not load activity history. Try again.',
          }));
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [
    tabIndex,
    range,
    selectedKidId,
    kind,
    status,
    choreDay,
    debouncedQuery,
    pageSize,
    offset,
    activityKey,
  ]);

  useEffect(() => {
    if (tabIndex !== 1) return;
    let cancelled = false;
    getParentLedger({
      days: range,
      kidId: selectedKidId,
      kind,
      q: debouncedQuery,
      limit: pageSize,
      offset,
    }).then(
      (data) => {
        if (!cancelled) setLedgerState({ key: ledgerKey, data, error: null });
      },
      () => {
        if (!cancelled) {
          setLedgerState((prev) => ({
            key: ledgerKey,
            data: prev.data,
            error: 'Could not load money ledger. Try again.',
          }));
        }
      },
    );
    return () => {
      cancelled = true;
    };
  }, [tabIndex, range, selectedKidId, kind, debouncedQuery, pageSize, offset, ledgerKey]);

  const kids: HistoryKidRef[] =
    (tabIndex === 0 ? activityState.data?.kids : ledgerState.data?.kids) ??
    activityState.data?.kids ??
    ledgerState.data?.kids ??
    [];

  const activityLoading = tabIndex === 0 && activityState.key !== activityKey;
  const activityError = activityState.key === activityKey ? activityState.error : null;
  const ledgerLoading = tabIndex === 1 && ledgerState.key !== ledgerKey;
  const ledgerError = ledgerState.key === ledgerKey ? ledgerState.error : null;

  function selectKid(kidId: number | undefined) {
    setSelectedKidId(kidId);
    setPage(1);
  }

  return (
    <section className="history-page">
      <div className="section-header">
        <h1>History &amp; ledger</h1>
      </div>

      {kids.length > 0 && (
        <div className="insights-kid-cards" aria-label="Filter by kid">
          <button
            type="button"
            className={`insights-kid-card${selectedKidId === undefined ? ' insights-kid-card-selected' : ''}`}
            aria-pressed={selectedKidId === undefined}
            onClick={() => selectKid(undefined)}
          >
            <div className="insights-kid-card-body">
              <span className="insights-kid-card-name">All kids</span>
              <span className="chore-meta">
                Total {formatDollars(kids.reduce((sum, k) => sum + k.balanceCents, 0))}
              </span>
            </div>
          </button>
          {kids.map((kid) => {
            const isSelected = selectedKidId === kid.id;
            return (
              <button
                key={kid.id}
                type="button"
                className={`insights-kid-card${isSelected ? ' insights-kid-card-selected' : ''}`}
                aria-pressed={isSelected}
                onClick={() => selectKid(isSelected ? undefined : kid.id)}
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

      <div className="history-filters">
        <div className="history-filter-selects">
          <Select
            id="history-range-filter"
            className="history-select"
            labelText="Filter by date range"
            hideLabel
            size="sm"
            value={range}
            onChange={(e) => {
              setRange(e.target.value as HistoryRange);
              setPage(1);
            }}
          >
            {RANGE_OPTIONS.map((opt) => (
              <SelectItem key={opt.value} value={opt.value} text={opt.label} />
            ))}
          </Select>

          <Select
            id="history-kind-filter"
            className="history-select"
            labelText="Filter by type"
            hideLabel
            size="sm"
            value={tabIndex === 0 && choreDay ? 'chore' : kind}
            disabled={tabIndex === 0 && choreDay}
            onChange={(e) => {
              setKind(e.target.value as HistoryKind);
              setPage(1);
            }}
          >
            {KIND_OPTIONS.map((opt) => (
              <SelectItem key={opt.value} value={opt.value} text={opt.label} />
            ))}
          </Select>

          {tabIndex === 0 && (
            <Select
              id="history-status-filter"
              className="history-select"
              labelText="Filter by status"
              hideLabel
              size="sm"
              value={status}
              onChange={(e) => {
                setStatus(e.target.value as ActivityStatus);
                setPage(1);
              }}
            >
              {STATUS_OPTIONS.map((opt) => (
                <SelectItem key={opt.value} value={opt.value} text={opt.label} />
              ))}
            </Select>
          )}
        </div>

        <div className="history-search">
          <Search
            id="history-search"
            size="sm"
            labelText="Search history"
            closeButtonLabelText="Clear search"
            placeholder="Search chores, rewards, reasons, or notes"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            onClear={() => {
              setSearchInput('');
              setDebouncedQuery('');
              setPage(1);
            }}
          />
        </div>
      </div>

      {tabIndex === 0 && (
        <Toggle
          id="history-chore-day-toggle"
          size="sm"
          labelText="Show chores by"
          labelA="When it happened"
          labelB="Day the chore is for"
          toggled={choreDay}
          onToggle={(checked) => {
            setChoreDay(checked);
            setPage(1);
          }}
        />
      )}

      <div>
        <Tabs
          selectedIndex={tabIndex}
          onChange={({ selectedIndex }) => {
            setTabIndex(selectedIndex);
            setPage(1);
          }}
        >
          <TabList aria-label="History sections">
            <Tab>Activity</Tab>
            <Tab>Ledger</Tab>
          </TabList>
          <TabPanels>
            <TabPanel className="history-tab-panel">
              {activityError && (
                <InlineNotification
                  className="insights-notice"
                  kind="error"
                  lowContrast
                  hideCloseButton
                  title={activityError}
                />
              )}

              {activityLoading && !activityState.data && (
                <InlineLoading description="Loading activity" />
              )}

              {activityState.data && (
                <>
                  <div className="history-meta-bar">
                    <span className="chore-meta">
                      {activityState.data.total} {activityState.data.total === 1 ? 'item' : 'items'}
                      {choreDay ? ' · Chores only, by the day they are for' : ''}
                      {activityState.data.truncated ? ' (showing most recent records)' : ''}
                    </span>
                    {activityLoading && <InlineLoading description="Updating" />}
                  </div>

                  {activityState.data.items.length === 0 ? (
                    <p className="chore-empty">No activity matches these filters.</p>
                  ) : (
                    <>
                      <div className="card-list">
                        {activityState.data.items.map((item) => (
                          <ActivityCard key={item.key} item={item} />
                        ))}
                      </div>
                      <Pagination
                        className="home-pagination"
                        page={page}
                        pageSize={pageSize}
                        pageSizes={PAGE_SIZES}
                        totalItems={activityState.data.total}
                        onChange={({ page: nextPage, pageSize: nextSize }) => {
                          setPage(nextSize !== pageSize ? 1 : nextPage);
                          setPageSize(nextSize);
                        }}
                      />
                    </>
                  )}
                </>
              )}
            </TabPanel>

            <TabPanel className="history-tab-panel">
              {ledgerError && (
                <InlineNotification
                  className="insights-notice"
                  kind="error"
                  lowContrast
                  hideCloseButton
                  title={ledgerError}
                />
              )}

              {ledgerLoading && !ledgerState.data && <InlineLoading description="Loading ledger" />}

              {ledgerState.data && (
                <>
                  <div className="insights-kpi-grid history-summary-grid">
                    <Tile className="insights-kpi-tile">
                      <span className="insights-kpi-label">Money in</span>
                      <span className="insights-kpi-value">
                        {formatSignedDollars(ledgerState.data.summary.inCents)}
                      </span>
                      <span className="insights-kpi-sub">Matching credits</span>
                    </Tile>

                    <Tile className="insights-kpi-tile">
                      <span className="insights-kpi-label">Money out</span>
                      <span className="insights-kpi-value">
                        {ledgerState.data.summary.outCents === 0
                          ? formatDollars(0)
                          : `-${formatDollars(ledgerState.data.summary.outCents)}`}
                      </span>
                      <span className="insights-kpi-sub">Matching debits</span>
                    </Tile>

                    <Tile className="insights-kpi-tile">
                      <span className="insights-kpi-label">Net change</span>
                      <span className="insights-kpi-value">
                        {formatSignedDollars(ledgerState.data.summary.netCents)}
                      </span>
                      <span className="insights-kpi-sub">In this view</span>
                    </Tile>

                    <Tile className="insights-kpi-tile">
                      <span className="insights-kpi-label">Current balance</span>
                      <span className="insights-kpi-value">
                        {formatDollars(ledgerState.data.summary.currentBalanceCents)}
                      </span>
                      <span className="insights-kpi-sub">
                        {ledgerState.data.summary.reservedCents > 0
                          ? `${formatDollars(ledgerState.data.summary.reservedCents)} held`
                          : 'Available now'}
                      </span>
                    </Tile>
                  </div>

                  <div className="history-meta-bar">
                    <span className="chore-meta">
                      {ledgerState.data.total}{' '}
                      {ledgerState.data.total === 1 ? 'ledger entry' : 'ledger entries'}
                      {selectedKidId === undefined
                        ? ' · Select a kid above to see running balance'
                        : ''}
                      {ledgerState.data.truncated ? ' (showing most recent records)' : ''}
                    </span>
                    {ledgerLoading && <InlineLoading description="Updating" />}
                  </div>

                  {ledgerState.data.entries.length === 0 ? (
                    <p className="chore-empty">No settled ledger entries match these filters.</p>
                  ) : (
                    <>
                      <div className="card-list">
                        {ledgerState.data.entries.map((entry) => (
                          <LedgerCard key={entry.id} entry={entry} />
                        ))}
                      </div>
                      <Pagination
                        className="home-pagination"
                        page={page}
                        pageSize={pageSize}
                        pageSizes={PAGE_SIZES}
                        totalItems={ledgerState.data.total}
                        onChange={({ page: nextPage, pageSize: nextSize }) => {
                          setPage(nextSize !== pageSize ? 1 : nextPage);
                          setPageSize(nextSize);
                        }}
                      />
                    </>
                  )}
                </>
              )}
            </TabPanel>
          </TabPanels>
        </Tabs>
      </div>
    </section>
  );
}
