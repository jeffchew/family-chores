// Playwright E2E + axe accessibility tests for standalone Demo Mode (ADR 0037). Permanent.
// Runs against the second local Wrangler server started by playwright.config.ts with
// DEMO_MODE=true and seeded from scripts/demo-baseline.js.
import { expect, test } from '@playwright/test';
import { expectNoA11yViolations, navigateParent, setTheme } from './helpers/app';
import { resetDemoHousehold } from './helpers/db';

const DEMO_PORT = process.env.E2E_DEMO_PORT ?? '4174';
const DEMO_BASE_URL = `http://localhost:${DEMO_PORT}`;

test.use({ baseURL: DEMO_BASE_URL });

test.describe('demo mode (ADR 0037)', () => {
  test.beforeEach(() => {
    resetDemoHousehold();
  });

  test('one-click persona sign-in, demo banner, instant persona switching, and axe checks', async ({
    page,
  }) => {
    await page.goto('/');

    // Sign-in screen shows one-click persona cards and no email form.
    await expect(page.getByRole('heading', { name: 'Family Chores', level: 1 })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sign in as Alex' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sign in as Maya' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Sign in as Leo' })).toBeVisible();
    await expect(page.getByLabel('Email address')).toHaveCount(0);
    await expectNoA11yViolations(page, 'Demo sign-in screen (dark)');

    // Sign in as Maya (Kid) and verify the persistent demo banner + seeded Savings/Time Vaults.
    await page.getByRole('button', { name: 'Sign in as Maya' }).click();
    await expect(page.getByText('Demo mode — sample household data (resets daily)')).toBeVisible();
    await expect(page.getByRole('tab', { name: 'Chores' })).toBeVisible();
    await expect(page.getByText(/Savings:/)).toBeVisible();
    await expect(page.getByText(/Time Vaults:/)).toBeVisible();
    await expectNoA11yViolations(page, 'Demo Kid Home (Maya, dark)');

    // Submit an open chore as Maya, then switch straight to Alex (Parent) without signing out.
    await page.getByRole('tab', { name: 'Chores' }).click();
    const readingCard = page.locator('.cds--card').filter({ hasText: 'Reading' }).first();
    await readingCard.getByRole('button', { name: 'I did it' }).click();
    await page.getByRole('dialog').getByRole('button', { name: 'Send', exact: true }).click();
    await page.getByRole('tab', { name: 'Pending' }).click();
    await expect(
      page
        .locator('.cds--card')
        .filter({ hasText: 'Reading' })
        .first()
        .getByText('Awaiting approval'),
    ).toBeVisible();

    await page.getByRole('button', { name: 'Switch demo user' }).click();
    await expect(page.getByRole('button', { name: /Maya \(Kid\)/ })).toBeDisabled();
    await page.getByRole('button', { name: /Alex \(Parent\)/ }).click();

    // Parent Home loads with Maya's newly submitted Reading chore ready to approve.
    await expect(page.getByRole('heading', { name: 'Home', level: 1 })).toBeVisible();
    await expect(page.getByText('Demo mode — sample household data (resets daily)')).toBeVisible();
    await page.getByRole('tab', { name: 'Maya' }).click();
    const pendingReading = page.locator('.cds--card').filter({ hasText: 'Reading' }).first();
    await expect(pendingReading).toBeVisible();
    await expectNoA11yViolations(page, 'Demo Parent Home (Alex, dark)');

    // Also verify light theme accessibility on Parent Home with the demo banner.
    await setTheme(page, 'light');
    await expectNoA11yViolations(page, 'Demo Parent Home (Alex, light)');
  });

  test('enforces Manage People and image upload UI guardrails in demo mode', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Sign in as Alex' }).click();
    await expect(page.getByRole('heading', { name: 'Home', level: 1 })).toBeVisible();

    // Manage People hides Add a person and disables Edit.
    await navigateParent(page, 'Manage people');
    await expect(page.getByText('Demo accounts are protected.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add a person' })).toHaveCount(0);
    const editButtons = page.getByRole('button', { name: 'Edit' });
    await expect(editButtons.first()).toBeDisabled();

    // Manage Rewards -> Add reward hides photo upload and shows the demo info notice.
    await navigateParent(page, 'Manage rewards');
    await page.getByRole('button', { name: 'Add reward' }).click();
    await expect(page.getByText('Photo uploads are disabled in demo mode.')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Upload photo' })).toHaveCount(0);
  });
});
