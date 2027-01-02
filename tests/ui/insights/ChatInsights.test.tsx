// Tests for the parent Chat insights page (src/web/views/ChatInsights.tsx), rendered in happy-dom
// (ADR 0039). Only the network reads and writes are replaced, and ECharts is stubbed so each test
// can read the data the real chart would be given. They protect what a parent reads about how kids
// use the assistant: the counts and percentages, which kid, range and topic are asked for, the page
// of the log that is read, the on-demand summary and its errors, clearing old logs, and the
// loading, empty, offline and error states.
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ChatDigestResponse,
  ChatInsightsSummary,
  ChatLogItem,
  ChatLogsResponse,
} from '../../../src/web/api';
import { openDialog, pageButton } from '../helpers';

const mocks = vi.hoisted(() => ({
  getChatInsightsSummary: vi.fn(),
  getChatInsightsLogs: vi.fn(),
  generateChatDigest: vi.fn(),
  pruneChatLogs: vi.fn(),
  charts: new Map<string, { option: unknown; onItemClick?: (p: { dataIndex: number }) => void }>(),
}));

vi.mock('../../../src/web/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/web/api')>()),
  getChatInsightsSummary: mocks.getChatInsightsSummary,
  getChatInsightsLogs: mocks.getChatInsightsLogs,
  generateChatDigest: mocks.generateChatDigest,
  pruneChatLogs: mocks.pruneChatLogs,
}));
vi.mock('../../../src/web/components/EChart', () => ({
  EChart: ({
    ariaLabel,
    option,
    onItemClick,
  }: {
    ariaLabel: string;
    option: unknown;
    onItemClick?: (p: { dataIndex: number }) => void;
  }) => {
    mocks.charts.set(ariaLabel, { option, onItemClick });
    return <div data-testid="echart">{ariaLabel}</div>;
  },
}));

import { ApiError } from '../../../src/web/api';
import { ChatInsights } from '../../../src/web/views/insights/ChatInsights';

/** What a chart was given. Only the parts these tests read. */
interface ChartOption {
  tooltip: { formatter?: (params: unknown) => string };
  xAxis: { data?: string[] };
  yAxis: { data?: string[] };
  series: { name: string; data: unknown[] }[];
}

function chart(label: string): ChartOption {
  const found = mocks.charts.get(label);
  if (!found) throw new Error(`No chart "${label}" was drawn`);
  return found.option as ChartOption;
}

const ACTIVITY = 'Stacked bar chart of kid chat questions over time';
const TOPICS = 'Horizontal bar chart of kid chat question topics';
const HEATMAP = 'Heatmap of kid chat questions by day of week and time of day';
const STYLE = 'Stacked bar comparing custom typed questions against starter chips';
const DEPTH = 'Bar chart of conversation lengths in turns';

// Noon UTC, so the date text is the same in every US time zone (the household zone is New York).
const at = (iso: string) => Date.parse(`${iso}T12:00:00Z`) / 1000;

function summary(over: Partial<ChatInsightsSummary> = {}): ChatInsightsSummary {
  return {
    range: '30',
    granularity: 'day',
    truncated: false,
    totals: {
      messages: 9,
      conversations: 4,
      activeDays: 3,
      starterCount: 6,
      customCount: 3,
      errorCount: 0,
      rateLimitedCount: 0,
      avgTurnsPerConversation: 2.3,
    },
    byKid: [
      {
        kidId: 1,
        displayName: 'Maya',
        avatarVersion: null,
        messages: 6,
        conversations: 3,
        lastActiveAt: at('2027-01-10'),
      },
      {
        kidId: 2,
        displayName: 'Leo',
        avatarVersion: null,
        messages: 1,
        conversations: 1,
        lastActiveAt: null,
      },
    ],
    byPeriod: [
      { period: '2027-01-08', total: 4, byKid: { '1': 3, '2': 1 } },
      { period: '2027-01-09', total: 5, byKid: { '1': 5 } },
    ],
    byTopic: [
      { topic: 'chores', count: 5 },
      { topic: 'balance', count: 3 },
      { topic: 'general', count: 1 },
    ],
    heatmap: [
      { weekday: 0, slot: 0, count: 2 },
      { weekday: 6, slot: 3, count: 1 },
    ],
    conversationDepth: { singleTurn: 1, short: 2, deep: 1 },
    ...over,
  };
}

function totals(over: Partial<ChatInsightsSummary['totals']>): ChatInsightsSummary['totals'] {
  return { ...summary().totals, ...over };
}

function item(over: Partial<ChatLogItem> = {}): ChatLogItem {
  return {
    id: 1,
    kidId: 1,
    kidName: 'Maya',
    conversationId: 'c1',
    turnIndex: 1,
    promptText: 'How much money do I have?',
    replyText: 'You have $12.50.',
    usedStarter: true,
    toolsUsed: [],
    topic: 'balance',
    status: 'ok',
    toolRounds: 0,
    latencyMs: null,
    localDay: '2027-01-10',
    createdAt: at('2027-01-10'),
    ...over,
  };
}

function logs(items: ChatLogItem[], total = items.length): ChatLogsResponse {
  return { total, items };
}

/** A read the test finishes by hand. */
function deferred<T>() {
  let resolve: (v: T) => void = () => {};
  let reject: (e: unknown) => void = () => {};
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const user = () => userEvent.setup();

const SUMMARY_ERROR = 'Could not load chat insights. Try again.';
const LOGS_ERROR = 'Could not load chat history. Try again.';

async function show(
  opts: { summary?: ChatInsightsSummary; logs?: ChatLogsResponse; offline?: boolean } = {},
) {
  mocks.getChatInsightsSummary.mockResolvedValue(opts.summary ?? summary());
  mocks.getChatInsightsLogs.mockResolvedValue(opts.logs ?? logs([item()]));
  const result = render(<ChatInsights theme="g10" offline={opts.offline ?? false} />);
  await screen.findByText('Conversations');
  await waitFor(() => expect(screen.queryByText('Loading questions')).toBeNull());
  return result;
}

/** The tile that holds a label such as "Questions". */
const tileOf = (label: string) => screen.getByText(label).parentElement as HTMLElement;

/** The topic filter chips above the log. */
const chip = (name: string) =>
  within(screen.getByRole('group', { name: 'Filter by topic' })).getByRole('button', { name });

/** The log cards on the page. */
const cards = () => Array.from(document.querySelectorAll<HTMLElement>('.insights-log-card'));

const lastLogsCall = () => mocks.getChatInsightsLogs.mock.lastCall![0];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.charts.clear();
  mocks.getChatInsightsSummary.mockResolvedValue(summary());
  mocks.getChatInsightsLogs.mockResolvedValue(logs([item()]));
});

describe('Chat insights loading, offline and errors', () => {
  it('shows progress while the first reads are in flight, then the numbers and the log', async () => {
    const sum = deferred<ChatInsightsSummary>();
    const log = deferred<ChatLogsResponse>();
    mocks.getChatInsightsSummary.mockReturnValue(sum.promise);
    mocks.getChatInsightsLogs.mockReturnValue(log.promise);
    render(<ChatInsights theme="g10" offline={false} />);
    expect(screen.getByText('Loading insights')).toBeTruthy();
    expect(screen.getByText('Loading questions')).toBeTruthy();
    expect(screen.queryByText('Conversations')).toBeNull();
    await act(async () => {
      sum.resolve(summary());
      log.resolve(logs([item()]));
    });
    expect(screen.getByText('Conversations')).toBeTruthy();
    expect(screen.getByText('How much money do I have?')).toBeTruthy();
    expect(screen.queryByText('Loading insights')).toBeNull();
    expect(screen.queryByText('Loading questions')).toBeNull();
  });

  it('asks for the last 30 days of every kid, and the first 25 questions, first', async () => {
    await show();
    expect(mocks.getChatInsightsSummary).toHaveBeenCalledTimes(1);
    expect(mocks.getChatInsightsSummary).toHaveBeenCalledWith({ days: '30', kidId: undefined });
    expect(mocks.getChatInsightsLogs).toHaveBeenCalledTimes(1);
    expect(mocks.getChatInsightsLogs).toHaveBeenCalledWith({
      days: '30',
      kidId: undefined,
      topic: undefined,
      limit: 25,
      offset: 0,
    });
  });

  it('has its own heading, unless it sits inside the Insights tabs', async () => {
    const { unmount } = await show();
    expect(screen.getByRole('heading', { level: 1, name: 'Chat insights' })).toBeTruthy();
    unmount();

    render(<ChatInsights theme="g10" offline={false} embedded />);
    await screen.findByText('Conversations');
    expect(screen.queryByRole('heading', { level: 1 })).toBeNull();
  });

  it('says it needs a connection, does not read, and turns off summary and clearing, while offline', () => {
    render(<ChatInsights theme="g10" offline />);
    expect(screen.getByText('Chat insights need a connection.')).toBeTruthy();
    expect(mocks.getChatInsightsSummary).not.toHaveBeenCalled();
    expect(mocks.getChatInsightsLogs).not.toHaveBeenCalled();
    expect(screen.queryByText('Loading insights')).toBeNull();
    expect(screen.queryByText('Loading questions')).toBeNull();
    expect(screen.queryByText('Conversations')).toBeNull();
    expect(pageButton('Clear logs older than 90 days').disabled).toBe(true);
  });

  it('reads once the connection comes back, and drops the notice', async () => {
    const { rerender } = render(<ChatInsights theme="g10" offline />);
    rerender(<ChatInsights theme="g10" offline={false} />);
    expect(await screen.findByText('Conversations')).toBeTruthy();
    expect(await screen.findByText('How much money do I have?')).toBeTruthy();
    expect(screen.queryByText('Chat insights need a connection.')).toBeNull();
    expect(mocks.getChatInsightsSummary).toHaveBeenCalledTimes(1);
    expect(mocks.getChatInsightsLogs).toHaveBeenCalledTimes(1);
    expect(pageButton('Clear logs older than 90 days').disabled).toBe(false);
  });

  it('says what went wrong when the first summary read fails, with no numbers and no spinner', async () => {
    mocks.getChatInsightsSummary.mockRejectedValue(new Error('boom'));
    render(<ChatInsights theme="g10" offline={false} />);
    expect(await screen.findByText(SUMMARY_ERROR)).toBeTruthy();
    expect(screen.queryByText('Loading insights')).toBeNull();
    expect(screen.queryByText('Conversations')).toBeNull();
    // The log is a separate read and still shows.
    expect(await screen.findByText('How much money do I have?')).toBeTruthy();
  });

  it('lets the parent dismiss the summary error', async () => {
    const u = user();
    mocks.getChatInsightsSummary.mockRejectedValue(new Error('boom'));
    render(<ChatInsights theme="g10" offline={false} />);
    await screen.findByText(SUMMARY_ERROR);
    await u.click(screen.getByRole('button', { name: /close notification/i }));
    expect(screen.queryByText(SUMMARY_ERROR)).toBeNull();
  });

  it('says what went wrong when the log read fails, and still shows the numbers', async () => {
    mocks.getChatInsightsLogs.mockRejectedValue(new Error('boom'));
    render(<ChatInsights theme="g10" offline={false} />);
    expect(await screen.findByText(LOGS_ERROR)).toBeTruthy();
    expect(await screen.findByText('Conversations')).toBeTruthy();
    expect(screen.queryByText('Loading questions')).toBeNull();
    expect(cards()).toHaveLength(0);
  });

  it('keeps the last numbers and shows the error when a later read fails, then recovers', async () => {
    const u = user();
    await show();
    mocks.getChatInsightsSummary.mockRejectedValue(new Error('boom'));
    mocks.getChatInsightsLogs.mockRejectedValue(new Error('boom'));
    await u.click(screen.getByRole('tab', { name: '7 days' }));
    expect(await screen.findByText(SUMMARY_ERROR)).toBeTruthy();
    expect(await screen.findByText(LOGS_ERROR)).toBeTruthy();
    expect(tileOf('Questions').textContent).toContain('9');
    expect(screen.getByText('How much money do I have?')).toBeTruthy();

    mocks.getChatInsightsSummary.mockResolvedValue(summary());
    mocks.getChatInsightsLogs.mockResolvedValue(logs([item()]));
    await u.click(screen.getByRole('tab', { name: '30 days' }));
    await waitFor(() => expect(screen.queryByText(SUMMARY_ERROR)).toBeNull());
    await waitFor(() => expect(screen.queryByText(LOGS_ERROR)).toBeNull());
  });

  it('ignores a slow answer for a filter the parent already left', async () => {
    const u = user();
    await show();
    const slow = deferred<ChatLogsResponse>();
    mocks.getChatInsightsLogs.mockReturnValueOnce(slow.promise);
    await u.click(chip('Rewards & shop'));
    mocks.getChatInsightsLogs.mockResolvedValue(
      logs([item({ id: 2, promptText: 'What can I buy?' })]),
    );
    await u.click(chip('All topics'));
    await screen.findByText('What can I buy?');
    await act(async () =>
      slow.resolve(logs([item({ id: 3, promptText: 'A late answer for rewards' })])),
    );
    expect(screen.queryByText('A late answer for rewards')).toBeNull();
    expect(screen.getByText('What can I buy?')).toBeTruthy();
  });
});

describe('Chat insights numbers', () => {
  it('shows the question and conversation counts, with the average turns', async () => {
    await show();
    expect(tileOf('Questions').textContent).toContain('9');
    expect(tileOf('Conversations').textContent).toContain('4');
    expect(tileOf('Conversations').textContent).toContain('2.3 avg turns per chat');
  });

  it('shows how many were custom and how many starter chips when nothing went wrong', async () => {
    await show();
    expect(tileOf('Questions').textContent).toContain('3 custom · 6 starter');
    expect(tileOf('Questions').textContent).not.toContain('error');
  });

  it('adds errors and rate limits into one red count, singular and plural', async () => {
    const { unmount } = await show({
      summary: summary({ totals: totals({ errorCount: 1, rateLimitedCount: 0 }) }),
    });
    expect(tileOf('Questions').textContent).toContain('1 error / limit');
    expect(tileOf('Questions').textContent).not.toContain('custom');
    unmount();

    await show({ summary: summary({ totals: totals({ errorCount: 2, rateLimitedCount: 1 }) }) });
    expect(tileOf('Questions').textContent).toContain('3 errors / limits');
  });

  it('shows the active days against the range asked for, or "All time"', async () => {
    const u = user();
    await show();
    expect(tileOf('Active days').textContent).toContain('3');
    expect(tileOf('Active days').textContent).toContain('Out of last 30 days');
    await u.click(screen.getByRole('tab', { name: '7 days' }));
    await waitFor(() => expect(tileOf('Active days').textContent).toContain('Out of last 7 days'));
    await u.click(screen.getByRole('tab', { name: 'All time' }));
    await waitFor(() => expect(tileOf('Active days').textContent).toContain('All time'));
    expect(tileOf('Active days').textContent).not.toContain('Out of last');
  });

  it('shows the share of custom questions as a rounded percent, and 0% with no questions', async () => {
    const { unmount } = await show();
    expect(tileOf('Custom questions').textContent).toContain('33%');
    unmount();

    await show({
      summary: summary({
        totals: totals({ messages: 0, customCount: 0, starterCount: 0 }),
      }),
    });
    expect(tileOf('Custom questions').textContent).toContain('0%');
  });

  it('shows each kid with their counts, singular and plural, and when they last asked', async () => {
    await show();
    const maya = within(screen.getByLabelText('Activity by kid')).getByRole('button', {
      name: /Maya/,
    });
    expect(maya.textContent).toContain('6 questions · 3 conversations');
    expect(maya.textContent).toContain('Last asked Jan 10, 7:00 AM');
    const leo = within(screen.getByLabelText('Activity by kid')).getByRole('button', {
      name: /Leo/,
    });
    expect(leo.textContent).toContain('1 question · 1 conversation');
    expect(leo.textContent).not.toContain('1 questions');
    expect(leo.textContent).toContain('No questions in this window');
  });

  it('shows no kid cards when no kid has a row', async () => {
    await show({ summary: summary({ byKid: [] }) });
    expect(screen.queryByLabelText('Activity by kid')).toBeNull();
  });

  it('says no kid has asked yet, draws no chart, and cannot summarize, when there are no questions', async () => {
    await show({
      summary: summary({
        totals: totals({ messages: 0, customCount: 0, starterCount: 0, conversations: 0 }),
      }),
      logs: logs([item()]),
    });
    expect(screen.getByText('No kid chat activity yet')).toBeTruthy();
    expect(mocks.charts.size).toBe(0);
    expect(pageButton('Summarize themes').disabled).toBe(true);
  });
});

describe('Chat insights filters', () => {
  it('asks for the range that was picked, from the first page, and not again for the same one', async () => {
    const u = user();
    await show();
    await u.click(screen.getByRole('tab', { name: '90 days' }));
    await waitFor(() =>
      expect(mocks.getChatInsightsSummary).toHaveBeenLastCalledWith({
        days: '90',
        kidId: undefined,
      }),
    );
    expect(lastLogsCall()).toMatchObject({ days: '90', offset: 0 });
    await u.click(screen.getByRole('tab', { name: 'All time' }));
    await waitFor(() =>
      expect(mocks.getChatInsightsSummary).toHaveBeenLastCalledWith({
        days: 'all',
        kidId: undefined,
      }),
    );
    expect(lastLogsCall()).toMatchObject({ days: 'all' });
  });

  it('lists each kid in the filter after "All kids", and reads one kid when picked, then all again', async () => {
    const u = user();
    await show();
    const select = screen.getByLabelText('Filter by kid') as HTMLSelectElement;
    expect(
      within(select)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['All kids', 'Maya', 'Leo']);
    await u.selectOptions(select, 'Leo');
    await waitFor(() =>
      expect(mocks.getChatInsightsSummary).toHaveBeenLastCalledWith({ days: '30', kidId: 2 }),
    );
    expect(lastLogsCall()).toMatchObject({ kidId: 2, offset: 0 });
    expect(select.value).toBe('2');
    await u.selectOptions(select, 'All kids');
    await waitFor(() =>
      expect(mocks.getChatInsightsSummary).toHaveBeenLastCalledWith({
        days: '30',
        kidId: undefined,
      }),
    );
  });

  it('picks a kid by clicking their card, marks it pressed, and clears it with a second click', async () => {
    const u = user();
    await show();
    const group = () => within(screen.getByLabelText('Activity by kid'));
    await u.click(group().getByRole('button', { name: /Maya/ }));
    await waitFor(() => expect(lastLogsCall()).toMatchObject({ kidId: 1 }));
    expect(mocks.getChatInsightsSummary).toHaveBeenLastCalledWith({ days: '30', kidId: 1 });
    expect(group().getByRole('button', { name: /Maya/ }).getAttribute('aria-pressed')).toBe('true');
    expect(group().getByRole('button', { name: /Leo/ }).getAttribute('aria-pressed')).toBe('false');

    await u.click(group().getByRole('button', { name: /Maya/ }));
    await waitFor(() => expect(lastLogsCall()).toMatchObject({ kidId: undefined }));
    expect(group().getByRole('button', { name: /Maya/ }).getAttribute('aria-pressed')).toBe(
      'false',
    );
  });

  it('asks for one topic when its chip is picked, marks it pressed, and clears it with "All topics"', async () => {
    const u = user();
    await show();
    expect(chip('All topics').getAttribute('aria-pressed')).toBe('true');
    await u.click(chip('Rewards & shop'));
    await waitFor(() => expect(lastLogsCall()).toMatchObject({ topic: 'rewards', offset: 0 }));
    expect(chip('Rewards & shop').getAttribute('aria-pressed')).toBe('true');
    expect(chip('All topics').getAttribute('aria-pressed')).toBe('false');
    // The numbers do not depend on the topic, so they are not read again.
    expect(mocks.getChatInsightsSummary).toHaveBeenCalledTimes(1);

    await u.click(chip('All topics'));
    await waitFor(() => expect(lastLogsCall()).toMatchObject({ topic: undefined }));
    expect(chip('All topics').getAttribute('aria-pressed')).toBe('true');
  });

  it('clears a topic when its chip is picked a second time', async () => {
    const u = user();
    await show();
    await u.click(chip('Bonuses'));
    await waitFor(() => expect(lastLogsCall()).toMatchObject({ topic: 'bonuses' }));
    await u.click(chip('Bonuses'));
    await waitFor(() => expect(lastLogsCall()).toMatchObject({ topic: undefined }));
  });

  it('says no question matches when the log comes back empty', async () => {
    await show({ logs: logs([]) });
    expect(screen.getByText('No questions match these filters.')).toBeTruthy();
    expect(screen.queryByLabelText('Next page')).toBeNull();
  });
});

describe('Chat insights charts', () => {
  it('stacks the questions per day by kid, with a whole-number series for each kid', async () => {
    await show();
    const option = chart(ACTIVITY);
    expect(option.xAxis.data).toEqual(['Jan 8', 'Jan 9']);
    expect(option.series.map((s) => s.name)).toEqual(['Maya', 'Leo']);
    expect(option.series.map((s) => s.data)).toEqual([
      [3, 5],
      [1, 0],
    ]);
  });

  it('labels weeks as weeks when the server groups by week', async () => {
    await show({ summary: summary({ granularity: 'week' }) });
    expect(chart(ACTIVITY).xAxis.data).toEqual(['Wk Jan 8', 'Wk Jan 9']);
    expect(screen.getByText('Questions per week')).toBeTruthy();
  });

  it('draws one series of the totals when no kid has a row', async () => {
    await show({ summary: summary({ byKid: [] }) });
    const option = chart(ACTIVITY);
    expect(option.series).toHaveLength(1);
    expect(option.series[0]!.name).toBe('Questions');
    expect(option.series[0]!.data).toEqual([4, 5]);
  });

  it('draws only the picked kid once a kid is picked', async () => {
    const u = user();
    await show();
    await u.click(
      within(screen.getByLabelText('Activity by kid')).getByRole('button', { name: /Maya/ }),
    );
    await waitFor(() => expect(chart(ACTIVITY).series.map((s) => s.name)).toEqual(['Maya']));
  });

  it('orders the topics so the biggest is on top, with the count and the name of each', async () => {
    await show();
    const option = chart(TOPICS);
    // A horizontal bar chart draws its first category at the bottom, so the data is reversed.
    expect(option.yAxis.data).toEqual(['General / off-topic', 'Balance & money', 'Chores']);
    expect(
      (option.series[0]!.data as { value: number; topic: string }[]).map((d) => [d.topic, d.value]),
    ).toEqual([
      ['general', 1],
      ['balance', 3],
      ['chores', 5],
    ]);
  });

  it('filters the log by the topic bar that is clicked, and clears it on a second click', async () => {
    await show();
    // Bars run bottom to top, so index 2 is the first (biggest) topic: chores.
    act(() => mocks.charts.get(TOPICS)!.onItemClick!({ dataIndex: 2 }));
    await waitFor(() => expect(lastLogsCall()).toMatchObject({ topic: 'chores', offset: 0 }));
    expect(chip('Chores').getAttribute('aria-pressed')).toBe('true');
    act(() => mocks.charts.get(TOPICS)!.onItemClick!({ dataIndex: 2 }));
    await waitFor(() => expect(lastLogsCall()).toMatchObject({ topic: undefined }));
  });

  it('ignores a click that is not on a bar', async () => {
    await show();
    act(() => mocks.charts.get(TOPICS)!.onItemClick!({ dataIndex: 99 }));
    expect(chip('All topics').getAttribute('aria-pressed')).toBe('true');
    expect(mocks.getChatInsightsLogs).toHaveBeenCalledTimes(1);
  });

  it('gives the heatmap each weekday and time slot, with the busiest cell from the data', async () => {
    await show();
    const option = chart(HEATMAP);
    expect(option.xAxis.data).toEqual(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']);
    // The time slots are listed from the bottom up, so the data row is 3 minus the slot.
    expect(option.series[0]!.data).toEqual([
      [0, 3, 2],
      [6, 0, 1],
    ]);
    const tip = option.tooltip.formatter!;
    expect(tip({ value: [0, 3, 2] })).toContain('Mon, Morning');
    expect(tip({ value: [0, 3, 2] })).toContain('<strong>2</strong> questions');
    expect(tip({ value: [6, 0, 1] })).toContain('Sun, Late');
    expect(tip({ value: [6, 0, 1] })).toContain('<strong>1</strong> question');
    expect(tip({ value: [6, 0, 1] })).not.toContain('1 questions');
  });

  it('splits custom and starter questions into percents that add up to 100', async () => {
    await show();
    const option = chart(STYLE);
    expect(option.series.map((s) => s.name)).toEqual(['Custom typed (3)', 'Starter chip (6)']);
    expect(option.series.map((s) => s.data)).toEqual([[33], [67]]);
    expect(option.tooltip.formatter!(undefined)).toContain(
      'Custom typed: <strong>3</strong> (33%)',
    );
    expect(option.tooltip.formatter!(undefined)).toContain(
      'Starter chip: <strong>6</strong> (67%)',
    );
  });

  it('gives the conversation depth from the longest to the shortest', async () => {
    await show();
    const option = chart(DEPTH);
    expect(option.yAxis.data).toEqual(['4+ turns', '2–3 turns', '1 turn']);
    expect(option.series[0]!.data).toEqual([1, 2, 1]);
  });
});

describe('Chat insights log', () => {
  it('shows who asked, when, the question, and whether it was a starter or typed', async () => {
    await show({
      logs: logs([
        item({ id: 1, usedStarter: true }),
        item({ id: 2, kidName: 'Leo', promptText: 'Why is the sky blue?', usedStarter: false }),
      ]),
    });
    const [first, second] = cards();
    expect(first!.textContent).toContain('Maya');
    expect(first!.textContent).toContain('Jan 10, 7:00 AM');
    expect(first!.textContent).toContain('How much money do I have?');
    expect(first!.textContent).toContain('Starter');
    expect(first!.textContent).not.toContain('Custom');
    expect(second!.textContent).toContain('Leo');
    expect(second!.textContent).toContain('Custom');
    expect(second!.textContent).not.toContain('Starter');
  });

  it('names the topic of each question', async () => {
    await show({ logs: logs([item({ topic: 'transfers' })]) });
    expect(cards()[0]!.textContent).toContain('Transfers');
  });

  it('shows the turn only after the first, and rate limits and errors as their own tags', async () => {
    await show({
      logs: logs([
        item({ id: 1, turnIndex: 1 }),
        item({ id: 2, turnIndex: 3, status: 'rate_limited' }),
        item({ id: 3, status: 'error' }),
      ]),
    });
    const [ok, limited, failed] = cards();
    expect(ok!.textContent).not.toContain('Turn');
    expect(ok!.textContent).not.toContain('Rate limited');
    expect(ok!.textContent).not.toContain('Error');
    expect(limited!.textContent).toContain('Turn 3');
    expect(limited!.textContent).toContain('Rate limited');
    expect(failed!.textContent).toContain('Error');
    expect(failed!.textContent).not.toContain('Rate limited');
  });

  it('keeps the reply hidden until it is asked for, then hides it again', async () => {
    const u = user();
    await show();
    expect(screen.queryByText('You have $12.50.')).toBeNull();
    await u.click(screen.getByRole('button', { name: 'Show reply & details' }));
    expect(screen.getByText('You have $12.50.')).toBeTruthy();
    const hide = screen.getByRole('button', { name: 'Hide reply' });
    expect(hide.getAttribute('aria-expanded')).toBe('true');
    await u.click(hide);
    expect(screen.queryByText('You have $12.50.')).toBeNull();
  });

  it('opens only one reply at a time', async () => {
    const u = user();
    await show({
      logs: logs([
        item({ id: 1, replyText: 'First reply' }),
        item({ id: 2, replyText: 'Second reply' }),
      ]),
    });
    const [first, second] = cards();
    await u.click(within(first!).getByRole('button', { name: 'Show reply & details' }));
    expect(screen.getByText('First reply')).toBeTruthy();
    await u.click(within(second!).getByRole('button', { name: 'Show reply & details' }));
    expect(screen.getByText('Second reply')).toBeTruthy();
    expect(screen.queryByText('First reply')).toBeNull();
  });

  it('says no reply was made when the reply is missing', async () => {
    const u = user();
    await show({ logs: logs([item({ replyText: null, status: 'error' })]) });
    await u.click(screen.getByRole('button', { name: 'Show reply & details' }));
    expect(screen.getByText('No reply was generated for this turn.')).toBeTruthy();
  });

  it('lists the tools used by name, and how long the reply took, in seconds', async () => {
    const u = user();
    await show({
      logs: logs([
        item({
          toolsUsed: ['query_chore_completions', 'list_rewards', 'reject_off_topic'],
          latencyMs: 1500,
        }),
      ]),
    });
    await u.click(screen.getByRole('button', { name: 'Show reply & details' }));
    const text = cards()[0]!.textContent!;
    expect(text).toContain('Tools used: Chore completions, Rewards, Off-topic blocked');
    expect(text).toContain('1.5s');
  });

  it('says it answered from the account summary when no tool was used, and leaves out a missing time', async () => {
    const u = user();
    await show({ logs: logs([item({ toolsUsed: [], latencyMs: null })]) });
    await u.click(screen.getByRole('button', { name: 'Show reply & details' }));
    const text = cards()[0]!.textContent!;
    expect(text).toContain('Answered from live account summary (no tool calls)');
    expect(text).not.toContain('Tools used');
    expect(text).not.toMatch(/\ds\b/);
  });

  it('shows a question as plain text, never as markup', async () => {
    const u = user();
    await show({
      logs: logs([
        item({
          promptText: '<img src=x onerror=alert(1)> hi',
          replyText: '<script>alert(1)</script>',
        }),
      ]),
    });
    await u.click(screen.getByRole('button', { name: 'Show reply & details' }));
    expect(screen.getByText('<img src=x onerror=alert(1)> hi')).toBeTruthy();
    expect(screen.getByText('<script>alert(1)</script>')).toBeTruthy();
    expect(document.querySelector('.insights-log-card img')).toBeNull();
    expect(document.querySelector('.insights-log-card script')).toBeNull();
  });
});

describe('Chat insights pages', () => {
  const many = (n: number) => Array.from({ length: n }, (_, i) => item({ id: i + 1 }));

  it('has no pages when everything fits on one', async () => {
    await show({ logs: logs(many(25), 25) });
    expect(screen.queryByLabelText('Next page')).toBeNull();
  });

  it('reads the next page of 25 when asked, and the one before it again', async () => {
    const u = user();
    await show({ logs: logs(many(25), 60) });
    await u.click(screen.getByLabelText('Next page'));
    await waitFor(() => expect(lastLogsCall()).toMatchObject({ limit: 25, offset: 25 }));
    await u.click(screen.getByLabelText('Previous page'));
    await waitFor(() => expect(lastLogsCall()).toMatchObject({ limit: 25, offset: 0 }));
  });

  it('does not read the numbers again when only the page changes', async () => {
    const u = user();
    await show({ logs: logs(many(25), 60) });
    await u.click(screen.getByLabelText('Next page'));
    await waitFor(() => expect(lastLogsCall()).toMatchObject({ offset: 25 }));
    expect(mocks.getChatInsightsSummary).toHaveBeenCalledTimes(1);
  });

  it('reads with the page size that was picked, from the first page', async () => {
    const u = user();
    await show({ logs: logs(many(25), 60) });
    await u.selectOptions(screen.getByLabelText(/Items per page/), '10');
    await waitFor(() => expect(lastLogsCall()).toMatchObject({ limit: 10, offset: 0 }));
  });

  it('goes back to the first page when a topic, a kid or a range is picked', async () => {
    const u = user();
    await show({ logs: logs(many(25), 60) });
    const toPageTwo = async () => {
      await u.click(screen.getByLabelText('Next page'));
      await waitFor(() => expect(lastLogsCall()).toMatchObject({ offset: 25 }));
    };

    await toPageTwo();
    await u.click(chip('Chores'));
    await waitFor(() => expect(lastLogsCall()).toMatchObject({ topic: 'chores', offset: 0 }));

    await toPageTwo();
    await u.selectOptions(screen.getByLabelText('Filter by kid'), 'Maya');
    await waitFor(() => expect(lastLogsCall()).toMatchObject({ kidId: 1, offset: 0 }));

    await toPageTwo();
    await u.click(screen.getByRole('tab', { name: '7 days' }));
    await waitFor(() => expect(lastLogsCall()).toMatchObject({ days: '7', offset: 0 }));
  });
});

describe('Chat insights theme summary', () => {
  const DIGEST: ChatDigestResponse = {
    summary: '## Themes\n- Kids ask about **chores** most\n* Some money questions\nAll fine.',
    promptCount: 12,
    truncated: false,
  };

  it('asks for the summary of the range and kid on screen, and shows it with bullets and bold', async () => {
    const u = user();
    mocks.generateChatDigest.mockResolvedValue(DIGEST);
    await show();
    await u.click(pageButton('Summarize themes'));
    expect(await screen.findByRole('heading', { level: 3, name: 'Themes' })).toBeTruthy();
    expect(mocks.generateChatDigest).toHaveBeenCalledTimes(1);
    expect(mocks.generateChatDigest).toHaveBeenCalledWith({ days: '30', kidId: undefined });
    const items = Array.from(document.querySelectorAll('.insights-digest-list li'));
    expect(items.map((li) => li.textContent)).toEqual([
      'Kids ask about chores most',
      'Some money questions',
    ]);
    expect(items[0]!.querySelector('strong')!.textContent).toBe('chores');
    expect(screen.getByText('All fine.')).toBeTruthy();
    expect(screen.getByText('Analyzed 12 questions.')).toBeTruthy();
  });

  it('asks for the kid and the range that are picked', async () => {
    const u = user();
    mocks.generateChatDigest.mockResolvedValue(DIGEST);
    await show();
    await u.click(screen.getByRole('tab', { name: '90 days' }));
    await u.selectOptions(screen.getByLabelText('Filter by kid'), 'Leo');
    await waitFor(() => expect(lastLogsCall()).toMatchObject({ days: '90', kidId: 2 }));
    await u.click(pageButton('Summarize themes'));
    await screen.findByText('Analyzed 12 questions.');
    expect(mocks.generateChatDigest).toHaveBeenLastCalledWith({ days: '90', kidId: 2 });
  });

  it('says how many questions were read, singular, and that only the most recent were used when cut', async () => {
    const u = user();
    mocks.generateChatDigest.mockResolvedValue({ ...DIGEST, promptCount: 1 });
    await show();
    await u.click(pageButton('Summarize themes'));
    expect(await screen.findByText('Analyzed 1 question.')).toBeTruthy();

    mocks.generateChatDigest.mockResolvedValue({ ...DIGEST, promptCount: 100, truncated: true });
    await u.click(pageButton('Refresh summary'));
    expect(await screen.findByText('Analyzed 100 questions (most recent 100).')).toBeTruthy();
  });

  it('shows progress and turns the button off while it works, then offers a refresh', async () => {
    const u = user();
    const read = deferred<ChatDigestResponse>();
    mocks.generateChatDigest.mockReturnValue(read.promise);
    await show();
    await u.click(pageButton('Summarize themes'));
    expect(screen.getByText('Summarizing kid questions')).toBeTruthy();
    expect(pageButton('Summarize themes').disabled).toBe(true);
    await act(async () => read.resolve(DIGEST));
    expect(screen.queryByText('Summarizing kid questions')).toBeNull();
    expect(pageButton('Refresh summary').disabled).toBe(false);
    expect(mocks.generateChatDigest).toHaveBeenCalledTimes(1);
  });

  it('shows the summary as plain text, never as markup', async () => {
    const u = user();
    mocks.generateChatDigest.mockResolvedValue({
      ...DIGEST,
      summary: '- <img src=x onerror=alert(1)>\n<script>alert(1)</script>',
    });
    await show();
    await u.click(pageButton('Summarize themes'));
    await screen.findByText('<script>alert(1)</script>');
    expect(screen.getByText('<img src=x onerror=alert(1)>')).toBeTruthy();
    expect(document.querySelector('.insights-digest-body img')).toBeNull();
    expect(document.querySelector('.insights-digest-body script')).toBeNull();
  });

  it('drops the summary when the range changes, since it was about the old one', async () => {
    const u = user();
    mocks.generateChatDigest.mockResolvedValue(DIGEST);
    await show();
    await u.click(pageButton('Summarize themes'));
    await screen.findByText('Analyzed 12 questions.');
    await u.click(screen.getByRole('tab', { name: '7 days' }));
    await waitFor(() => expect(screen.queryByText('Analyzed 12 questions.')).toBeNull());
    expect(pageButton('Summarize themes')).toBeTruthy();
  });

  it.each([
    ['chat_unavailable', 503, /not set up/i],
    ['chat_rate_limited', 429, /rate limit/i],
    ['server_error', 500, /could not generate/i],
  ])(
    'says what is wrong when the Worker answers %s, and keeps no summary',
    async (code, status, text) => {
      const u = user();
      mocks.generateChatDigest.mockRejectedValue(new ApiError(status, code));
      await show();
      await u.click(pageButton('Summarize themes'));
      expect(await screen.findByText(text)).toBeTruthy();
      expect(screen.queryByText(/Analyzed/)).toBeNull();
      expect(pageButton('Summarize themes').disabled).toBe(false);
    },
  );

  it('says it could not summarize when the read fails for any other reason', async () => {
    const u = user();
    mocks.generateChatDigest.mockRejectedValue(new Error('offline'));
    await show();
    await u.click(pageButton('Summarize themes'));
    expect(await screen.findByText(/could not generate a summary/i)).toBeTruthy();
  });

  it('turns the summary button off while offline', async () => {
    const { rerender } = await show();
    rerender(<ChatInsights theme="g10" offline />);
    expect(pageButton('Summarize themes').disabled).toBe(true);
  });
});

describe('Chat insights clearing old logs', () => {
  const clearButton = () => pageButton('Clear logs older than 90 days');
  const confirm = () => within(openDialog()!).getByRole('button', { name: /Clear older logs/ });

  it('asks first, and clears nothing when the parent cancels', async () => {
    const u = user();
    await show();
    await u.click(clearButton());
    expect(openDialog()).toBeTruthy();
    await u.click(within(openDialog()!).getByRole('button', { name: 'Cancel' }));
    expect(openDialog()).toBeNull();
    expect(mocks.pruneChatLogs).not.toHaveBeenCalled();
  });

  it('clears logs older than 90 days, says how many, and reads the numbers and the log again', async () => {
    const u = user();
    mocks.pruneChatLogs.mockResolvedValue({ deleted: 3 });
    await show();
    await u.click(clearButton());
    await u.click(confirm());
    expect(await screen.findByText('Cleared 3 chat entries older than 90 days.')).toBeTruthy();
    expect(mocks.pruneChatLogs).toHaveBeenCalledTimes(1);
    expect(mocks.pruneChatLogs).toHaveBeenCalledWith(90);
    expect(openDialog()).toBeNull();
    await waitFor(() => expect(mocks.getChatInsightsSummary).toHaveBeenCalledTimes(2));
    expect(mocks.getChatInsightsLogs).toHaveBeenCalledTimes(2);
  });

  it('goes back to the first page after clearing', async () => {
    const u = user();
    mocks.pruneChatLogs.mockResolvedValue({ deleted: 3 });
    await show({ logs: logs([item()], 60) });
    await u.click(screen.getByLabelText('Next page'));
    await waitFor(() => expect(lastLogsCall()).toMatchObject({ offset: 25 }));
    await u.click(clearButton());
    await u.click(confirm());
    await screen.findByText(/Cleared 3 chat entries/);
    await waitFor(() => expect(lastLogsCall()).toMatchObject({ offset: 0 }));
  });

  it('says one entry, singular, and says when nothing was old enough', async () => {
    const u = user();
    mocks.pruneChatLogs.mockResolvedValue({ deleted: 1 });
    await show();
    await u.click(clearButton());
    await u.click(confirm());
    expect(await screen.findByText('Cleared 1 chat entry older than 90 days.')).toBeTruthy();

    mocks.pruneChatLogs.mockResolvedValue({ deleted: 0 });
    await u.click(clearButton());
    await u.click(confirm());
    expect(await screen.findByText('No chat logs were older than 90 days.')).toBeTruthy();
    expect(screen.queryByText(/Cleared 1 chat entry/)).toBeNull();
  });

  it('lets the parent dismiss the result', async () => {
    const u = user();
    mocks.pruneChatLogs.mockResolvedValue({ deleted: 0 });
    await show();
    await u.click(clearButton());
    await u.click(confirm());
    await screen.findByText('No chat logs were older than 90 days.');
    await u.click(screen.getByRole('button', { name: /close notification/i }));
    expect(screen.queryByText('No chat logs were older than 90 days.')).toBeNull();
  });

  it('says it could not clear, closes the dialog, and does not read again, when the request fails', async () => {
    const u = user();
    mocks.pruneChatLogs.mockRejectedValue(new Error('boom'));
    await show();
    await u.click(clearButton());
    await u.click(confirm());
    expect(await screen.findByText('Could not clear older logs. Try again.')).toBeTruthy();
    expect(openDialog()).toBeNull();
    expect(mocks.getChatInsightsSummary).toHaveBeenCalledTimes(1);
    expect(mocks.getChatInsightsLogs).toHaveBeenCalledTimes(1);
    expect(clearButton().disabled).toBe(false);
  });

  it('sends one request however often the button is pressed while it works', async () => {
    const u = user();
    const read = deferred<{ deleted: number }>();
    mocks.pruneChatLogs.mockReturnValue(read.promise);
    await show();
    await u.click(clearButton());
    await u.click(confirm());
    expect(within(openDialog()!).getByRole('button', { name: /Clearing/ })).toBeTruthy();
    expect(clearButton().disabled).toBe(true);
    await u.click(within(openDialog()!).getByRole('button', { name: /Clearing/ }));
    expect(mocks.pruneChatLogs).toHaveBeenCalledTimes(1);
    await act(async () => read.resolve({ deleted: 2 }));
    expect(await screen.findByText('Cleared 2 chat entries older than 90 days.')).toBeTruthy();
    expect(mocks.pruneChatLogs).toHaveBeenCalledTimes(1);
  });
});
