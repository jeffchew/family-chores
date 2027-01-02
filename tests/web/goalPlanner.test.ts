// Unit tests for the savings goal planner and its web mirror (ADR 0041 sections 2 to 4 and 8).
// Permanent.
//
// Why this exists: the forecast is the number a kid plans their savings around, so every case the
// ADR names is pinned to the cent here: a goal already met, a date in the past, no history, a plan
// the week cannot afford, a vault that pays out after the target date, the $500 interest cap, the
// 3-year horizon and a reward whose price changes. The same fixtures also run through the web
// copy, and the two files are compared as text, so the Worker and the browser cannot drift.
//
// "Today" in every fixture is Wednesday 2027-01-06, so the first Monday is day 5 (2027-01-11).
import { describe, expect, it } from 'vitest';
import * as web from '../../src/web/lib/goalPlanner';
import * as worker from '../../src/worker/domain/goalPlanner';
import webSource from '../../src/web/lib/goalPlanner.ts?raw';
import workerSource from '../../src/worker/domain/goalPlanner.ts?raw';

const {
  PLANNER_HORIZON_DAYS,
  addDaysYmd,
  classifyStatus,
  daysBetweenYmd,
  daysSooner,
  findExtraNudge,
  findWeeklyPace,
  forecastGoal,
  isRewardReadyToBuy,
  projectPlan,
} = worker;
type Input = worker.PlannerInput;
type Plan = worker.PlannerPlan;

const TODAY = '2027-01-06';

function input(overrides: Partial<Input> = {}): Input {
  return {
    todayYmd: TODAY,
    targetCents: 5000,
    targetDate: '2028-01-06',
    savingsCents: 0,
    vaults: [],
    incomeCents: 2000,
    slowIncomeCents: 2000,
    choreValueCents: 300,
    activeWeeks: 8,
    ...overrides,
  };
}

function plan(overrides: Partial<Plan> = {}): Plan {
  return {
    savingsCents: 0,
    vaultCents: 0,
    vaultTermDays: 14,
    extraChoresPerWeek: 0,
    spendingCents: 0,
    ...overrides,
  };
}

describe('date helpers', () => {
  it('shifts and counts calendar days across month ends and a leap day', () => {
    expect(addDaysYmd('2027-01-31', 1)).toBe('2027-02-01');
    expect(addDaysYmd('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDaysYmd('2028-02-28', 2)).toBe('2028-03-01');
    expect(addDaysYmd('2027-01-06', -6)).toBe('2026-12-31');
    expect(daysBetweenYmd('2027-01-06', '2027-02-08')).toBe(33);
    expect(daysBetweenYmd('2027-02-08', '2027-01-06')).toBe(-33);
    expect(daysBetweenYmd(TODAY, TODAY)).toBe(0);
  });
});

describe('a goal that is already met', () => {
  it('is reached today, with no plan to follow', () => {
    const forecast = forecastGoal(
      input({ savingsCents: 5000, vaults: [vault('2027-03-01', 1000, 1100)], targetCents: 6000 }),
      plan(),
    );
    expect(forecast.status).toBe('reached');
    expect(forecast.expected.reachedDay).toBe(0);
    expect(forecast.expected.projectedDate).toBe(TODAY);
    expect(forecast.expected.series).toEqual([{ day: 0, date: TODAY, countedCents: 6000 }]);
    expect(forecast.gapCents).toBe(0);
    expect(forecast.weeklyNeededCents).toBeNull();
  });

  it('counts a running Time Vault at its principal, not its payout', () => {
    const forecast = forecastGoal(
      input({ savingsCents: 5000, vaults: [vault('2027-03-01', 1000, 1100)], targetCents: 6001 }),
      plan(),
    );
    expect(forecast.status).not.toBe('reached');
    expect(forecast.expected.series[0]?.countedCents).toBe(6000);
  });
});

describe('a target date in the past', () => {
  it('is behind, with the whole shortfall as the gap and no weekly pace to name', () => {
    const forecast = forecastGoal(
      input({ savingsCents: 1000, targetCents: 5000, targetDate: '2027-01-01' }),
      plan({ savingsCents: 500 }),
    );
    expect(forecast.status).toBe('behind');
    expect(forecast.gapCents).toBe(4000);
    expect(forecast.weeklyNeededCents).toBeNull();
    // The plan still shows when the goal would be met, even though that date is already late.
    expect(forecast.expected.projectedDate).not.toBeNull();
  });
});

describe('no history', () => {
  it('lets Savings interest alone move the goal, and calls it an early estimate', () => {
    const forecast = forecastGoal(
      input({
        savingsCents: 1000,
        targetCents: 1200,
        incomeCents: 0,
        slowIncomeCents: 0,
        activeWeeks: 0,
      }),
      plan(),
    );
    expect(forecast.confidence).toBe('low');
    // 20 Mondays of 1% interest, floored to whole cents, checked against a plain loop.
    expect(forecast.expected.reachedDay).toBe(referenceInterestOnlyDay(1000, 1200));
    expect(forecast.expected.reachedDay).toBe(138);
  });

  it('is behind and has nothing to project when there is no money and no plan', () => {
    const forecast = forecastGoal(
      input({ targetCents: 5000, incomeCents: 0, slowIncomeCents: 0, activeWeeks: 0 }),
      plan(),
    );
    expect(forecast.expected.reachedDay).toBeNull();
    expect(forecast.expected.projectedDate).toBeNull();
    expect(forecast.status).toBe('behind');
  });

  it('is an early estimate with fewer than 4 active weeks and normal from 4', () => {
    expect(forecastGoal(input({ activeWeeks: 3 }), plan()).confidence).toBe('low');
    expect(forecastGoal(input({ activeWeeks: 4 }), plan()).confidence).toBe('normal');
  });
});

describe('a plan the week cannot afford', () => {
  it('deposits only what is earned and says how much it left out', () => {
    // Earns $5.00, spends $3.00, plans $5.00 a week: only $2.00 is affordable.
    const run = projectPlan(
      input({ targetCents: 1000, incomeCents: 500 }),
      plan({ savingsCents: 500, spendingCents: 300 }),
    );
    expect(run.overBudgetCents).toBe(300);
    // 200 (day 5), 402 (12), 606 (19), 812 (26), 1020 (33): a $2.00 deposit and 1% interest.
    expect(run.reachedDay).toBe(33);
    expect(run.projectedDate).toBe('2027-02-08');
    expect(run.series.map((p) => p.countedCents)).toEqual([0, 200, 402, 606, 812, 1020]);
    expect(run.series.map((p) => p.day)).toEqual([0, 7, 14, 21, 28, 33]);
  });

  it('puts Savings first and gives Time Vaults what is left', () => {
    // Affords $7.00 of a $5.00 Savings plus $10.00 vault plan: $5.00 to Savings, $2.00 to nothing
    // (a vault needs $5.00), so the run carries no vault.
    const run = projectPlan(
      input({ targetCents: 100_000, incomeCents: 700 }),
      plan({ savingsCents: 500, vaultCents: 1000 }),
    );
    expect(run.overBudgetCents).toBe(800);
    expect(run.maturities).toEqual([]);
    expect(run.series[1]).toEqual({ day: 7, date: '2027-01-13', countedCents: 500 });
  });

  it('never goes below zero when spending is above income', () => {
    const run = projectPlan(
      input({ targetCents: 1000, incomeCents: 100 }),
      plan({ savingsCents: 500, spendingCents: 900 }),
    );
    expect(run.overBudgetCents).toBe(500);
    expect(run.reachedDay).toBeNull();
    expect(run.series.every((p) => p.countedCents === 0)).toBe(true);
  });

  it('lets extra chores pay for the plan', () => {
    const base = plan({ savingsCents: 600 });
    const without = projectPlan(input({ incomeCents: 0, slowIncomeCents: 0 }), base);
    const withChores = projectPlan(
      input({ incomeCents: 0, slowIncomeCents: 0 }),
      plan({ savingsCents: 600, extraChoresPerWeek: 2 }),
    );
    expect(without.overBudgetCents).toBe(600);
    expect(withChores.overBudgetCents).toBe(0);
    expect(withChores.reachedDay).not.toBeNull();
  });

  it('counts spending less as money to save', () => {
    const run = projectPlan(
      input({ incomeCents: 500 }),
      plan({ savingsCents: 500, spendingCents: 0 }),
    );
    expect(run.overBudgetCents).toBe(0);
  });
});

describe('Time Vaults', () => {
  it('pays a vault that matures after the target date, and warns about it', () => {
    const forecast = forecastGoal(
      input({
        savingsCents: 500,
        targetCents: 3000,
        targetDate: '2027-03-01',
        incomeCents: 0,
        slowIncomeCents: 0,
        vaults: [vault('2027-04-01', 2000, 2700)],
      }),
      plan(),
    );
    // Principal counts all along (2500 plus interest), but the $7.00 bonus only lands on Apr 1.
    expect(forecast.expected.projectedDate).toBe('2027-04-01');
    expect(forecast.expected.reachedDay).toBe(85);
    expect(forecast.expected.maturities).toEqual([
      { date: '2027-04-01', principalCents: 2000, bonusCents: 700 },
    ]);
    expect(forecast.status).toBe('behind');
    expect(forecast.vaultMaturesAfterTarget).toBe(true);
    // Without growth the bonus never arrives, so the goal is never met.
    expect(forecast.noGrowth.reachedDay).toBeNull();
  });

  it('does not warn when every vault pays out in time', () => {
    const forecast = forecastGoal(
      input({
        targetCents: 3000,
        targetDate: '2027-04-01',
        vaults: [vault('2027-02-01', 1000, 1040)],
      }),
      plan(),
    );
    expect(forecast.vaultMaturesAfterTarget).toBe(false);
  });

  it('warns when the planned vault term runs past the target date', () => {
    const late = forecastGoal(
      input({ targetCents: 100_000, targetDate: '2027-02-01' }),
      plan({ vaultCents: 500, vaultTermDays: 90 }),
    );
    const early = forecastGoal(
      input({ targetCents: 100_000, targetDate: '2027-04-01' }),
      plan({ vaultCents: 500, vaultTermDays: 14 }),
    );
    expect(late.vaultMaturesAfterTarget).toBe(true);
    expect(early.vaultMaturesAfterTarget).toBe(false);
  });

  it('buys a vault each Monday, pays it back into Savings and drops the bonus with no growth', () => {
    const base = input({ targetCents: 3040, incomeCents: 1000, slowIncomeCents: 500 });
    const vaultPlan = plan({ vaultCents: 1000, vaultTermDays: 14 });
    const expected = projectPlan(base, vaultPlan);
    // Day 5 and 12 buy $10 vaults. Day 19 pays vault one back ($10.40), adds $0.10 interest and
    // buys a third vault: 1050 + 1000 + 1000 = 3050.
    expect(expected.reachedDay).toBe(19);
    expect(expected.series.at(-1)?.countedCents).toBe(3050);
    expect(expected.maturities).toEqual([
      { date: '2027-01-25', principalCents: 1000, bonusCents: 40 },
    ]);

    // No growth: no bonus and no interest, so the third vault gets there one week later.
    const noGrowth = projectPlan(base, vaultPlan, false);
    expect(noGrowth.reachedDay).toBe(26);

    // Slow weeks: only $5.00 a week is affordable, so the vaults are $5.00 and it takes longer.
    const slow = projectPlan(base, vaultPlan, true, 500);
    expect(slow.overBudgetCents).toBe(500);
    expect(slow.reachedDay).toBe(40);
  });

  it('never has more than 10 Time Vaults running', () => {
    const run = projectPlan(
      input({ targetCents: 1_000_000, incomeCents: 5000 }),
      plan({ vaultCents: 5000, vaultTermDays: 90 }),
    );
    const at = (day: number) => run.series.find((p) => p.day === day)?.countedCents;
    // The 10th $50 vault is bought on day 68. Nothing more is bought until one matures on day 95.
    expect(at(70)).toBe(50_000);
    expect(at(77)).toBe(50_000);
    expect(at(91)).toBe(50_000);
  });

  it('counts the vaults a kid already has toward the 10', () => {
    const nine = Array.from({ length: 9 }, () => vault('2027-12-01', 5000, 6750));
    const run = projectPlan(
      input({ targetCents: 1_000_000, incomeCents: 5000 }),
      plan({ vaultCents: 10_000, vaultTermDays: 90 }),
    );
    const withNine = projectPlan(
      input({ targetCents: 1_000_000, incomeCents: 5000, vaults: nine }),
      plan({ vaultCents: 10_000, vaultTermDays: 90 }),
    );
    // $100 a week affords only $50 (income), so one $50 vault goes in on day 5, then no more.
    expect(run.series.find((p) => p.day === 7)?.countedCents).toBe(5000);
    expect(withNine.series.find((p) => p.day === 7)?.countedCents).toBe(45_000 + 5000);
    expect(withNine.series.find((p) => p.day === 14)?.countedCents).toBe(45_000 + 5000);
  });
});

describe('Savings interest', () => {
  it('stops growing once the balance passes the $500 cap', () => {
    // $1,000.00 earns 1% of $500.00 = $5.00 a Monday: 20 Mondays add $100.00.
    const run = projectPlan(
      input({ savingsCents: 100_000, targetCents: 110_000, incomeCents: 0 }),
      plan(),
    );
    expect(run.reachedDay).toBe(5 + 19 * 7);
    expect(run.series.at(-1)?.countedCents).toBe(110_000);
  });

  it('floors interest to whole cents', () => {
    // 99 cents earns nothing: floor(99 / 100) = 0.
    const run = projectPlan(input({ savingsCents: 99, targetCents: 100, incomeCents: 0 }), plan());
    expect(run.reachedDay).toBeNull();
  });
});

describe('the 3-year horizon', () => {
  it('stops at 1,095 days and says the goal is not reached at this pace', () => {
    const forecast = forecastGoal(
      input({
        targetCents: 1_000_000,
        targetDate: addDaysYmd(TODAY, PLANNER_HORIZON_DAYS),
        incomeCents: 0,
      }),
      plan(),
    );
    expect(forecast.expected.reachedDay).toBeNull();
    expect(forecast.expected.projectedDate).toBeNull();
    expect(forecast.status).toBe('behind');
    expect(forecast.expected.series.at(-1)?.day).toBe(PLANNER_HORIZON_DAYS);
    expect(forecast.expected.series.length).toBeLessThanOrEqual(158);
  });
});

describe('reward prices', () => {
  const rewardInput = (targetCents: number, targetDate = '2028-01-06') =>
    input({ targetCents, targetDate, incomeCents: 2000 });
  const weekly = plan({ savingsCents: 1000 });

  it('moves the date when the reward price changes', () => {
    const cheap = projectPlan(rewardInput(5000), weekly);
    const dear = projectPlan(rewardInput(6000), weekly);
    // $10.00 a week plus 1% interest: $51.00 on day 33, $61.51 on day 40.
    expect(cheap.reachedDay).toBe(33);
    expect(dear.reachedDay).toBe(40);
    expect(daysSooner(dear, cheap)).toBe(7);
    expect(daysSooner(cheap, dear)).toBe(-7);
  });

  it('keeps working as a plain amount goal at the last price once the reward leaves the shop', () => {
    // The caller passes the stored price as the target. The planner only ever sees a number.
    const stored = forecastGoal(rewardInput(5000), weekly);
    expect(stored.expected.reachedDay).toBe(33);
  });

  it('has nothing to compare when a plan never reaches the goal', () => {
    const never = projectPlan(input({ incomeCents: 0 }), plan());
    const sometime = projectPlan(rewardInput(5000), weekly);
    expect(daysSooner(never, sometime)).toBeNull();
    expect(daysSooner(sometime, never)).toBeNull();
  });

  it('is ready to buy when Savings and available Spendable together cover the price', () => {
    expect(isRewardReadyToBuy(300, 700, 1000)).toBe(true);
    expect(isRewardReadyToBuy(300, 699, 1000)).toBe(false);
    expect(isRewardReadyToBuy(1000, 0, 1000)).toBe(true);
    expect(isRewardReadyToBuy(0, 1000, 1000)).toBe(true);
  });

  it('does not count money still inside a Time Vault, or a price of zero', () => {
    // The vault's money is not passed in at all: only Savings and Spendable can pay.
    expect(isRewardReadyToBuy(500, 0, 1000)).toBe(false);
    expect(isRewardReadyToBuy(0, 0, 0)).toBe(false);
    expect(isRewardReadyToBuy(-5, -5, 1)).toBe(false);
  });
});

describe('status', () => {
  const afloat = (targetDate: string) =>
    forecastGoal(input({ targetCents: 5000, targetDate }), plan({ savingsCents: 1000 }));

  it('is ahead from 7 days early, on track up to the target date, and behind after it', () => {
    // The plan reaches $50.00 on 2027-02-08.
    expect(afloat('2027-02-15').status).toBe('ahead');
    expect(afloat('2027-02-14').status).toBe('on_track');
    expect(afloat('2027-02-08').status).toBe('on_track');
    expect(afloat('2027-02-07').status).toBe('behind');
  });

  it('classifies directly', () => {
    expect(classifyStatus(5000, 5000, null, '2027-02-01')).toBe('reached');
    expect(classifyStatus(0, 5000, null, '2027-02-01')).toBe('behind');
    expect(classifyStatus(0, 5000, '2027-01-25', '2027-02-01')).toBe('ahead');
    expect(classifyStatus(0, 5000, '2027-01-26', '2027-02-01')).toBe('on_track');
    expect(classifyStatus(0, 5000, '2027-02-02', '2027-02-01')).toBe('behind');
  });

  it('reports the gap on the target date and a weekly pace that closes it', () => {
    const forecast = afloat('2027-02-07');
    expect(forecast.status).toBe('behind');
    // On Feb 7: 1000, 2010, 3030, 4060 after four Mondays.
    expect(forecast.gapCents).toBe(5000 - 4060);
    const needed = forecast.weeklyNeededCents;
    expect(needed).not.toBeNull();
    expect(needed! % 100).toBe(0);
    expect(needed!).toBeGreaterThan(1000);
  });

  it('gives no gap or pace when the goal is not behind', () => {
    const forecast = afloat('2027-02-15');
    expect(forecast.gapCents).toBe(0);
    expect(forecast.weeklyNeededCents).toBeNull();
  });
});

describe('weekly pace', () => {
  const rich = { incomeCents: 1_000_000, slowIncomeCents: 1_000_000 };

  it('is the smallest whole-dollar deposit that reaches the target in time', () => {
    const base = input({ targetCents: 5000, targetDate: '2027-02-07', ...rich });
    const needed = findWeeklyPace(base)!;
    expect(needed % 100).toBe(0);
    const reachesWith = (cents: number) =>
      projectPlan(base, plan({ savingsCents: cents })).countedAtTargetCents >= 5000;
    expect(reachesWith(needed)).toBe(true);
    expect(reachesWith(needed - 100)).toBe(false);
  });

  it('counts a Time Vault the kid already has', () => {
    const noVault = findWeeklyPace(input({ targetCents: 5000, targetDate: '2027-03-01' }))!;
    const withVault = findWeeklyPace(
      input({
        targetCents: 5000,
        targetDate: '2027-03-01',
        vaults: [vault('2027-02-01', 2000, 2700)],
      }),
    )!;
    expect(withVault).toBeLessThan(noVault);
  });

  it('is 0 when interest alone gets there in time', () => {
    expect(
      findWeeklyPace(input({ savingsCents: 4900, targetCents: 5000, targetDate: '2027-06-01' })),
    ).toBe(0);
  });

  it('is 0 when the goal is already met', () => {
    expect(findWeeklyPace(input({ savingsCents: 5000 }))).toBe(0);
  });

  it('is null when the target date comes before the next Monday', () => {
    expect(findWeeklyPace(input({ targetDate: '2027-01-08' }))).toBeNull();
    expect(findWeeklyPace(input({ targetDate: TODAY }))).toBeNull();
    expect(findWeeklyPace(input({ targetDate: '2026-12-01' }))).toBeNull();
  });

  it('is exactly the first Monday deposit when the date is the day after it', () => {
    // Target $50.00 by Monday Jan 11: one deposit of $50.00.
    expect(findWeeklyPace(input({ targetCents: 5000, targetDate: '2027-01-11' }))).toBe(5000);
  });

  it('rounds up to a whole dollar, never down', () => {
    // $50.01 needs a $51 deposit by the first Monday.
    expect(findWeeklyPace(input({ targetCents: 5001, targetDate: '2027-01-11' }))).toBe(5100);
  });
});

describe('slow weeks and no growth', () => {
  it('shows the same line when even slow weeks afford the plan', () => {
    const forecast = forecastGoal(
      input({ incomeCents: 2000, slowIncomeCents: 1500 }),
      plan({ savingsCents: 1000 }),
    );
    expect(forecast.slow).toEqual(forecast.expected);
  });

  it('is later when slow weeks cannot afford the plan', () => {
    const forecast = forecastGoal(
      input({ incomeCents: 2000, slowIncomeCents: 500 }),
      plan({ savingsCents: 1000 }),
    );
    expect(forecast.slow.reachedDay!).toBeGreaterThan(forecast.expected.reachedDay!);
    expect(forecast.slow.overBudgetCents).toBe(500);
    expect(forecast.overBudgetCents).toBe(0);
  });

  it('never makes slow weeks faster than the expected case', () => {
    const forecast = forecastGoal(
      input({ incomeCents: 500, slowIncomeCents: 2000 }),
      plan({ savingsCents: 1000 }),
    );
    expect(forecast.slow).toEqual(forecast.expected);
  });

  it('leaves out interest when growth is off', () => {
    const forecast = forecastGoal(
      input({ savingsCents: 1000, targetCents: 1100, incomeCents: 0, slowIncomeCents: 0 }),
      plan(),
    );
    expect(forecast.expected.reachedDay).not.toBeNull();
    expect(forecast.noGrowth.reachedDay).toBeNull();
  });
});

describe('inputs', () => {
  it('gives the same answer every time and never changes its input', () => {
    const frozen = Object.freeze(
      input({ savingsCents: 700, vaults: Object.freeze([vault('2027-02-01', 1000, 1040)]) }),
    );
    const frozenPlan = Object.freeze(plan({ savingsCents: 400, vaultCents: 500 }));
    const first = forecastGoal(frozen, frozenPlan);
    expect(forecastGoal(frozen, frozenPlan)).toEqual(first);
  });

  it('treats negative and non-finite amounts as zero', () => {
    const run = projectPlan(
      input({ savingsCents: -50, incomeCents: Number.NaN, targetCents: 100 }),
      plan({ savingsCents: Number.POSITIVE_INFINITY, spendingCents: -1 }),
    );
    expect(run.series[0]?.countedCents).toBe(0);
    expect(run.overBudgetCents).toBe(0);
  });

  it('ignores a vault term it does not know', () => {
    const run = projectPlan(
      input({ targetCents: 100_000 }),
      plan({ vaultCents: 1000, vaultTermDays: 45 as unknown as 14 }),
    );
    expect(run.series[1]?.countedCents).toBe(0);
  });
});

describe('extra nudge', () => {
  // $50 by 2027-06-01 from $10 needs $2 a week. One more $2 now reaches it a Monday sooner.
  const base = input({ targetCents: 5000, targetDate: '2027-06-01', savingsCents: 1000 });

  it('finds the smallest extra deposit that moves the date by at least a day', () => {
    expect(findWeeklyPace(base)).toBe(200);
    // $1 does not move it, $2 reaches it a whole Monday sooner and earns 48 cents by the date.
    expect(findExtraNudge(base, 200, 10_000)).toEqual({
      cents: 200,
      daysSooner: 7,
      interestCents: 48,
    });
  });

  it('never offers more than half of what the kid has to spend', () => {
    // Half of $3.99 is $1.99, so only $1 may be tried, and $1 does not help.
    expect(findExtraNudge(base, 200, 399)).toBeNull();
    // Half of $4.00 is $2.00, which is allowed.
    expect(findExtraNudge(base, 200, 400)?.cents).toBe(200);
  });

  it('offers nothing when the kid has under $1 to spend or $1 is more than half of it', () => {
    expect(findExtraNudge(base, 200, 0)).toBeNull();
    expect(findExtraNudge(base, 200, 99)).toBeNull();
    expect(findExtraNudge(base, 200, 199)).toBeNull();
  });

  it('is null when no extra moves the date by a whole day', () => {
    // $200 by 2027-06-01 from $30 needs $8 a week, and $1, $2 or $5 more does not change the Monday.
    const big = input({ targetCents: 20_000, targetDate: '2027-06-01', savingsCents: 3000 });
    expect(findWeeklyPace(big)).toBe(800);
    expect(findExtraNudge(big, 800, 100_000)).toBeNull();
  });

  it('is null when the plan never reaches the goal, and never invents a benefit', () => {
    expect(findExtraNudge(input({ targetDate: '2027-01-08' }), 0, 100_000)).toBeNull();
    expect(findExtraNudge(input({ targetDate: '2026-12-01' }), 500, 100_000)).toBeNull();
  });

  it('gives the same answer in the web copy', () => {
    for (const available of [0, 199, 399, 400, 10_000]) {
      expect(web.findExtraNudge(base, 200, available)).toEqual(
        worker.findExtraNudge(base, 200, available),
      );
    }
    expect(web.EXTRA_NUDGE_CENTS).toEqual(worker.EXTRA_NUDGE_CENTS);
  });
});

describe('the web copy', () => {
  const fixtures: { input: Input; plan: Plan }[] = [
    { input: input(), plan: plan({ savingsCents: 1000 }) },
    {
      input: input({ targetCents: 3040, incomeCents: 1000, slowIncomeCents: 500 }),
      plan: plan({ vaultCents: 1000 }),
    },
    {
      input: input({
        savingsCents: 500,
        targetCents: 3000,
        targetDate: '2027-03-01',
        incomeCents: 0,
        slowIncomeCents: 0,
        vaults: [vault('2027-04-01', 2000, 2700)],
      }),
      plan: plan(),
    },
    {
      input: input({ savingsCents: 100_000, targetCents: 110_000, incomeCents: 0 }),
      plan: plan(),
    },
    {
      input: input({ targetCents: 1_000_000, incomeCents: 5000, activeWeeks: 2 }),
      plan: plan({ vaultCents: 5000, vaultTermDays: 90, savingsCents: 300, extraChoresPerWeek: 3 }),
    },
    {
      input: input({ targetDate: '2026-12-01', savingsCents: 20 }),
      plan: plan({ savingsCents: 75 }),
    },
    { input: input({ savingsCents: 9000 }), plan: plan() },
  ];

  it('gives the same forecast, pace and projections as the Worker copy', () => {
    for (const fixture of fixtures) {
      expect(web.forecastGoal(fixture.input, fixture.plan)).toEqual(
        worker.forecastGoal(fixture.input, fixture.plan),
      );
      expect(web.findWeeklyPace(fixture.input)).toBe(worker.findWeeklyPace(fixture.input));
      expect(web.projectPlan(fixture.input, fixture.plan, false, 100)).toEqual(
        worker.projectPlan(fixture.input, fixture.plan, false, 100),
      );
    }
  });

  it('shares the same constants, date helpers and small functions', () => {
    expect(web.PLANNER_HORIZON_DAYS).toBe(worker.PLANNER_HORIZON_DAYS);
    expect(web.LOW_CONFIDENCE_WEEKS).toBe(worker.LOW_CONFIDENCE_WEEKS);
    expect(web.AHEAD_DAYS).toBe(worker.AHEAD_DAYS);
    expect(web.addDaysYmd('2028-02-28', 1)).toBe(worker.addDaysYmd('2028-02-28', 1));
    expect(web.daysBetweenYmd(TODAY, '2027-02-08')).toBe(33);
    expect(web.isRewardReadyToBuy(300, 700, 1000)).toBe(true);
    expect(web.classifyStatus(0, 5000, '2027-01-26', '2027-02-01')).toBe('on_track');
  });

  it('is the same code as the Worker copy, below the opening comment', () => {
    const code = (source: string) => source.slice(source.indexOf('import {'));
    expect(code(webSource)).toBe(code(workerSource));
    expect(code(webSource).length).toBeGreaterThan(1000);
  });
});

function vault(
  maturesOn: string,
  principalCents: number,
  payoutCents: number,
): worker.PlannerVault {
  return { maturesOn, principalCents, payoutCents };
}

/** A plain loop for Savings interest alone, to cross-check the planner's run. */
function referenceInterestOnlyDay(start: number, target: number): number {
  let savings = start;
  // Today is a Wednesday, so Mondays are days 5, 12, 19 ...
  for (let day = 5; day <= PLANNER_HORIZON_DAYS; day += 7) {
    savings += Math.floor(Math.min(savings, 50_000) / 100);
    if (savings >= target) return day;
  }
  throw new Error('never reached');
}
