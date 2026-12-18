// Multi-context household flow tests (one parent + two kids). Permanent.
//
// Why it exists: docs/architecture.md section 9 calls for simultaneous parent + two kid browser
// contexts to prove real end-to-end chore creation, kid submission, sibling isolation (ADR 0003),
// parent approval, reward purchases, and full-fidelity "View as kid" preview (ADR 0022).
import { expect, test } from '@playwright/test';
import { navigateParent, openAs, openProfileMenu } from './helpers/app';
import { resetHousehold } from './helpers/db';

test.describe('multi-context parent and two-kid flows', () => {
  test('chore approval, reward purchase, sibling isolation, and View as kid', async ({
    browser,
    baseURL,
    viewport,
    isMobile,
    hasTouch,
  }) => {
    const url = baseURL ?? 'http://localhost:4173';
    const { parent: parentUser, kidA: kidAUser, kidB: kidBUser } = resetHousehold();

    // Open three completely isolated browser contexts simultaneously (separate cookies & storage).
    const ctxOpts = { baseURL: url, viewport, isMobile, hasTouch };
    const parent = await openAs(browser, parentUser, ctxOpts);
    const kidA = await openAs(browser, kidAUser, ctxOpts);
    const kidB = await openAs(browser, kidBUser, ctxOpts);

    try {
      // 1. Parent creates a daily chore assigned ONLY to Kid A (Sam Kid).
      await navigateParent(parent.page, 'Manage chores');
      await expect(parent.page.getByRole('heading', { name: 'Chores', level: 1 })).toBeVisible();
      await parent.page.getByRole('button', { name: 'Add chore' }).click();

      const chorePanel = parent.page.getByRole('complementary');
      await chorePanel.getByLabel('Name').fill('Feed the dog');
      await chorePanel.getByRole('button', { name: 'Household' }).click();
      await chorePanel.getByRole('button', { name: '$2.00' }).click();
      await chorePanel.getByRole('button', { name: kidAUser.displayName }).click();
      await chorePanel.getByRole('button', { name: 'Save' }).click();
      // Exact match avoids colliding with the Edit IconButton tooltip ("Edit Feed the dog").
      await expect(parent.page.getByText('Feed the dog', { exact: true })).toBeVisible();
      await expect(parent.page.getByText('Household', { exact: true })).toBeVisible();

      // 2. Kid A sees the chore on Chores and sends it with a note.
      await kidA.page.getByRole('tab', { name: 'Chores' }).click();
      await expect(kidA.page.getByText('Feed the dog', { exact: true })).toBeVisible();
      await kidA.page.getByRole('button', { name: 'I did it' }).click();

      const sendDialog = kidA.page.getByRole('dialog');
      await sendDialog.getByLabel('Add a note (optional)').fill('Filled the water bowl too');
      await sendDialog.getByRole('button', { name: 'Send', exact: true }).click();

      // Chore moves from Available to Pending on Kid A's screen.
      await kidA.page.getByRole('tab', { name: 'Pending' }).click();
      await expect(kidA.page.getByText('Feed the dog', { exact: true })).toBeVisible();
      await expect(kidA.page.getByText('Awaiting approval', { exact: true })).toBeVisible();

      // 3. Sibling isolation (ADR 0003): Kid B must NOT see Kid A's chore.
      await kidB.page.getByRole('tab', { name: 'Chores' }).click();
      await expect(kidB.page.getByText('No chores right now. Check back later.')).toBeVisible();
      await expect(kidB.page.getByText('Feed the dog', { exact: true })).toHaveCount(0);

      // 4. Parent goes to Home, switches to Kid A if needed, sees the note, and approves.
      await navigateParent(parent.page, 'Home');
      await parent.page.getByRole('tab', { name: kidAUser.displayName }).click();
      await expect(parent.page.getByText('Feed the dog', { exact: true })).toBeVisible();
      await expect(parent.page.getByText('Filled the water bowl too')).toBeVisible();
      await parent.page.getByRole('button', { name: 'Approve' }).click();
      await expect(
        parent.page.getByText(`Nothing waiting for ${kidAUser.displayName}.`),
      ).toBeVisible();

      // 5. Kid A's Home reflects the $2.00 balance and Approved card; Kid B stays at $0.00.
      await kidA.page.getByRole('tab', { name: 'Home' }).click();
      await expect(kidA.page.locator('.kid-balance')).toContainText('2.00');
      await expect(kidA.page.getByText('Feed the dog', { exact: true })).toBeVisible();
      await expect(kidA.page.getByText('Approved', { exact: true })).toBeVisible();

      await kidB.page.getByRole('tab', { name: 'Home' }).click();
      await expect(kidB.page.locator('.kid-balance')).toContainText('0.00');
      await expect(kidB.page.getByText('Feed the dog', { exact: true })).toHaveCount(0);

      // 6. Parent adds a $1.50 reward for Kid A only.
      await navigateParent(parent.page, 'Manage rewards');
      await expect(parent.page.getByRole('heading', { name: 'Rewards', level: 1 })).toBeVisible();
      await parent.page.getByRole('button', { name: 'Add reward' }).click();

      const rewardPanel = parent.page.getByRole('complementary');
      await rewardPanel.getByLabel('Name').fill('Extra screen time');
      await rewardPanel.getByLabel('Custom price in dollars').fill('1.50');
      await rewardPanel.getByRole('button', { name: kidAUser.displayName }).click();
      await rewardPanel.getByRole('button', { name: 'Save' }).click();
      await expect(parent.page.getByText('Extra screen time', { exact: true })).toBeVisible();

      // 7. Kid A requests the reward; Kid B does not see it.
      await kidA.page.getByRole('tab', { name: 'Rewards' }).click();
      await expect(kidA.page.getByText('Extra screen time', { exact: true })).toBeVisible();
      await kidA.page.getByRole('button', { name: 'Buy' }).click();
      await kidA.page.getByRole('dialog').getByRole('button', { name: 'Send request' }).click();
      await kidA.page.getByRole('tab', { name: 'Pending' }).click();
      await expect(kidA.page.getByText('Extra screen time', { exact: true })).toBeVisible();

      await kidB.page.getByRole('tab', { name: 'Rewards' }).click();
      await expect(kidB.page.getByText('No rewards yet. Check back later.')).toBeVisible();

      // 8. Parent approves the reward request on Home; Kid A's balance drops to $0.50.
      await navigateParent(parent.page, 'Home');
      await parent.page.getByRole('tab', { name: kidAUser.displayName }).click();
      await expect(parent.page.getByText('Extra screen time', { exact: true })).toBeVisible();
      await parent.page.getByRole('button', { name: 'Approve' }).click();
      await expect(parent.page.locator('.kid-balance')).toContainText('0.50');

      await kidA.page.getByRole('tab', { name: 'Home' }).click();
      await expect(kidA.page.locator('.kid-balance')).toContainText('0.50');
      await expect(kidA.page.getByText('Extra screen time', { exact: true })).toBeVisible();

      // 9. Insights: Parent sees $2.00 earned / $1.50 spent; Kid A sees 1-day streak & 25% savings;
      //    Kid B sees 0-day streak & $0.00 (strict sibling isolation, ADR 0031).
      await parent.page.getByRole('button', { name: 'Insights' }).click();
      await expect(parent.page.getByRole('heading', { name: 'Insights', level: 1 })).toBeVisible();
      await expect(parent.page.locator('.insights-kpi-grid')).toContainText('$2.00');
      await expect(parent.page.locator('.insights-kpi-grid')).toContainText('$1.50');
      const topChoresTile = parent.page
        .locator('.insights-chart-tile')
        .filter({ has: parent.page.getByRole('heading', { name: 'Top chores' }) });
      await expect(topChoresTile.locator('.insights-chart')).toHaveAttribute(
        'aria-label',
        /named Earned.*Feed the dog is 2/,
      );
      await topChoresTile.getByRole('tab', { name: 'Completions' }).click();
      await expect(topChoresTile.locator('.insights-chart')).toHaveAttribute(
        'aria-label',
        /named Completions.*Feed the dog is 1/,
      );
      const spendingTile = parent.page
        .locator('.insights-chart-tile')
        .filter({ has: parent.page.getByRole('heading', { name: 'Rewards & spending' }) });
      await expect(spendingTile.locator('.insights-chart')).toHaveAttribute(
        'aria-label',
        /named Spent.*Extra screen time is 1\.5/,
      );
      await spendingTile.getByRole('tab', { name: 'Count' }).click();
      await expect(spendingTile.locator('.insights-chart')).toHaveAttribute(
        'aria-label',
        /named Count.*Extra screen time is 1/,
      );
      await parent.page.getByRole('button', { name: 'Insights' }).click();

      await kidA.page.getByRole('button', { name: 'Insights' }).click();
      await expect(kidA.page.getByRole('heading', { name: 'My progress', level: 1 })).toBeVisible();
      await expect(kidA.page.locator('.insights-motivation-grid')).toContainText('1 day');
      await expect(kidA.page.locator('.insights-motivation-grid')).toContainText('25%');
      const kidTopChoresTile = kidA.page
        .locator('.insights-chart-tile')
        .filter({ has: kidA.page.getByRole('heading', { name: 'My top chores' }) });
      await expect(kidTopChoresTile.locator('.insights-chart')).toHaveAttribute(
        'aria-label',
        /named Earned.*Feed the dog is 2/,
      );
      await kidTopChoresTile.getByRole('tab', { name: 'Completions' }).click();
      await expect(kidTopChoresTile.locator('.insights-chart')).toHaveAttribute(
        'aria-label',
        /named Completions.*Feed the dog is 1/,
      );
      const kidSpendingTile = kidA.page
        .locator('.insights-chart-tile')
        .filter({ has: kidA.page.getByRole('heading', { name: 'What I spent on' }) });
      await expect(kidSpendingTile.locator('.insights-chart')).toHaveAttribute(
        'aria-label',
        /named Spent.*Extra screen time is 1\.5/,
      );
      await kidSpendingTile.getByRole('tab', { name: 'Count' }).click();
      await expect(kidSpendingTile.locator('.insights-chart')).toHaveAttribute(
        'aria-label',
        /named Count.*Extra screen time is 1/,
      );
      await kidA.page.getByRole('button', { name: 'Back' }).click();

      await kidB.page.getByRole('button', { name: 'Insights' }).click();
      await expect(kidB.page.locator('.insights-motivation-grid')).toContainText('0 days');
      await expect(kidB.page.locator('.insights-motivation-grid')).toContainText('$0.00');
      await kidB.page.getByRole('button', { name: 'Back' }).click();

      // 10. Parent "View as kid" preview shows Kid A's exact state + My progress, and exits cleanly.
      await openProfileMenu(parent.page);
      await parent.page.getByRole('button', { name: `View as ${kidAUser.displayName}` }).click();
      await expect(parent.page.getByText(`Viewing as ${kidAUser.displayName}`)).toBeVisible();
      await expect(parent.page.locator('.kid-balance')).toContainText('0.50');
      await parent.page.getByRole('button', { name: 'Insights' }).click();
      await expect(parent.page.getByText(`Viewing as ${kidAUser.displayName}`)).toBeVisible();
      await expect(
        parent.page.getByRole('heading', { name: 'My progress', level: 1 }),
      ).toBeVisible();
      await parent.page.getByRole('button', { name: 'Exit' }).click();
      await expect(parent.page.getByRole('heading', { name: 'Home', level: 1 })).toBeVisible();
    } finally {
      await Promise.all([parent.context.close(), kidA.context.close(), kidB.context.close()]);
    }
  });

  test('flags duplicate and repeat same-day chore submissions on parent review', async ({
    browser,
    baseURL,
    viewport,
    isMobile,
    hasTouch,
  }) => {
    const url = baseURL ?? 'http://localhost:4173';
    const { parent: parentUser, kidA: kidAUser } = resetHousehold();

    const ctxOpts = { baseURL: url, viewport, isMobile, hasTouch };
    const parent = await openAs(browser, parentUser, ctxOpts);
    const kidA = await openAs(browser, kidAUser, ctxOpts);

    try {
      // 1. Parent creates a multi-completion chore ("Organize shoes", 5/day) and a normal chore ("Make bed", 1/day).
      await navigateParent(parent.page, 'Manage chores');
      await parent.page.getByRole('button', { name: 'Add chore' }).click();
      let panel = parent.page.getByRole('complementary');
      await panel.getByLabel('Name').fill('Organize shoes');
      await panel.locator('#chore-cap').fill('5');
      await panel.getByRole('button', { name: '$0.25' }).click();
      await panel.getByRole('button', { name: kidAUser.displayName }).click();
      await panel.getByRole('button', { name: 'Save' }).click();
      await expect(parent.page.getByText('Organize shoes', { exact: true })).toBeVisible();

      await parent.page.getByRole('button', { name: 'Add chore' }).click();
      panel = parent.page.getByRole('complementary');
      await panel.getByLabel('Name').fill('Make bed');
      await panel.getByRole('button', { name: '$0.50' }).click();
      await panel.getByRole('button', { name: kidAUser.displayName }).click();
      await panel.getByRole('button', { name: 'Save' }).click();
      await expect(parent.page.getByText('Make bed', { exact: true })).toBeVisible();

      // 2. Kid A submits "Make bed" once and "Organize shoes" twice on the same day.
      await kidA.page.getByRole('tab', { name: 'Chores' }).click();
      await expect(kidA.page.getByText('Organize shoes', { exact: true })).toBeVisible();

      const bedCard = kidA.page.locator('.cds--card', { hasText: 'Make bed' });
      await bedCard.getByRole('button', { name: 'I did it' }).click();
      await kidA.page
        .getByRole('dialog')
        .getByRole('button', { name: 'Send', exact: true })
        .click();
      await expect(kidA.page.getByRole('dialog')).toHaveCount(0);

      const shoesCard = kidA.page.locator('.cds--card', { hasText: 'Organize shoes' });
      await shoesCard.getByRole('button', { name: 'I did it' }).click();
      await kidA.page
        .getByRole('dialog')
        .getByRole('button', { name: 'Send', exact: true })
        .click();
      await expect(kidA.page.getByRole('dialog')).toHaveCount(0);

      await shoesCard.getByRole('button', { name: 'I did it' }).click();
      await kidA.page
        .getByRole('dialog')
        .getByRole('button', { name: 'Send', exact: true })
        .click();
      await expect(kidA.page.getByRole('dialog')).toHaveCount(0);

      // 3. Parent opens Home: sees the duplicate summary banner, both Organize shoes cards flagged,
      //    and can filter down to just Flagged (2) to hide Make bed.
      await navigateParent(parent.page, 'Home');
      await parent.page.getByRole('tab', { name: kidAUser.displayName }).click();
      await expect(parent.page.getByText('1 chore submitted more than once')).toBeVisible();
      await expect(parent.page.getByText('Duplicate · 1 of 2')).toBeVisible();
      await expect(parent.page.getByText('Duplicate · 2 of 2')).toBeVisible();
      await expect(parent.page.getByText('Make bed', { exact: true })).toBeVisible();

      await parent.page.getByRole('tab', { name: 'Flagged (2)' }).click();
      await expect(parent.page.getByText('Make bed', { exact: true })).toHaveCount(0);
      await expect(parent.page.locator('.card-flagged-duplicate')).toHaveCount(2);

      // 4. Approving one duplicate keeps the remaining one flagged as already approved today.
      await parent.page
        .locator('.card-flagged-duplicate')
        .first()
        .getByRole('button', { name: 'Approve' })
        .click();
      await expect(parent.page.getByText('Possible duplicate · 2 of 2')).toBeVisible();
      await expect(parent.page.getByText(/Already approved 1× for this day/)).toBeVisible();

      // 5. Rejecting the second duplicate clears the warning banner and restores the remaining Make bed card.
      await parent.page
        .locator('.card-flagged-duplicate')
        .first()
        .getByRole('button', { name: 'Reject' })
        .click();
      await parent.page
        .getByRole('dialog')
        .getByRole('button', { name: 'Reject', exact: true })
        .click();
      await expect(parent.page.getByText('1 chore submitted more than once')).toHaveCount(0);
      await expect(parent.page.getByText('Make bed', { exact: true })).toBeVisible();
    } finally {
      await Promise.all([parent.context.close(), kidA.context.close()]);
    }
  });

  test('supports different chore amounts per kid and defaults to equal amounts', async ({
    browser,
    baseURL,
    viewport,
    isMobile,
    hasTouch,
  }) => {
    const url = baseURL ?? 'http://localhost:4173';
    const { parent: parentUser, kidA: kidAUser, kidB: kidBUser } = resetHousehold();

    const ctxOpts = { baseURL: url, viewport, isMobile, hasTouch };
    const parent = await openAs(browser, parentUser, ctxOpts);
    const kidA = await openAs(browser, kidAUser, ctxOpts);
    const kidB = await openAs(browser, kidBUser, ctxOpts);

    try {
      // 1. Parent creates a shared chore with different amounts for Kid A ($2.00) and Kid B ($0.75).
      await navigateParent(parent.page, 'Manage chores');
      await parent.page.getByRole('button', { name: 'Add chore' }).click();

      const panel = parent.page.getByRole('complementary');
      await panel.getByLabel('Name').fill('Mow the lawn');
      await panel.getByRole('button', { name: kidAUser.displayName }).click();
      await panel.getByRole('button', { name: kidBUser.displayName }).click();
      await panel.getByLabel('Custom value in dollars').fill('1.00');
      await panel.getByText('Different amount per kid').click();

      await panel.getByLabel(`${kidAUser.displayName}'s value in dollars`).fill('2.00');
      await panel.getByLabel(`${kidBUser.displayName}'s value in dollars`).fill('0.75');
      await panel.getByRole('button', { name: 'Save' }).click();

      // Manage chores card shows each kid's amount.
      await expect(parent.page.getByText('Mow the lawn', { exact: true })).toBeVisible();
      await expect(parent.page.getByText(`${kidAUser.displayName} · $2.00`)).toBeVisible();
      await expect(parent.page.getByText(`${kidBUser.displayName} · $0.75`)).toBeVisible();

      // 2. Each kid sees only their own amount and submits the chore.
      await kidA.page.getByRole('tab', { name: 'Chores' }).click();
      await expect(kidA.page.getByText('Mow the lawn', { exact: true })).toBeVisible();
      await expect(kidA.page.locator('.chore-price')).toHaveText('$2.00');
      await kidA.page.getByRole('button', { name: 'I did it' }).click();
      await kidA.page
        .getByRole('dialog')
        .getByRole('button', { name: 'Send', exact: true })
        .click();

      await kidB.page.getByRole('tab', { name: 'Chores' }).click();
      await expect(kidB.page.getByText('Mow the lawn', { exact: true })).toBeVisible();
      await expect(kidB.page.locator('.chore-price')).toHaveText('$0.75');
      await kidB.page.getByRole('button', { name: 'I did it' }).click();
      await kidB.page
        .getByRole('dialog')
        .getByRole('button', { name: 'Send', exact: true })
        .click();

      // 3. Parent approves both on Home and each kid's balance reflects their own amount.
      await navigateParent(parent.page, 'Home');
      await parent.page.getByRole('tab', { name: kidAUser.displayName }).click();
      await expect(parent.page.getByText('Mow the lawn', { exact: true })).toBeVisible();
      await expect(parent.page.locator('.chore-price')).toContainText('$2.00');
      await parent.page.getByRole('button', { name: 'Approve' }).click();
      await expect(parent.page.locator('.kid-balance')).toContainText('2.00');

      await parent.page.getByRole('tab', { name: kidBUser.displayName }).click();
      await expect(parent.page.getByText('Mow the lawn', { exact: true })).toBeVisible();
      await expect(parent.page.locator('.chore-price')).toContainText('$0.75');
      await parent.page.getByRole('button', { name: 'Approve' }).click();
      await expect(parent.page.locator('.kid-balance')).toContainText('0.75');

      // 4. Parent edits the chore back to equal amounts ($1.00) and the card returns to a single tag.
      await navigateParent(parent.page, 'Manage chores');
      await parent.page.getByRole('button', { name: 'Edit Mow the lawn' }).click();
      const editPanel = parent.page.getByRole('complementary');
      await editPanel.getByText('Different amount per kid').click();
      await editPanel.getByLabel('Custom value in dollars').fill('1.00');
      await editPanel.getByRole('button', { name: 'Save' }).click();
      await expect(parent.page.locator('.chore-price')).toHaveCount(1);
      await expect(parent.page.locator('.chore-price')).toHaveText('$1.00');
    } finally {
      await Promise.all([parent.context.close(), kidA.context.close(), kidB.context.close()]);
    }
  });
});
