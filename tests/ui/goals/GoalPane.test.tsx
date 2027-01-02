// Tests for the Goal pane (src/web/views/GoalPane.tsx), ADR 0041 steps 4–5.
// Rendered in happy-dom. ECharts is stubbed (the chart container is not layout-rendered).
// The planner (goalPlanner.ts) runs real, so the what-if outputs are computed, not faked.
// Tests cover: empty state, ring/status/headline with a goal, what-if panel (sliders, vault term
// select, spending reset, weekly sentence, N-days-sooner chip), the ideas list (chore, skip-reward,
// leftover, move-date; read-only), the forecast chart option, and the Carbon-guided action buttons.
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type {
  GoalForecastResponse,
  GoalPlannerInputs,
  KidGoal,
  KidGoalPayload,
  PlannerPlan,
  PlannerProjection,
} from '../../../src/web/api';
import { buildChartOption, GoalPane } from '../../../src/web/views/goals/GoalPane';

// ECharts is a lazy import that needs a real browser layout. Stub it.
vi.mock('../../../src/web/components/EChart', () => ({
  EChart: ({ ariaLabel }: { ariaLabel: string }) => <div data-testid="echart">{ariaLabel}</div>,
}));

// --- fixtures ---

const TODAY = '2026-01-05'; // a Monday

const baselinePlan: PlannerPlan = {
  savingsCents: 500,
  vaultCents: 0,
  vaultTermDays: 14,
  extraChoresPerWeek: 0,
  spendingCents: 300,
};

const plannerInputs: GoalPlannerInputs = {
  todayYmd: TODAY,
  targetCents: 10_000,
  targetDate: '2026-06-01',
  savingsCents: 2000,
  vaults: [],
  incomeCents: 1500,
  slowIncomeCents: 1000,
  choreValueCents: 200,
  activeWeeks: 6,
  baselinePlan,
  choreHeadroom: [{ title: 'Dishes', valueCents: 200, maxPerPeriod: 5 }],
  spendingBreakdown: [{ title: 'Screen time', weeklyMedianCents: 300 }],
};

/** A simple weekly series starting at savingsCents and growing $5 each week. */
function fakeSeries(start: number, weeks: number): PlannerProjection['series'] {
  return Array.from({ length: weeks + 1 }, (_, i) => ({
    day: i * 7,
    date: new Date(Date.UTC(2026, 0, 5) + i * 7 * 86_400_000).toISOString().slice(0, 10),
    countedCents: start + i * 500,
  }));
}

const baselineProjection: PlannerProjection = {
  reachedDay: 56, // 8 weeks
  projectedDate: '2026-03-02',
  series: fakeSeries(2000, 20),
  maturities: [],
  countedAtTargetCents: 10_000,
  overBudgetCents: 0,
};

const forecast: GoalForecastResponse = {
  status: 'on_track',
  confidence: 'normal',
  expected: baselineProjection,
  slow: { ...baselineProjection, projectedDate: '2026-03-09' },
  noGrowth: { ...baselineProjection, projectedDate: '2026-04-01' },
  gapCents: 0,
  weeklyNeededCents: null,
  overBudgetCents: 0,
  vaultMaturesAfterTarget: false,
};

function makeGoal(over: Partial<KidGoal> = {}): KidGoal {
  return {
    id: 1,
    kind: 'amount',
    title: 'New bike',
    targetCents: 10_000,
    targetDate: '2026-06-01',
    createdAt: 1_700_000_000,
    createdBy: 3,
    reached: false,
    readyToBuy: false,
    purchase: 'none',
    reward: null,
    ...over,
  };
}

function makePayload(over: Partial<KidGoalPayload> = {}): KidGoalPayload {
  return {
    goal: makeGoal(),
    savingsCents: 2000,
    vaultsCents: 0,
    countedCents: 2000,
    availableCents: 5000,
    recent: [],
    plannerInputs,
    forecast,
    serverNow: Math.floor(Date.now() / 1000),
    today: TODAY,
    ...over,
  };
}

function renderPane(
  payload: KidGoalPayload,
  handlers: {
    onSetGoal?: () => void;
    onCancelGoal?: () => void;
    onCompleteGoal?: () => void;
  } = {},
) {
  const onSetGoal = handlers.onSetGoal ?? vi.fn();
  const onCancelGoal = handlers.onCancelGoal ?? vi.fn();
  const onCompleteGoal = handlers.onCompleteGoal ?? vi.fn();
  render(
    <GoalPane
      data={payload}
      theme="g10"
      onSetGoal={onSetGoal}
      onCancelGoal={onCancelGoal}
      onCompleteGoal={onCompleteGoal}
    />,
  );
  return { onSetGoal, onCancelGoal, onCompleteGoal };
}

// --- tests ---

describe('GoalPane empty state', () => {
  it('shows the explainer and Set a goal button when there is no active goal', () => {
    renderPane(makePayload({ goal: null, plannerInputs: null, forecast: null }));
    expect(screen.getByText('Set a savings goal')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Set a goal' })).toBeTruthy();
    expect(screen.queryByText('Try a different plan')).toBeNull();
  });

  it('calls onSetGoal when the button is clicked', async () => {
    const u = userEvent.setup();
    const { onSetGoal } = renderPane(
      makePayload({ goal: null, plannerInputs: null, forecast: null }),
    );
    await u.click(screen.getByRole('button', { name: 'Set a goal' }));
    expect(onSetGoal).toHaveBeenCalledOnce();
  });

  it('shows past goals when present', () => {
    renderPane(
      makePayload({
        goal: null,
        plannerInputs: null,
        forecast: null,
        recent: [
          {
            id: 10,
            kind: 'amount',
            title: 'Old bike',
            targetCents: 5000,
            targetDate: '2025-06-01',
            status: 'completed',
            createdAt: 1_600_000_000,
            resolvedAt: 1_610_000_000,
          },
        ],
      }),
    );
    expect(screen.getByText('Past goals')).toBeTruthy();
    expect(screen.getByText('Old bike')).toBeTruthy();
  });
});

describe('GoalPane with an active goal', () => {
  it('shows the title, amounts and status chip', () => {
    renderPane(makePayload());
    expect(screen.getByText('New bike')).toBeTruthy();
    // Once in the status chip, once in the goal readout.
    expect(screen.getAllByText('On track').length).toBeGreaterThan(0);
    expect(screen.getByText(/\$20\.00/)).toBeTruthy(); // counted: $20
    expect(screen.getByText(/\$100\.00/)).toBeTruthy(); // target: $100
  });

  it('shows the on-track headline sentence', () => {
    renderPane(makePayload());
    expect(screen.getAllByText(/You're on track to reach it by Mar 2/).length).toBeGreaterThan(0);
  });

  it('shows the days to the goal with the date and a green On track tag', () => {
    renderPane(makePayload());
    expect(screen.getByText(/reach your goal in/)).toBeTruthy();
    const days = screen.getByTestId('goal-whatif-days');
    expect(days.textContent).toMatch(/^\d+ days?$/);
    expect(days.className).not.toContain('goal-whatif-days-off');
  });

  it('shows the days in red with an Off track tag when the plan misses the goal date', () => {
    renderPane(
      makePayload({
        plannerInputs: {
          ...plannerInputs,
          incomeCents: 1000,
          slowIncomeCents: 1000,
          baselinePlan: { ...baselinePlan, savingsCents: 100, spendingCents: 0 },
          targetDate: '2026-02-01',
        },
        goal: makeGoal({ targetDate: '2026-02-01' }),
      }),
    );
    expect(screen.getByText('Off track')).toBeTruthy();
    expect(screen.getByTestId('goal-whatif-days').className).toContain('goal-whatif-days-off');
  });

  it('shows the early-estimate note when confidence is low', () => {
    const lowForecast: GoalForecastResponse = { ...forecast, confidence: 'low' };
    renderPane(makePayload({ forecast: lowForecast }));
    expect(screen.getByText(/Early estimate/)).toBeTruthy();
  });

  it('renders the chart with an accessible label', () => {
    renderPane(makePayload());
    const chart = screen.getByTestId('echart');
    expect(chart.textContent).toMatch(/New bike.*On track/);
  });

  it('shows Behind + gap card when status is behind', () => {
    const behindForecast: GoalForecastResponse = {
      ...forecast,
      status: 'behind',
      expected: { ...baselineProjection, projectedDate: '2026-07-01', reachedDay: 180 },
      gapCents: 2000,
      weeklyNeededCents: 1500,
    };
    renderPane(makePayload({ forecast: behindForecast }));
    expect(screen.getByText('Behind')).toBeTruthy();
    expect(screen.getByText('Gap by goal date')).toBeTruthy();
    expect(screen.getAllByText('$20.00').length).toBeGreaterThan(0); // gap 2000¢
    expect(screen.getByText('Weekly pace needed')).toBeTruthy();
  });

  it('shows Celebrate! when the goal is reached', () => {
    renderPane(makePayload({ goal: makeGoal({ reached: true }) }));
    expect(screen.getByRole('button', { name: 'Celebrate!' })).toBeTruthy();
  });

  it('calls onCompleteGoal when Celebrate is clicked', async () => {
    const u = userEvent.setup();
    const { onCompleteGoal } = renderPane(makePayload({ goal: makeGoal({ reached: true }) }));
    await u.click(screen.getByRole('button', { name: 'Celebrate!' }));
    expect(onCompleteGoal).toHaveBeenCalledOnce();
  });

  it('shows Done — mark complete for a bought reward goal', () => {
    renderPane(
      makePayload({
        goal: makeGoal({ kind: 'reward', purchase: 'approved' }),
      }),
    );
    expect(screen.getByRole('button', { name: 'Done — mark complete' })).toBeTruthy();
  });

  it('shows the Edit goal button for an amount goal', () => {
    renderPane(makePayload());
    expect(screen.getByRole('button', { name: 'Edit goal' })).toBeTruthy();
  });

  it('shows Edit goal for a reward goal so its target date can be changed', () => {
    renderPane(makePayload({ goal: makeGoal({ kind: 'reward' }) }));
    expect(screen.getByRole('button', { name: 'Edit goal' })).toBeTruthy();
  });

  it('calls onCancelGoal when Cancel goal is clicked', async () => {
    const u = userEvent.setup();
    const { onCancelGoal } = renderPane(makePayload());
    await u.click(screen.getByRole('button', { name: 'Cancel goal' }));
    expect(onCancelGoal).toHaveBeenCalledOnce();
  });

  // Carbon button-group rules: one primary, and a danger tertiary only beside a primary.
  it('makes Edit goal the primary and Cancel goal a danger tertiary while the goal is open', () => {
    renderPane(makePayload());
    expect(screen.getByRole('button', { name: 'Edit goal' }).className).toContain(
      'cds--btn--primary',
    );
    expect(screen.getByRole('button', { name: 'Cancel goal' }).className).toContain(
      'cds--btn--danger--tertiary',
    );
  });

  it('gives Celebrate! the primary and steps Edit goal down to tertiary', () => {
    renderPane(makePayload({ goal: makeGoal({ reached: true }) }));
    expect(screen.getByRole('button', { name: 'Celebrate!' }).className).toContain(
      'cds--btn--primary',
    );
    expect(screen.getByRole('button', { name: 'Edit goal' }).className).toContain(
      'cds--btn--tertiary',
    );
    expect(document.querySelectorAll('.cds--btn--primary')).toHaveLength(1);
  });
});

/** Presses a key on a Carbon slider's thumb. */
async function nudgeSlider(name: string, key: string): Promise<void> {
  const thumb = screen.getByRole('slider', { name });
  thumb.focus();
  await userEvent.keyboard(key);
}

function sliderValue(name: string): number {
  return Number(screen.getByRole('slider', { name }).getAttribute('aria-valuenow'));
}

describe('GoalPane what-if panel', () => {
  it('shows the Try a different plan panel when plannerInputs are present and goal is not reached', () => {
    renderPane(makePayload());
    expect(screen.getByText('Try a different plan')).toBeTruthy();
    expect(screen.getByRole('slider', { name: 'Weekly savings' })).toBeTruthy();
    expect(screen.getByRole('slider', { name: 'Lock away each week' })).toBeTruthy();
    expect(screen.getByRole('slider', { name: 'Extra earnings in chores per week' })).toBeTruthy();
    expect(screen.getByRole('slider', { name: 'Weekly rewards spending' })).toBeTruthy();
  });

  it('starts every slider at the kid’s current plan', () => {
    renderPane(makePayload());
    expect(sliderValue('Weekly savings')).toBe(5);
    expect(sliderValue('Lock away each week')).toBe(0);
    expect(sliderValue('Extra earnings in chores per week')).toBe(0);
    expect(sliderValue('Weekly rewards spending')).toBe(3);
  });

  it('hides the chores slider when the kid has no chore value to base it on', () => {
    renderPane(makePayload({ plannerInputs: { ...plannerInputs, choreValueCents: 0 } }));
    expect(screen.queryByRole('slider', { name: 'Extra earnings in chores per week' })).toBeNull();
  });

  it('hides the Try a different plan panel when the goal is reached', () => {
    renderPane(makePayload({ goal: makeGoal({ reached: true }) }));
    expect(screen.queryByText('Try a different plan')).toBeNull();
  });

  it('hides the Try a different plan panel when plannerInputs is null', () => {
    renderPane(makePayload({ plannerInputs: null }));
    expect(screen.queryByText('Try a different plan')).toBeNull();
  });

  it('shows the baseline projected date initially', () => {
    renderPane(makePayload());
    // The what-if starts at baseline, so the date shown matches baselineProjection.projectedDate.
    expect(screen.getAllByText(/Mar 2/).length).toBeGreaterThan(0);
  });

  it('does not show the Reset button before any change', () => {
    renderPane(makePayload());
    expect(screen.queryByRole('button', { name: 'Reset' })).toBeNull();
  });

  it('moves a slider with the keyboard and shows the Reset button', async () => {
    renderPane(makePayload());
    await nudgeSlider('Weekly savings', '{ArrowRight}');
    expect(sliderValue('Weekly savings')).toBe(6);
    expect(screen.getByRole('button', { name: 'Reset' })).toBeTruthy();
  });

  it('shows the N days sooner chip after the plan is improved', async () => {
    renderPane(makePayload());
    await nudgeSlider('Weekly savings', '{ArrowRight}');
    expect(screen.getAllByText(/sooner/).length).toBeGreaterThan(0);
  });

  it('puts the vault term in a select with the Time Vault presets', async () => {
    const u = userEvent.setup();
    renderPane(makePayload());
    await nudgeSlider('Lock away each week', '{ArrowRight}');
    const select = screen.getByLabelText('Lock it away for') as HTMLSelectElement;
    expect(
      within(select)
        .getAllByRole('option')
        .map((o) => o.textContent),
    ).toEqual(['14 days (+4%)', '30 days (+10%)', '90 days (+35%)']);
    expect(select.value).toBe('14');
    await u.selectOptions(select, '90');
    expect(select.value).toBe('90');
    expect(screen.getByRole('button', { name: 'Reset' })).toBeTruthy();
  });

  it('disables the vault term while no money goes into Time Vaults', async () => {
    renderPane(makePayload());
    const select = screen.getByLabelText('Lock it away for') as HTMLSelectElement;
    expect(select.disabled).toBe(true);

    await nudgeSlider('Lock away each week', '{ArrowRight}');
    expect(select.disabled).toBe(false);

    await nudgeSlider('Lock away each week', '{ArrowLeft}');
    expect(select.disabled).toBe(true);
  });

  it('tells the kid what they spend now and resets spending to it', async () => {
    const u = userEvent.setup();
    renderPane(makePayload());
    expect(screen.getByText('You are currently spending on average $3.00 per week.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Reset to $3.00' })).toBeNull();

    await nudgeSlider('Weekly rewards spending', '{ArrowRight}');
    expect(sliderValue('Weekly rewards spending')).toBe(4);

    await u.click(screen.getByRole('button', { name: 'Reset to $3.00' }));
    expect(sliderValue('Weekly rewards spending')).toBe(3);
    expect(screen.queryByRole('button', { name: 'Reset to $3.00' })).toBeNull();
  });

  it('has a sensible message when the kid has not spent anything', () => {
    const inputs: GoalPlannerInputs = {
      ...plannerInputs,
      baselinePlan: { ...baselinePlan, spendingCents: 0 },
      spendingBreakdown: [],
    };
    renderPane(makePayload({ plannerInputs: inputs }));
    expect(screen.getByText("You haven't spent any rewards money lately.")).toBeTruthy();
  });

  it('says in words what the sliders add up to, instead of showing a bar', () => {
    renderPane(makePayload());
    expect(
      screen.getByText(
        "In a typical week you'd earn about $15.00, save $5.00, lock away $0.00 in Time Vaults and spend $3.00 on rewards. That leaves $7.00.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText('To Savings')).toBeNull();
    expect(document.querySelector('.goal-alloc-bar')).toBeNull();
  });

  it('updates the weekly sentence as a slider moves', async () => {
    renderPane(makePayload());
    await nudgeSlider('Weekly savings', '{ArrowRight}');
    expect(screen.getByText(/save \$6\.00, lock away \$0\.00 in Time Vaults/)).toBeTruthy();
    expect(screen.getByText(/That leaves \$6\.00\./)).toBeTruthy();
  });

  it('does not describe the extra-earnings slider as a count of chores at a price', () => {
    renderPane(makePayload());
    expect(screen.queryByText(/extra chores at about/)).toBeNull();
  });

  it('resets sliders to the updated baseline when data refreshes', async () => {
    const onSetGoal = vi.fn();
    const onCancelGoal = vi.fn();
    const onCompleteGoal = vi.fn();
    const { rerender } = render(
      <GoalPane
        data={makePayload()}
        theme="g100"
        onSetGoal={onSetGoal}
        onCancelGoal={onCancelGoal}
        onCompleteGoal={onCompleteGoal}
      />,
    );
    await nudgeSlider('Weekly savings', '{ArrowRight}');
    expect(sliderValue('Weekly savings')).toBe(6);
    expect(screen.getByRole('button', { name: 'Reset' })).toBeTruthy();

    // Server refresh updates baseline weekly savings to $8.00: stale what-if draft must reset.
    const refreshed = makePayload({
      plannerInputs: {
        ...plannerInputs,
        baselinePlan: { ...baselinePlan, savingsCents: 800 },
      },
    });
    rerender(
      <GoalPane
        data={refreshed}
        theme="g100"
        onSetGoal={onSetGoal}
        onCancelGoal={onCancelGoal}
        onCompleteGoal={onCompleteGoal}
      />,
    );
    expect(sliderValue('Weekly savings')).toBe(8);
    expect(screen.queryByRole('button', { name: 'Reset' })).toBeNull();
  });

  it('no longer uses buttons for the vault term', () => {
    renderPane(makePayload());
    expect(screen.queryByRole('button', { name: '14d' })).toBeNull();
  });
});

describe('GoalPane lever cards', () => {
  it('shows a chore lever card', () => {
    renderPane(makePayload());
    expect(screen.getByText(/Do 1 more "Dishes" a week/)).toBeTruthy();
  });

  it('shows a skip-reward lever card (not the goal reward)', () => {
    renderPane(makePayload());
    expect(screen.getByText(/Skip one "Screen time" a week/)).toBeTruthy();
  });

  it('says how much sooner each idea gets the kid there', () => {
    renderPane(makePayload());
    const card = screen.getByText(/Do 1 more "Dishes" a week/).closest('li')!;
    expect(card.textContent).toMatch(/\d+ days? sooner/);
  });

  it('never suggests skipping the reward the kid is saving for', () => {
    // Rename spending to match the goal title.
    const inputs: GoalPlannerInputs = {
      ...plannerInputs,
      spendingBreakdown: [{ title: 'New bike', weeklyMedianCents: 300 }],
    };
    renderPane(makePayload({ plannerInputs: inputs }));
    // The "New bike" skip lever should not appear.
    expect(screen.queryByText(/Skip one "New bike" a week/)).toBeNull();
  });

  it('is a plain list to read: nothing in it is a button, and tapping an idea changes nothing', async () => {
    const u = userEvent.setup();
    renderPane(makePayload());
    const idea = screen.getByText(/Skip one "Screen time" a week/);
    expect(idea.closest('button')).toBeNull();
    expect(idea.closest('li')).not.toBeNull();

    await u.click(idea);
    expect(sliderValue('Weekly savings')).toBe(5);
    expect(sliderValue('Weekly rewards spending')).toBe(3);
    expect(screen.queryByRole('button', { name: 'Reset' })).toBeNull();
  });

  it('measures ideas against the kid’s real plan, so the list does not move with the sliders', async () => {
    renderPane(makePayload());
    const before = screen.getByText(/Do 1 more "Dishes" a week/).closest('li')!.textContent;
    await nudgeSlider('Weekly savings', '{ArrowRight}');
    const after = screen.getByText(/Do 1 more "Dishes" a week/).closest('li')!.textContent;
    expect(after).toBe(before);
  });

  it('drops ideas that would not get the kid there any sooner', () => {
    // With nothing to skip and no chores, only the leftover idea remains.
    const inputs: GoalPlannerInputs = {
      ...plannerInputs,
      choreHeadroom: [],
      spendingBreakdown: [],
    };
    renderPane(makePayload({ plannerInputs: inputs }));
    expect(screen.queryByText(/Do 1 more/)).toBeNull();
    expect(screen.queryByText(/Skip one/)).toBeNull();
    expect(screen.getByText(/of your leftover money into Savings/)).toBeTruthy();
  });

  it('offers the move-the-date idea as text, with no "sooner" chip', () => {
    renderPane(makePayload());
    const idea = screen.getByText(/At your usual pace you'd reach it by/);
    expect(idea.closest('button')).toBeNull();
    expect(idea.closest('li')!.textContent).not.toMatch(/sooner/);
  });

  it('offers the move-the-date idea for a reward goal so its target date can be adjusted', () => {
    renderPane(makePayload({ goal: makeGoal({ kind: 'reward' }) }));
    expect(screen.getByText(/At your usual pace you'd reach it by/)).toBeTruthy();
  });

  it('shows a leftover lever when there is money left over', () => {
    // Baseline: income=1500, savings=500, vault=0, spending=300 → leftover=700
    renderPane(makePayload());
    expect(screen.getByText(/Move \$7\.00 of your leftover money into Savings/)).toBeTruthy();
  });

  it('credits a high-payout chore lever with its own payout rather than the average chore value', () => {
    // Kid saves all of their $5/week income; average chore is $1, but "Mow lawn" pays $5.
    // Under the old average-chore math, adding $5 to Savings was clamped to +$1/week by the $1
    // average income boost. Crediting the chore's own $5 payout yields a strictly larger impact.
    const inputs: GoalPlannerInputs = {
      ...plannerInputs,
      incomeCents: 500,
      slowIncomeCents: 500,
      choreValueCents: 100,
      baselinePlan: { ...baselinePlan, savingsCents: 500, spendingCents: 0 },
      choreHeadroom: [
        { title: 'Wipe table', valueCents: 100, maxPerPeriod: 7 },
        { title: 'Mow lawn', valueCents: 500, maxPerPeriod: 2 },
      ],
      spendingBreakdown: [],
    };
    renderPane(makePayload({ plannerInputs: inputs }));
    const mowCard = screen.getByText(/Do 1 more "Mow lawn" a week/).closest('li')!;
    const wipeCard = screen.getByText(/Do 1 more "Wipe table" a week/).closest('li')!;
    const parseDays = (text: string) => Number(text.match(/(\d+) days? sooner/)?.[1] ?? 0);
    expect(parseDays(mowCard.textContent ?? '')).toBeGreaterThan(
      parseDays(wipeCard.textContent ?? ''),
    );
  });

  it('hides lever cards when the goal is reached', () => {
    renderPane(makePayload({ goal: makeGoal({ reached: true }) }));
    expect(screen.queryByText('Ideas to get there faster')).toBeNull();
  });
});

describe('buildChartOption', () => {
  interface AxisLike {
    min?: number;
    max?: number;
  }
  interface SeriesLike {
    name: string;
    data: [number, number][];
  }
  const asParts = (option: ReturnType<typeof buildChartOption>) => ({
    xAxis: option.xAxis as AxisLike,
    yAxis: option.yAxis as AxisLike,
    series: option.series as SeriesLike[],
  });

  const utc = (ymd: string): number => Date.parse(`${ymd}T00:00:00Z`);

  it('runs the x axis from today to the goal date, with a little room on the right', () => {
    const { xAxis } = asParts(buildChartOption(makeGoal(), forecast, null, 'g10'));
    expect(xAxis.min).toBe(utc(TODAY));
    expect(xAxis.max).toBeGreaterThanOrEqual(utc('2026-06-01'));
    expect(xAxis.max).toBeLessThan(utc('2026-07-01'));
  });

  it('does not stretch the axis to a three-year slow-weeks run that never gets there', () => {
    const neverReaches: PlannerProjection = {
      ...baselineProjection,
      reachedDay: null,
      projectedDate: null,
      series: fakeSeries(2000, 156).map((p) => ({ ...p, countedCents: 3500 })),
    };
    const { xAxis, series } = asParts(
      buildChartOption(makeGoal(), { ...forecast, slow: neverReaches }, null, 'g10'),
    );
    expect(xAxis.max).toBeLessThan(utc('2026-07-01'));
    for (const s of series) {
      for (const [x] of s.data) expect(x).toBeLessThanOrEqual(utc('2026-06-01'));
    }
  });

  it('stretches the axis to a projected date that lands after the goal date', () => {
    const late: GoalForecastResponse = {
      ...forecast,
      status: 'behind',
      expected: {
        ...baselineProjection,
        projectedDate: '2026-09-14',
        series: fakeSeries(2000, 36),
      },
    };
    const { xAxis } = asParts(buildChartOption(makeGoal(), late, null, 'g10'));
    expect(xAxis.max).toBeGreaterThanOrEqual(utc('2026-09-14'));
  });

  it('keeps the band on the expected line’s own dates so the stacked series line up', () => {
    const { series } = asParts(buildChartOption(makeGoal(), forecast, null, 'g10'));
    const lower = series.find((s) => s.name === '_lower')!;
    const band = series.find((s) => s.name === '_band')!;
    const expected = series.find((s) => s.name === 'Expected')!;
    expect(lower.data.map(([x]) => x)).toEqual(expected.data.map(([x]) => x));
    expect(band.data.map(([x]) => x)).toEqual(expected.data.map(([x]) => x));
    // Lower plus gap rebuilds the expected line.
    lower.data.forEach(([, y], i) => {
      expect(y + band.data[i]![1]).toBeCloseTo(expected.data[i]![1], 5);
    });
  });

  it('rounds the y axis up to a tidy number that still shows the target', () => {
    const { yAxis } = asParts(
      buildChartOption(makeGoal({ targetCents: 22_700 }), forecast, null, 'g10'),
    );
    expect(yAxis.max! % 5).toBe(0);
    expect(yAxis.max).toBeGreaterThanOrEqual(227);
  });

  it('adds a what-if line only when there is a what-if', () => {
    const without = asParts(buildChartOption(makeGoal(), forecast, null, 'g10'));
    expect(without.series.some((s) => s.name === 'New plan')).toBe(false);
    const withWhatIf = asParts(buildChartOption(makeGoal(), forecast, baselineProjection, 'g10'));
    expect(withWhatIf.series.some((s) => s.name === 'New plan')).toBe(true);
    expect(withWhatIf.series.some((s) => s.name === 'Current plan')).toBe(true);
  });

  it('ends a line that reaches the goal in a dot and says the days on hover', () => {
    const reached = { ...baselineProjection, series: fakeSeries(2000, 8) };
    const option = buildChartOption(makeGoal(), { ...forecast, expected: reached }, null, 'g10');
    const expected = (option.series as { name: string; data: unknown[] }[]).find(
      (s) => s.name === 'Expected',
    )!;
    const last = expected.data[expected.data.length - 1] as {
      value: [number, number];
      symbol: string;
    };
    expect(last.symbol).toBe('circle');
    const tooltip = option.tooltip as { formatter: (params: unknown) => string };
    const html = tooltip.formatter([
      { seriesName: 'Expected', value: last.value, axisValue: last.value[0] },
    ]);
    expect(html).toContain('Goal reached in 56 days');
  });

  it('formats the tooltip date from the axis value without throwing', () => {
    const option = buildChartOption(makeGoal(), forecast, null, 'g10');
    const tooltip = option.tooltip as { formatter: (params: unknown) => string };
    const html = tooltip.formatter([
      { seriesName: 'Expected', value: [utc('2026-03-02'), 55.5], axisValue: utc('2026-03-02') },
      { seriesName: '_lower', value: [utc('2026-03-02'), 40], axisValue: utc('2026-03-02') },
    ]);
    expect(html).toContain('Mar 2, 2026');
    expect(html).toContain('Expected:</strong> $55.50');
    expect(html).not.toContain('_lower');
  });

  it('uses resolved Carbon palette colors for markLines and switches palettes between light and dark themes', () => {
    const light = buildChartOption(makeGoal(), forecast, baselineProjection, 'g10');
    const dark = buildChartOption(makeGoal(), forecast, baselineProjection, 'g100');
    const lightSeries = light.series as Array<{
      name: string;
      lineStyle?: { color?: string };
      markLine?: { lineStyle?: { color?: string } };
    }>;
    const darkSeries = dark.series as Array<{
      name: string;
      lineStyle?: { color?: string };
      markLine?: { lineStyle?: { color?: string } };
    }>;

    const lightTarget = lightSeries.find((s) => s.name === '_target');
    expect(lightTarget?.markLine?.lineStyle?.color).toMatch(/^#[0-9a-f]{6}$/i);

    const lightWhatIf = lightSeries.find((s) => s.name === 'New plan');
    const darkWhatIf = darkSeries.find((s) => s.name === 'New plan');
    expect(lightWhatIf?.lineStyle?.color).not.toBe(darkWhatIf?.lineStyle?.color);
  });

  it('shows the reward photo and One-time tag for a one-time reward goal', () => {
    renderPane(
      makePayload({
        goal: makeGoal({
          kind: 'reward',
          title: 'Nintendo Switch',
          reward: {
            id: 22,
            title: 'Nintendo Switch',
            priceCents: 30_000,
            icon: 'game-console',
            imageVersion: 999,
            oneTime: true,
            offered: true,
          },
        }),
      }),
    );
    expect(screen.getByText('One-time')).toBeTruthy();
    const img = document.querySelector('img.reward-media-img') as HTMLImageElement | null;
    expect(img?.getAttribute('src')).toBe('/api/me/rewards/22/image?v=999');
  });
});
