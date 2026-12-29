// Browser E2E tests for household Kid Profiles and seasonal badge showcase (ADR 0046). Permanent.
//
// Proves the full loop in desktop & mobile viewports:
// - Parent creates a seasonal chore badge and a Countdown Challenge in Winter 2027.
// - Kid A completes the chore, claims both badges, opens "My profile" from the top-right profile
//   menu, sees both trophies grouped under Winter 2027 with title + subtext and NO dollar bonus,
//   and customizes their equipped title and pinned badge.
// - Kid B opens Kid A's profile from the profile menu ("<Kid A>'s profile"), sees Kid A's
//   equipped title, pinned badge, and Winter 2027 showcase read-only (no Customize button), and
//   switches back to their own profile via the in-page switcher.
// - Verifies zero axe-core accessibility violations on the profile page.
import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';
import { navigateParent, openAs } from './helpers/app';
import { resetHousehold } from './helpers/db';

test.describe('kid profiles and seasonal badge showcase', () => {
  test('kid earns Winter 2027 badges, customizes profile, and sibling views showcase read-only', async ({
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

      // 1. Parent creates a Reading chore for Kid A.
      await navigateParent(pPage, 'Manage chores');
      await pPage.getByRole('button', { name: 'Add chore' }).click();
      await pPage.getByLabel('Name').fill('Reading');
      await pPage.getByLabel('Custom value in dollars').fill('1.00');
      await pPage.getByRole('button', { name: kidA.displayName }).click();
      await pPage.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(pPage.getByText('Reading', { exact: true })).toBeVisible();

      // 2. Parent creates a Countdown Challenge (Christmas Practice Challenge, Winter 2027, target 1)
      //    and a Winter 2027 Reading badge (Snowy Page Turner, target 1).
      await navigateParent(pPage, 'Challenges & badges');
      await pPage.getByRole('button', { name: 'Add challenge' }).click();
      await pPage.getByLabel('Challenge name').fill('Christmas Practice Challenge');
      await pPage.getByLabel('Profile title unlocked (optional)').fill('Holiday Practice Champ');
      await pPage
        .getByLabel('Short note (optional)')
        .fill('Complete your practice chores before Christmas to earn the holiday bonus!');
      await pPage.getByLabel('Season label (optional)').fill('Winter 2027');
      await pPage.getByLabel('Approved completions needed').fill('1');
      await pPage.getByLabel('Completion bonus in dollars').fill('5.00');
      await pPage.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(pPage.getByText('Christmas Practice Challenge', { exact: true })).toBeVisible();

      await pPage.getByRole('tab', { name: 'Chore badges' }).click();
      await pPage.getByRole('button', { name: 'Add chore badge' }).click();
      await pPage.getByLabel('Season label (optional)').fill('2027 Winter');
      await pPage.getByLabel('How kids earn it').selectOption('total_completions');
      await pPage.getByRole('button', { name: 'Remove tier 2' }).click();
      await pPage.getByLabel('Badge name').fill('Snowy Page Turner');
      await pPage.getByLabel('Times done').fill('1');
      await pPage.getByLabel('Payout ($)').fill('2.00');
      await pPage.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(pPage.getByText('Snowy Page Turner', { exact: true })).toBeVisible();

      // 3. Kid A sees the active challenge previewing its unlocked title on Home, then completes Reading.
      await aPage.reload();
      await expect(aPage.getByText('Unlocks title: Holiday Practice Champ')).toBeVisible();
      await aPage.getByRole('tab', { name: 'Chores' }).click();
      await aPage.getByRole('button', { name: 'I did it' }).click();
      await aPage.getByRole('button', { name: 'Send', exact: true }).click();
      await expect(aPage.getByRole('dialog')).toBeHidden();

      await pPage.reload();
      await pPage.getByRole('tab', { name: kidA.displayName }).click();
      await pPage.getByRole('button', { name: 'Approve' }).click();
      await expect(pPage.getByText(`Nothing waiting for ${kidA.displayName}.`)).toBeVisible();

      // 4. Kid A claims both earned badges from Home.
      await aPage.getByRole('tab', { name: 'Home' }).click();
      await expect(aPage.getByText('Ready to claim!')).toBeVisible();
      await aPage.getByRole('button', { name: 'Claim $2.00' }).click();
      await expect(aPage.getByText('Claimed Snowy Page Turner (+$2.00)!')).toBeVisible();
      await aPage.getByRole('button', { name: 'Claim $5.00' }).click();
      await expect(aPage.getByText('Claimed Christmas Practice Challenge (+$5.00)!')).toBeVisible();
      await expect(
        aPage.getByText('Unlocked title: Holiday Practice Champ — equip it on your profile!'),
      ).toBeVisible();

      // 5. Kid A opens "My profile" from the top-right Profile Menu.
      await aPage.getByRole('button', { name: 'Profile menu' }).click();
      await aPage.getByRole('button', { name: 'My profile', exact: true }).click();

      await expect(aPage.getByRole('heading', { name: 'My profile', level: 1 })).toBeVisible();
      await expect(aPage.getByRole('heading', { name: 'Winter 2027', level: 2 })).toBeVisible();
      await expect(
        aPage.getByRole('heading', { name: 'Christmas Practice Challenge', level: 3 }),
      ).toBeVisible();
      await expect(
        aPage.getByText(
          'Complete your practice chores before Christmas to earn the holiday bonus!',
        ),
      ).toBeVisible();
      await expect(
        aPage.getByRole('heading', { name: 'Snowy Page Turner', level: 3 }),
      ).toBeVisible();

      // Profile page must never show dollar figures ($5.00 / $2.00 / $1.00).
      const profileText = await aPage.locator('section.profile-page').innerText();
      expect(profileText).not.toMatch(/\$\d/);

      // 6. Kid A equips the challenge's custom profile title and pins a favorite badge.
      await aPage.getByRole('button', { name: 'Customize profile' }).click();
      const modal = aPage.getByRole('dialog');
      await modal.getByLabel('Equipped title').selectOption({ label: 'Holiday Practice Champ' });
      await modal.getByText('Christmas Practice Challenge (Winter 2027)').click();
      await modal.getByRole('button', { name: 'Save', exact: true }).click();
      await expect(modal).toBeHidden();

      await expect(aPage.getByRole('heading', { name: 'Featured badges', level: 2 })).toBeVisible();
      await expect(aPage.locator('.profile-title-pill')).toHaveText('Holiday Practice Champ');

      // Axe accessibility check on Kid A's profile page.
      const axeA = await new AxeBuilder({ page: aPage }).analyze();
      expect(axeA.violations).toEqual([]);

      // Returning to Home shows the equipped title pill beside Kid A's balance.
      await aPage.getByRole('button', { name: 'Back' }).click();
      await expect(
        aPage.getByRole('button', { name: 'Holiday Practice Champ', exact: true }),
      ).toBeVisible();

      // 7. Kid B opens Kid A's profile via Profile menu -> "<Kid A>'s profile" (read-only).
      await bPage.reload();
      await bPage.getByRole('button', { name: 'Profile menu' }).click();
      await bPage
        .getByRole('button', { name: `${kidA.displayName}'s profile`, exact: true })
        .click();

      await expect(
        bPage.getByRole('heading', { name: `${kidA.displayName}'s profile`, level: 1 }),
      ).toBeVisible();
      await expect(bPage.locator('.profile-title-pill')).toHaveText('Holiday Practice Champ');
      await expect(bPage.getByRole('heading', { name: 'Winter 2027', level: 2 })).toBeVisible();
      await expect(bPage.getByRole('button', { name: 'Customize profile' })).toHaveCount(0);

      // Kid B switches to their own profile via the in-page switcher.
      const switcher = bPage.getByRole('navigation', { name: 'Household profiles' });
      await switcher.getByRole('button', { name: new RegExp(kidB.displayName) }).click();
      await expect(bPage.getByRole('heading', { name: 'My profile', level: 1 })).toBeVisible();
      await expect(bPage.getByText(/No badges earned yet/)).toBeVisible();
    } finally {
      await parentSession.context.close();
      await kidASession.context.close();
      await kidBSession.context.close();
    }
  });
});
