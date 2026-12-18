// Sign-in and sign-out browser tests. Permanent.
//
// Why it exists: verifies the real two-step email-code sign-in flow (ADR 0001) end to end through
// the browser UI, including the `__Host-session` cookie persisting across a reload and sign-out
// clearing the session on the Worker.
import { expect, test } from '@playwright/test';
import { openProfileMenu } from './helpers/app';
import { getServerLogSize, resetHousehold, waitForLoginCode } from './helpers/db';

test.describe('email-code sign-in and sign-out', () => {
  test('parent signs in with emailed 6-digit code, stays signed in on reload, and signs out', async ({
    page,
  }) => {
    const { parent } = resetHousehold();

    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Family Chores', level: 1 })).toBeVisible();

    // Capture the Wrangler log offset before requesting the code so we read only this run's email.
    const logOffset = getServerLogSize();
    await page.getByLabel('Email address').fill(parent.email);
    await page.getByRole('button', { name: 'Send code' }).click();

    await expect(page.getByText('Check your email')).toBeVisible();
    const code = await waitForLoginCode(parent.email, logOffset);

    await page.getByLabel('6-digit code').fill(code);
    await page.getByRole('button', { name: 'Sign in' }).click();

    // Parent lands on Home with the profile menu showing their display name and role.
    await expect(page.getByRole('heading', { name: 'Home', level: 1 })).toBeVisible();
    await openProfileMenu(page);
    await expect(page.getByText(parent.displayName)).toBeVisible();
    await page.keyboard.press('Escape');

    // Reloading proves the HttpOnly `__Host-session` cookie works on localhost and survives reload.
    await page.reload();
    await expect(page.getByRole('heading', { name: 'Home', level: 1 })).toBeVisible();

    // Signing out ends the session on the Worker and returns to the sign-in screen.
    await openProfileMenu(page);
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page.getByLabel('Email address')).toBeVisible();

    // A reload after sign-out stays signed out (no stale session or cached user).
    await page.reload();
    await expect(page.getByLabel('Email address')).toBeVisible();
  });
});
