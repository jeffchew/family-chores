// Browser E2E test for kid savings goals (ADR 0041, spec section 5.15). Permanent.
//
// Why this exists: a goal is read from Savings and Time Vaults, shown on three screens (the kid's
// Goal pane, the kid's Home card and the parent's Insights tile) and must never move money. This
// file proves the whole loop through the real sign-in session, Worker and database: a kid sets a
// goal, the parent sees it, a sibling does not, the kid reaches it and celebrates, and a second goal
// can be cancelled. It also checks that no ledger row was written by any goal action.
// The planner numbers and every card state are covered faster by tests/goalPlanner.test.ts,
// tests/goalNudge.test.ts and tests/ui/. Spec: docs/test-plan.md, ADR 0041 step 8.
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { expectNoA11yViolations, openAs } from './helpers/app';
import { resetHousehold, updateE2eDb, type SeededUser } from './helpers/db';

/** Gives a kid spendable money the way a parent does, so the test starts from a known balance. */
async function seedBalance(
  parentContext: BrowserContext,
  baseURL: string,
  kid: SeededUser,
  amountCents: number,
): Promise<void> {
  const res = await parentContext.request.post(`/api/admin/kids/${kid.id}/adjustments`, {
    headers: { Origin: baseURL },
    data: {
      clientId: `e2e-goal-seed-${kid.id}-${amountCents}`,
      direction: 'add',
      amountCents,
      category: 'bonus',
      reason: 'Starting balance',
    },
  });
  expect(res.ok(), await res.text()).toBe(true);
}

/** Moves Spendable into Savings through the real deposit route. */
async function depositToSavings(
  kidContext: BrowserContext,
  baseURL: string,
  amountCents: number,
  clientId: string,
): Promise<void> {
  const res = await kidContext.request.post('/api/me/savings/deposit', {
    headers: { Origin: baseURL },
    data: { amountCents, clientId },
  });
  expect(res.status(), await res.text()).toBe(201);
}

/** How many rows both money ledgers hold, so the test can prove a goal wrote none. */
function ledgerCounts(): { points: number; savings: number } {
  let counts = { points: -1, savings: -1 };
  updateE2eDb((db) => {
    const points = db.prepare('SELECT COUNT(*) AS n FROM point_ledger').get() as { n: number };
    const savings = db.prepare('SELECT COUNT(*) AS n FROM savings_ledger').get() as { n: number };
    counts = { points: points.n, savings: savings.n };
  });
  return counts;
}

/** Opens a kid's top-level tab, which is "Investments (n)" when something there is ready. */
async function openKidTab(page: Page, name: 'Home' | 'Investments'): Promise<void> {
  await page.getByRole('tab', { name: new RegExp(`^${name}`) }).click();
}

/** Opens the Goal pane inside the kid's Investments tab. */
async function openGoalPane(page: Page): Promise<void> {
  await openKidTab(page, 'Investments');
  await page.getByRole('tab', { name: 'Goal', exact: true }).click();
}

test.describe('savings goals', () => {
  test('kid sets a goal, the parent sees it, the kid reaches it, and a second goal is cancelled', async ({
    browser,
    baseURL,
    viewport,
    isMobile,
    hasTouch,
  }) => {
    const url = baseURL ?? 'http://localhost:4173';
    const { parent: parentUser, kidA: kidAUser, kidB: kidBUser } = resetHousehold();
    const opts = { baseURL: url, viewport, isMobile, hasTouch };
    const parent = await openAs(browser, parentUser, opts);
    const kidA = await openAs(browser, kidAUser, opts);
    const kidB = await openAs(browser, kidBUser, opts);

    try {
      // Kid A starts with $5.00 in Savings and $15.00 to spend.
      await seedBalance(parent.context, url, kidAUser, 2000);
      await depositToSavings(kidA.context, url, 500, 'e2e-goal-deposit-1');
      await kidA.page.reload();

      // 1. With no goal, the Goal pane explains the feature and offers to set one.
      await openGoalPane(kidA.page);
      await expect(kidA.page.getByRole('heading', { name: 'Set a savings goal' })).toBeVisible();
      await expect(kidA.page.getByRole('button', { name: 'Cancel goal' })).toHaveCount(0);

      // 2. The dialog refuses an empty target, then saves a named $10.00 amount goal.
      const ledgerBefore = ledgerCounts();
      await kidA.page.getByRole('button', { name: 'Set a goal' }).click();
      const dialog = kidA.page.getByRole('dialog');
      await expect(dialog.getByRole('heading', { name: 'Set a savings goal' })).toBeVisible();
      const setButton = dialog.getByRole('button', { name: 'Set goal', exact: true });
      await expect(setButton).toBeDisabled();
      await dialog.getByLabel('Target amount').fill('10');
      await dialog.getByLabel('Goal name (optional)').fill('New bike');
      await expect(setButton).toBeEnabled();
      await expectNoA11yViolations(kidA.page, 'Set a savings goal dialog', '[role="dialog"]');
      await setButton.click();
      await expect(kidA.page.getByRole('dialog')).toHaveCount(0);

      // 3. The pane shows progress from Savings only ($5.00 of $10.00), not Spendable.
      await expect(kidA.page.locator('.goal-ring-title')).toHaveText('New bike');
      await expect(kidA.page.locator('.goal-ring-amounts')).toContainText('$5.00');
      await expect(kidA.page.locator('.goal-ring-amounts')).toContainText('of $10.00');
      await expect(kidA.page.getByRole('heading', { name: 'Try a different plan' })).toBeVisible();
      await expect(kidA.page.getByRole('button', { name: 'Celebrate!' })).toHaveCount(0);
      await expectNoA11yViolations(kidA.page, 'Goal pane');

      // 4. The goal moved no money: both ledgers and the balances are as they were.
      expect(ledgerCounts()).toEqual(ledgerBefore);
      await openKidTab(kidA.page, 'Home');
      await expect(kidA.page.locator('.kid-balance')).toContainText('15.00');

      // 5. Home shows this week's goal card.
      await expect(kidA.page.getByRole('heading', { name: /This week.s goal/ })).toBeVisible();

      // 6. The parent sees the goal read-only on Insights, with no way to change it there.
      await parent.page.reload();
      await parent.page.getByRole('button', { name: 'Insights' }).click();
      await parent.page.getByRole('tab', { name: 'Investments' }).click();
      await expect(parent.page.getByRole('heading', { name: 'Savings goals' })).toBeVisible();
      await expect(
        parent.page.getByText(`${kidAUser.displayName} · New bike`, { exact: true }),
      ).toBeVisible();
      await expect(
        parent.page.locator('.goal-insight-row').filter({ hasText: kidBUser.displayName }),
      ).toContainText('No active goal');

      // 7. Kid B has no goal and never sees Kid A's.
      await kidB.page.reload();
      await openGoalPane(kidB.page);
      await expect(kidB.page.getByRole('heading', { name: 'Set a savings goal' })).toBeVisible();
      await expect(kidB.page.getByText('New bike')).toHaveCount(0);

      // 8. Saving $5.00 more reaches the goal. Only then can the kid celebrate.
      await depositToSavings(kidA.context, url, 500, 'e2e-goal-deposit-2');
      await kidA.page.reload();
      await openGoalPane(kidA.page);
      await expect(kidA.page.locator('.goal-ring-amounts')).toContainText('$10.00');
      await kidA.page.getByRole('button', { name: 'Celebrate!' }).click();
      await expect(kidA.page.getByText('Goal completed!')).toBeVisible();

      // 9. The goal moves to Past goals, the pane is empty again, and Savings keeps the money.
      await expect(kidA.page.getByRole('heading', { name: 'Set a savings goal' })).toBeVisible();
      await expect(kidA.page.getByRole('heading', { name: 'Past goals' })).toBeVisible();
      await expect(kidA.page.getByText('Completed', { exact: true })).toBeVisible();
      await expect(kidA.page.getByText('New bike')).toBeVisible();

      // 10. A second goal can be cancelled after a confirmation, and cancelling asks first.
      await kidA.page.getByRole('button', { name: 'Set a goal' }).click();
      const second = kidA.page.getByRole('dialog');
      await second.getByRole('button', { name: '$25.00' }).click();
      await second.getByRole('button', { name: 'Set goal', exact: true }).click();
      await expect(kidA.page.getByRole('dialog')).toHaveCount(0);
      await expect(kidA.page.locator('.goal-ring-title')).toHaveText('Savings goal');
      await kidA.page.getByRole('button', { name: 'Cancel goal' }).click();
      const confirm = kidA.page.getByRole('dialog');
      await expect(
        confirm.getByRole('heading', { name: 'Cancel your savings goal?' }),
      ).toBeVisible();
      await confirm.getByRole('button', { name: 'Yes, cancel goal' }).click();
      await expect(kidA.page.getByText('Goal cancelled.')).toBeVisible();
      await expect(kidA.page.getByRole('heading', { name: 'Set a savings goal' })).toBeVisible();
      await expect(kidA.page.getByText('Cancelled', { exact: true })).toBeVisible();

      // 11. Through all of it, no goal action wrote a ledger row beyond the two real deposits.
      expect(ledgerCounts()).toEqual({
        points: ledgerBefore.points + 1, // the second $5.00 deposit leaves Spendable
        savings: ledgerBefore.savings + 1, // ...and enters Savings
      });
    } finally {
      await Promise.all([parent.context.close(), kidA.context.close(), kidB.context.close()]);
    }
  });
});
