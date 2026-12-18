// Browser E2E tests for weekly habit goals, per-chore achievement badges, and countdown challenges
// (ADR 0036). Permanent.
//
// Why this exists: proves the full parent-to-kid loop in a real browser — configuring a weekly
// habit goal on a chore, creating a Countdown Challenge and a per-chore badge, completing &
// approving the chore, claiming the badge for cash on Kid Home, checking the Trophy Case via
// Profile menu -> My achievements, and viewing Parent Insights -> Habits & badges — plus axe-core
// accessibility verification.
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { navigateParent, openAs } from './helpers/app';
import { resetHousehold } from './helpers/db';

test.describe('habits, chore badges, and countdown challenges', () => {
  test('parent configures habit, countdown challenge, and chore badge; kid earns and claims it', async ({
    browser,
    baseURL,
    viewport,
    isMobile,
    hasTouch,
  }) => {
    const { parent, kidA } = resetHousehold();
    const opts = { baseURL: baseURL!, viewport, isMobile, hasTouch };
    const parentSession = await openAs(browser, parent, opts);
    const kidSession = await openAs(browser, kidA, opts);

    try {
      const pPage = parentSession.page;
      const kPage = kidSession.page;

      // 1. Parent opens Manage chores and creates "Reading" with a 7-day weekly habit goal ($1.00).
      await navigateParent(pPage, 'Manage chores');
      await pPage.getByRole('button', { name: 'Add chore' }).click();

      await pPage.getByLabel('Name').fill('Reading');
      await pPage.getByLabel('Custom value in dollars').fill('0.50');
      await pPage.getByText('Weekly streak goal (Mon–Sun)').click();
      await pPage.getByRole('button', { name: '7 days' }).click();
      await pPage.getByRole('button', { name: kidA.displayName }).click();
      await pPage.getByRole('button', { name: 'Save', exact: true }).click();

      await expect(pPage.getByText('7d/wk · +$1.00')).toBeVisible();

      // 2. Parent opens Challenges & badges, creates a Christmas Countdown Challenge and a Reading badge.
      await navigateParent(pPage, 'Challenges & badges');
      await expect(pPage.getByRole('heading', { name: 'Challenges & badges' })).toBeVisible();
      await expect(pPage.getByText(/No countdown challenges yet/)).toBeVisible();

      await pPage.getByRole('button', { name: 'Add challenge' }).click();
      await expect(
        pPage.getByRole('button', { name: 'Fill Christmas Countdown preset' }),
      ).toBeVisible();
      await pPage.getByRole('button', { name: 'Fill Christmas Countdown preset' }).click();
      await pPage.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(pPage.getByText('Christmas Practice Challenge', { exact: true })).toBeVisible();

      // Switch to Chore badges and add a 1-completion Reading badge ("Reading Starter", $0.50).
      await pPage.getByRole('tab', { name: 'Chore badges' }).click();
      await pPage.getByRole('button', { name: 'Add chore badge' }).click();
      await pPage.getByLabel('How kids earn it').selectOption('total_completions');
      // Remove the default second tier so only one 1-completion tier is created.
      await pPage.getByRole('button', { name: 'Remove tier 2' }).click();
      await pPage.getByLabel('Badge name').fill('Reading Starter');
      await pPage.getByLabel('Times done').fill('1');
      await pPage.getByLabel('Payout ($)').fill('0.50');
      await pPage.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(pPage.getByText('Reading Starter', { exact: true })).toBeVisible();

      // Axe accessibility check on Challenges & badges.
      const adminAxe = await new AxeBuilder({ page: pPage }).analyze();
      expect(adminAxe.violations).toEqual([]);

      // 3. Kid opens Home -> sees Countdown Challenge & Reading weekly habit card, submits Reading.
      await kPage.reload();
      await expect(kPage.getByText('Christmas Practice Challenge')).toBeVisible();
      await expect(kPage.getByText('0/7 days')).toBeVisible();

      await kPage.getByRole('tab', { name: 'Chores' }).click();
      await kPage.getByRole('button', { name: 'I did it' }).click();
      await kPage.getByRole('button', { name: 'Send', exact: true }).click();
      await expect(kPage.getByRole('dialog')).toBeHidden();

      // 4. Parent approves Reading on Home (select kidA's tab in case another kid is first A–Z).
      await pPage.reload();
      await pPage.getByRole('tab', { name: kidA.displayName }).click();
      await pPage.getByRole('button', { name: 'Approve' }).click();
      await expect(pPage.getByText(`Nothing waiting for ${kidA.displayName}.`)).toBeVisible();

      // 5. Kid returns to Home -> sees "Ready to claim!" for Reading Starter and claims $0.50!
      await kPage.getByRole('tab', { name: 'Home' }).click();
      await expect(kPage.getByText('Ready to claim!')).toBeVisible();
      await expect(kPage.getByText('Reading Starter', { exact: true })).toBeVisible();
      await kPage.getByRole('button', { name: 'Claim $0.50' }).click();
      await expect(kPage.getByText('Claimed Reading Starter (+$0.50)!')).toBeVisible();

      // 6. Kid opens My progress -> Achievements via the header button and sees the earned trophy.
      await kPage.getByRole('button', { name: 'Insights' }).click();
      await expect(kPage.getByRole('heading', { name: 'My progress' })).toBeVisible();
      await kPage.getByRole('tab', { name: 'Achievements' }).click();
      await expect(kPage.getByText('Reading Starter', { exact: true })).toBeVisible();
      await expect(kPage.getByText('Earned', { exact: true })).toBeVisible();

      // Axe accessibility check on kid Achievements Trophy Case.
      const kidAxe = await new AxeBuilder({ page: kPage }).analyze();
      expect(kidAxe.violations).toEqual([]);

      // 7. Parent opens Insights -> Habits & badges and sees kidA's earned trophy.
      await pPage.getByRole('button', { name: 'Insights' }).click();
      await pPage.getByRole('tab', { name: 'Streaks & badges' }).click();
      await expect(pPage.getByText('Reading Starter (1/1)')).toBeVisible();
    } finally {
      await parentSession.context.close();
      await kidSession.context.close();
    }
  });

  test('parent sets per-kid weekly habit bonuses and limits a habit to one kid', async ({
    browser,
    baseURL,
    viewport,
    isMobile,
    hasTouch,
  }) => {
    const { parent, kidA, kidB } = resetHousehold();
    const opts = { baseURL: baseURL!, viewport, isMobile, hasTouch };
    const parentSession = await openAs(browser, parent, opts);
    const kidASession = await openAs(browser, kidA, opts);
    const kidBSession = await openAs(browser, kidB, opts);

    try {
      const pPage = parentSession.page;
      const aPage = kidASession.page;
      const bPage = kidBSession.page;

      // 1. Parent creates "Reading" for both kids with different weekly bonuses ($2 for kidA, $1 for kidB).
      await navigateParent(pPage, 'Manage chores');
      await pPage.getByRole('button', { name: 'Add chore' }).click();

      await pPage.getByLabel('Name').fill('Reading');
      await pPage.getByLabel('Custom value in dollars').fill('0.50');
      const kidsGroup = pPage.getByRole('group', { name: 'Kids' });
      await kidsGroup.getByRole('button', { name: kidA.displayName }).click();
      await kidsGroup.getByRole('button', { name: kidB.displayName }).click();

      await pPage.getByText('Weekly streak goal (Mon–Sun)').click();
      await pPage.getByText('Different bonus per kid').click();
      await pPage.getByLabel(`${kidA.displayName}'s weekly bonus in dollars`).fill('2.00');
      await pPage.getByLabel(`${kidB.displayName}'s weekly bonus in dollars`).fill('1.00');

      const panelAxe = await new AxeBuilder({ page: pPage }).analyze();
      expect(panelAxe.violations).toEqual([]);

      await pPage.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(pPage.getByText('4d/wk', { exact: true })).toBeVisible();
      await expect(pPage.getByText(`${kidB.displayName} +$1.00`, { exact: true })).toBeVisible();
      await expect(pPage.getByText(`${kidA.displayName} +$2.00`, { exact: true })).toBeVisible();

      // 2. Both kids see their own weekly bonus on Kid Home.
      await aPage.reload();
      await expect(aPage.getByText('$2.00 weekly bonus')).toBeVisible();
      await bPage.reload();
      await expect(bPage.getByText('$1.00 weekly bonus')).toBeVisible();

      // 3. Parent edits Reading so the weekly habit applies ONLY to kidA.
      await pPage.getByRole('button', { name: 'Edit Reading' }).click();
      const habitKidsGroup = pPage.getByRole('group', { name: 'Apply weekly streak to' });
      await habitKidsGroup.getByRole('button', { name: kidB.displayName }).click();
      await pPage.getByRole('button', { name: 'Save', exact: true }).click();

      await expect(pPage.getByText(`4d/wk · ${kidA.displayName} · +$2.00`)).toBeVisible();

      // 4. kidA keeps the habit ($2.00); kidB no longer sees the weekly habit on Home, while still
      // having the Reading chore itself.
      await aPage.reload();
      await expect(aPage.getByText('$2.00 weekly bonus')).toBeVisible();

      await Promise.all([
        bPage.waitForResponse(
          (res) => res.url().includes('/api/me/achievements') && res.status() === 200,
        ),
        bPage.reload(),
      ]);
      await expect(bPage.getByText(/This week.s streaks/)).toBeHidden();
      await expect(bPage.getByText('$1.00 weekly bonus')).toBeHidden();
      await bPage.getByRole('tab', { name: 'Chores' }).click();
      await expect(bPage.getByText('Reading')).toBeVisible();
    } finally {
      await parentSession.context.close();
      await kidASession.context.close();
      await kidBSession.context.close();
    }
  });

  test('parent excludes Small tier from a tiered chore badge; only Medium/Large counts for kid', async ({
    browser,
    baseURL,
    viewport,
    isMobile,
    hasTouch,
  }) => {
    const { parent, kidA } = resetHousehold();
    const opts = { baseURL: baseURL!, viewport, isMobile, hasTouch };
    const parentSession = await openAs(browser, parent, opts);
    const kidSession = await openAs(browser, kidA, opts);

    try {
      const pPage = parentSession.page;
      const kPage = kidSession.page;

      // 1. Parent creates a tiered "Wash dishes" chore (Small $0.25 / Medium $0.50 / Large $1.00).
      await navigateParent(pPage, 'Manage chores');
      await pPage.getByRole('button', { name: 'Add chore' }).click();
      await pPage.getByLabel('Name').fill('Wash dishes');
      await pPage.getByLabel('Times per day').fill('3');
      await pPage.getByRole('button', { name: kidA.displayName }).click();
      await pPage.getByText('Size / effort tiers (e.g., Small / Medium / Large)').click();
      await pPage.getByRole('button', { name: 'Small / Medium / Large' }).click();
      await pPage.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(pPage.getByText('Wash dishes', { exact: true })).toBeVisible();

      // 2. Parent creates a Dish badge counting only Medium and Large loads.
      await navigateParent(pPage, 'Challenges & badges');
      await pPage.getByRole('tab', { name: 'Chore badges' }).click();
      await pPage.getByRole('button', { name: 'Add chore badge' }).click();
      const sizesGroup = pPage.getByRole('group', {
        name: 'Qualifying sizes (leave empty for any size)',
      });
      await sizesGroup.getByRole('button', { name: 'Medium' }).click();
      await sizesGroup.getByRole('button', { name: 'Large' }).click();
      await pPage.getByRole('button', { name: 'Remove tier 2' }).click();
      await pPage.getByLabel('Badge name').fill('Bubble Rookie');
      await pPage.getByLabel('Times done').fill('1');
      await pPage.getByLabel('Payout ($)').fill('1.00');
      await pPage.getByRole('button', { name: 'Save', exact: true }).click();

      await expect(pPage.getByText('Bubble Rookie', { exact: true })).toBeVisible();
      await expect(pPage.getByText('Medium, Large only', { exact: true })).toBeVisible();

      const adminAxe = await new AxeBuilder({ page: pPage }).analyze();
      expect(adminAxe.violations).toEqual([]);

      // 3. Kid submits a Small load and parent approves -> badge stays at 0/1.
      await kPage.reload();
      await kPage.getByRole('tab', { name: 'Chores' }).click();
      await kPage.getByRole('button', { name: 'I did it' }).click();
      await kPage.getByRole('button', { name: /Small/ }).click();
      await kPage.getByRole('button', { name: 'Send', exact: true }).click();
      await expect(kPage.getByRole('dialog')).toBeHidden();

      await pPage.reload();
      await pPage.getByRole('tab', { name: kidA.displayName }).click();
      await pPage.getByRole('button', { name: 'Approve' }).click();
      await expect(pPage.getByText(`Nothing waiting for ${kidA.displayName}.`)).toBeVisible();

      await kPage.getByRole('button', { name: 'Insights' }).click();
      await kPage.getByRole('tab', { name: 'Achievements' }).click();
      await expect(kPage.getByText('Bubble Rookie', { exact: true })).toBeVisible();
      await expect(kPage.getByText(/0 \/ 1 · Medium, Large only/)).toBeVisible();

      // 4. Kid submits a Medium load and parent approves -> Bubble Rookie becomes claimable!
      await kPage.getByRole('button', { name: 'Back' }).click();
      await kPage.getByRole('tab', { name: 'Chores' }).click();
      await kPage.getByRole('button', { name: 'I did it' }).click();
      await kPage.getByRole('button', { name: /Medium/ }).click();
      await kPage.getByRole('button', { name: 'Send', exact: true }).click();
      await expect(kPage.getByRole('dialog')).toBeHidden();

      await pPage.reload();
      await pPage.getByRole('tab', { name: kidA.displayName }).click();
      await pPage.getByRole('button', { name: 'Approve' }).click();
      await expect(pPage.getByText(`Nothing waiting for ${kidA.displayName}.`)).toBeVisible();

      await kPage.getByRole('tab', { name: 'Home' }).click();
      await expect(kPage.getByText('Ready to claim!')).toBeVisible();
      await expect(kPage.getByText('Bubble Rookie', { exact: true })).toBeVisible();
      await kPage.getByRole('button', { name: 'Claim $1.00' }).click();
      await expect(kPage.getByText('Claimed Bubble Rookie (+$1.00)!')).toBeVisible();
    } finally {
      await parentSession.context.close();
      await kidSession.context.close();
    }
  });
});
