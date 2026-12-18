// Automated axe-core accessibility tests across screens, dialogs, and themes. Permanent.
//
// Why it exists: Phase 6 ran axe-core by hand in Chrome on parent and kid screens in both light
// and dark themes (docs/architecture.md section 9). Automating it in Playwright across desktop and
// mobile viewports catches heading, label, focus, and contrast regressions before they ship.
import { expect, test } from '@playwright/test';
import {
  expectNoA11yViolations,
  navigateParent,
  openAs,
  openProfileMenu,
  setTheme,
} from './helpers/app';
import { resetHousehold } from './helpers/db';

test.describe('automated axe-core accessibility', () => {
  test('sign-in screen has no accessibility violations', async ({ page }) => {
    resetHousehold();
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Family Chores', level: 1 })).toBeVisible();
    await expectNoA11yViolations(page, 'Sign in (email step)');
  });

  for (const theme of ['dark', 'light'] as const) {
    test(`parent screens and dialogs pass axe in ${theme} theme`, async ({
      browser,
      baseURL,
      viewport,
      isMobile,
      hasTouch,
    }) => {
      const url = baseURL ?? 'http://localhost:4173';
      const { parent: parentUser } = resetHousehold();
      const parent = await openAs(browser, parentUser, {
        baseURL: url,
        viewport,
        isMobile,
        hasTouch,
      });

      try {
        await setTheme(parent.page, theme);

        // Home + Add money modal (modal scoped so the backdrop scrim dimming inert buttons does not false-positive).
        await expect(parent.page.getByRole('heading', { name: 'Home', level: 1 })).toBeVisible();
        await expectNoA11yViolations(parent.page, `Parent Home (${theme})`);

        await parent.page.getByRole('button', { name: 'Add money' }).click();
        await expect(parent.page.getByRole('dialog')).toBeVisible();
        await expectNoA11yViolations(parent.page, `Add money modal (${theme})`, '[role="dialog"]');
        await parent.page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();

        // History & ledger (Activity + Ledger tabs)
        await navigateParent(parent.page, 'History & ledger');
        await expect(
          parent.page.getByRole('heading', { name: 'History & ledger', level: 1 }),
        ).toBeVisible();
        await expectNoA11yViolations(parent.page, `History & ledger - Activity (${theme})`);

        await parent.page.getByRole('tab', { name: 'Ledger' }).click();
        await expect(parent.page.getByText('Current balance')).toBeVisible();
        await expectNoA11yViolations(parent.page, `History & ledger - Ledger (${theme})`);

        // Manage chores + Add chore side panel
        await navigateParent(parent.page, 'Manage chores');
        await expect(parent.page.getByRole('heading', { name: 'Chores', level: 1 })).toBeVisible();
        await expectNoA11yViolations(parent.page, `Manage chores (${theme})`);

        await parent.page.getByRole('button', { name: 'Add chore' }).click();
        await expect(parent.page.getByRole('complementary')).toBeVisible();
        await expectNoA11yViolations(parent.page, `Add chore panel (${theme})`, 'aside');
        await parent.page
          .getByRole('complementary')
          .getByRole('button', { name: 'Cancel' })
          .click();

        // Manage rewards + Add reward side panel
        await navigateParent(parent.page, 'Manage rewards');
        await expect(parent.page.getByRole('heading', { name: 'Rewards', level: 1 })).toBeVisible();
        await expectNoA11yViolations(parent.page, `Manage rewards (${theme})`);

        await parent.page.getByRole('button', { name: 'Add reward' }).click();
        await expect(parent.page.getByRole('complementary')).toBeVisible();
        await expectNoA11yViolations(parent.page, `Add reward panel (${theme})`, 'aside');
        await parent.page
          .getByRole('complementary')
          .getByRole('button', { name: 'Cancel' })
          .click();

        // Manage people
        await navigateParent(parent.page, 'Manage people');
        await expect(
          parent.page.getByRole('heading', { name: 'Manage people', level: 1 }),
        ).toBeVisible();
        await expectNoA11yViolations(parent.page, `Manage people (${theme})`);

        // App settings
        await navigateParent(parent.page, 'App settings');
        await expect(
          parent.page.getByRole('heading', { name: 'App settings', level: 1 }),
        ).toBeVisible();
        await expectNoA11yViolations(parent.page, `App settings (${theme})`);

        // Parent Insights (Chores & money + Chat tabs) via header button (ADR 0031)
        await parent.page.getByRole('button', { name: 'Insights' }).click();
        await expect(
          parent.page.getByRole('heading', { name: 'Insights', level: 1 }),
        ).toBeVisible();
        await expect(
          parent.page.getByRole('heading', { name: 'Earned vs. spent', level: 2 }),
        ).toBeVisible();
        await expectNoA11yViolations(parent.page, `Parent Insights - Chores & money (${theme})`);

        await parent.page.getByRole('tab', { name: 'Chat' }).click();
        await expect(
          parent.page.getByText('Tracks how kids use the read-only assistant.'),
        ).toBeVisible();
        await expectNoA11yViolations(parent.page, `Parent Insights - Chat (${theme})`);

        // Toggle Insights off and check Profile menu + My settings
        await parent.page.getByRole('button', { name: 'Insights' }).click();
        await openProfileMenu(parent.page);
        await expectNoA11yViolations(parent.page, `Profile menu (${theme})`);
        await parent.page.getByRole('button', { name: 'My settings' }).click();
        await expect(
          parent.page.getByRole('heading', { name: 'My settings', level: 1 }),
        ).toBeVisible();
        await expectNoA11yViolations(parent.page, `Parent My settings - Profile image (${theme})`);
        await parent.page.getByRole('tab', { name: 'My devices' }).click();
        await expect(parent.page.getByRole('table', { name: 'Signed-in devices' })).toBeVisible();
        await expectNoA11yViolations(parent.page, `Parent My settings - My devices (${theme})`);
      } finally {
        await parent.context.close();
      }
    });

    test(`kid screens and dialogs pass axe in ${theme} theme`, async ({
      browser,
      baseURL,
      viewport,
      isMobile,
      hasTouch,
    }) => {
      const url = baseURL ?? 'http://localhost:4173';
      const { kidA: kidAUser } = resetHousehold();
      const kid = await openAs(browser, kidAUser, { baseURL: url, viewport, isMobile, hasTouch });

      try {
        await setTheme(kid.page, theme);

        // Kid Home + Send money modal
        await expect(kid.page.getByRole('button', { name: 'Send money' })).toBeVisible();
        await expectNoA11yViolations(kid.page, `Kid Home (${theme})`);

        await kid.page.getByRole('button', { name: 'Send money' }).click();
        await expect(kid.page.getByRole('dialog')).toBeVisible();
        await expectNoA11yViolations(kid.page, `Send money modal (${theme})`, '[role="dialog"]');
        await kid.page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();

        // Kid Chores + Request bonus modal
        await kid.page.getByRole('tab', { name: 'Chores' }).click();
        await expect(kid.page.getByRole('button', { name: 'Request bonus' })).toBeVisible();
        await expectNoA11yViolations(kid.page, `Kid Chores (${theme})`);

        await kid.page.getByRole('button', { name: 'Request bonus' }).click();
        await expect(kid.page.getByRole('dialog')).toBeVisible();
        await expectNoA11yViolations(kid.page, `Request bonus modal (${theme})`, '[role="dialog"]');
        await kid.page.getByRole('dialog').getByRole('button', { name: 'Cancel' }).click();

        // Kid Rewards
        await kid.page.getByRole('tab', { name: 'Rewards' }).click();
        await expect(kid.page.getByRole('tab', { name: 'Available' })).toBeVisible();
        await expectNoA11yViolations(kid.page, `Kid Rewards (${theme})`);

        // Kid My progress via header Insights button (ADR 0031)
        await kid.page.getByRole('button', { name: 'Insights' }).click();
        await expect(
          kid.page.getByRole('heading', { name: 'My progress', level: 1 }),
        ).toBeVisible();
        await expect(
          kid.page.getByRole('heading', { name: 'My balance journey', level: 2 }),
        ).toBeVisible();
        await expectNoA11yViolations(kid.page, `Kid My progress (${theme})`);
        await kid.page.getByRole('button', { name: 'Back' }).click();

        // Kid My settings
        await openProfileMenu(kid.page);
        await kid.page.getByRole('button', { name: 'My settings' }).click();
        await expect(
          kid.page.getByRole('heading', { name: 'My settings', level: 1 }),
        ).toBeVisible();
        await expectNoA11yViolations(kid.page, `Kid My settings - Profile image (${theme})`);
        await kid.page.getByRole('tab', { name: 'My devices' }).click();
        await expect(kid.page.getByRole('table', { name: 'Signed-in devices' })).toBeVisible();
        await expectNoA11yViolations(kid.page, `Kid My settings - My devices (${theme})`);
      } finally {
        await kid.context.close();
      }
    });
  }
});
