// Tests for the goal card on Parent Insights, Investments tab (ADR 0041 step 7), in
// src/web/views/InvestmentInsights.tsx. Rendered in happy-dom with the network read replaced and
// ECharts stubbed. They protect what a parent reads for each kid: the title, the progress, the
// status chip, the projected date, the reward-left-the-shop note, the empty state for a kid with no
// goal, and that the card is read only (no buttons).
import { render, screen, within } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
  ParentGoalInsight,
  ParentGoalSummary,
  ParentInvestmentInsights,
} from '../../../src/web/api';

const mocks = vi.hoisted(() => ({ getParentInvestmentInsights: vi.fn() }));

vi.mock('../../../src/web/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../src/web/api')>()),
  getParentInvestmentInsights: mocks.getParentInvestmentInsights,
}));
vi.mock('../../../src/web/components/EChart', () => ({
  EChart: ({ ariaLabel }: { ariaLabel: string }) => <div data-testid="echart">{ariaLabel}</div>,
}));

import { ParentInvestmentInsightsTab } from '../../../src/web/views/insights/InvestmentInsights';

function summary(over: Partial<ParentGoalSummary> = {}): ParentGoalSummary {
  return {
    id: 1,
    kind: 'amount',
    title: 'New bike',
    targetCents: 20_000,
    targetDate: '2099-06-01',
    countedCents: 5000,
    savingsCents: 3000,
    vaultsCents: 2000,
    reached: false,
    status: 'on_track',
    projectedDate: '2099-05-20',
    gapCents: 0,
    confidence: 'normal',
    purchase: 'none',
    rewardOffered: null,
    ...over,
  };
}

function entry(kidId: number, kidName: string, goal: ParentGoalSummary | null): ParentGoalInsight {
  return { kidId, kidName, kidAvatarVersion: null, goal };
}

function insights(goals: ParentGoalInsight[]): ParentInvestmentInsights {
  return {
    kidId: null,
    kids: goals.map((g) => ({
      id: g.kidId,
      displayName: g.kidName,
      avatarVersion: null,
      balanceCents: 0,
      reservedCents: 0,
      savingsCents: 0,
      investingCents: 0,
    })),
    totals: {
      savingsCents: 0,
      pendingSavingsInterestCents: 0,
      totalSavingsInterestPaidCents: 0,
      investingCents: 0,
      activeCount: 0,
      readyCount: 0,
      pendingBonusCents: 0,
      pendingPayoutCents: 0,
      nextMaturityAt: null,
      totalBonusPaidCents: 0,
      redeemedCount: 0,
      cancelledCount: 0,
      followThroughPct: null,
    },
    kidSplit: [],
    byDuration: [],
    active: [],
    recentResolved: [],
    goals,
  };
}

async function showGoals(goals: ParentGoalInsight[]): Promise<HTMLElement> {
  mocks.getParentInvestmentInsights.mockResolvedValue(insights(goals));
  render(<ParentInvestmentInsightsTab theme="g10" offline={false} />);
  const heading = await screen.findByRole('heading', { name: 'Savings goals' });
  return heading.closest('.insights-chart-tile') as HTMLElement;
}

beforeEach(() => {
  mocks.getParentInvestmentInsights.mockReset();
});

describe('Parent Insights goal card', () => {
  it('shows title, progress, status and projected date for a kid with a goal', async () => {
    const tile = await showGoals([entry(1, 'Ava', summary())]);
    expect(within(tile).getByText(/Ava · New bike/)).toBeTruthy();
    expect(within(tile).getByText('$50.00 of $200.00')).toBeTruthy();
    expect(within(tile).getByText('On track')).toBeTruthy();
    expect(within(tile).getByText(/Goal date Jun 1 · At their pace: May 20/)).toBeTruthy();
  });

  it('shows a calm line for a kid with no goal', async () => {
    const tile = await showGoals([entry(2, 'Ben', null)]);
    expect(within(tile).getByText('Ben')).toBeTruthy();
    expect(within(tile).getByText('No active goal')).toBeTruthy();
    expect(within(tile).queryByRole('progressbar')).toBeNull();
  });

  it('shows the gap when behind and "not at their current pace" when no date exists', async () => {
    const tile = await showGoals([
      entry(1, 'Ava', summary({ status: 'behind', projectedDate: null, gapCents: 7500 })),
    ]);
    expect(within(tile).getByText('Behind')).toBeTruthy();
    expect(within(tile).getByText(/Not at their current pace/)).toBeTruthy();
    expect(within(tile).getByText(/\$75\.00 short by the goal date/)).toBeTruthy();
  });

  it('shows only the goal date once the goal is reached', async () => {
    const tile = await showGoals([
      entry(1, 'Ava', summary({ status: 'reached', reached: true, countedCents: 20_000 })),
    ]);
    expect(within(tile).getByText('Reached')).toBeTruthy();
    expect(within(tile).getByText('Goal date Jun 1')).toBeTruthy();
  });

  it('shows the shop state of a reward goal', async () => {
    const tile = await showGoals([
      entry(1, 'Ava', summary({ kind: 'reward', title: 'Lego set', purchase: 'pending' })),
      entry(2, 'Ben', summary({ id: 2, kind: 'reward', title: 'Skates', purchase: 'approved' })),
    ]);
    expect(within(tile).getByText('Waiting for a parent')).toBeTruthy();
    expect(within(tile).getByText('Bought')).toBeTruthy();
  });

  it('notes a reward that left the shop and an early estimate', async () => {
    const tile = await showGoals([
      entry(
        1,
        'Ava',
        summary({ kind: 'reward', title: 'Lego set', rewardOffered: false, confidence: 'low' }),
      ),
    ]);
    expect(within(tile).getByText(/has left the shop/)).toBeTruthy();
    expect(within(tile).getByText('Early estimate')).toBeTruthy();
  });

  it('is read only', async () => {
    const tile = await showGoals([entry(1, 'Ava', summary()), entry(2, 'Ben', null)]);
    expect(within(tile).queryAllByRole('button')).toHaveLength(0);
  });
});
