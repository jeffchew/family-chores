// Browser E2E test for one-time purchase rewards and reward photos (ADR 0044, Issue #55).
// Permanent. Proves the full parent-to-kid loop in real Chromium against the real Worker and D1:
// parent creates a one-time reward with an uploaded photo (using the Fit whole image option in the
// cropper), kid sees the photo and One-time status in the Shop, buys it, parent approves on Home,
// the reward moves to Received as "Purchased" for the kid, parent catalog shows "Purchased by",
// and axe-core reports zero accessibility violations.
import { expect, test } from '@playwright/test';
import { expectNoA11yViolations, navigateParent, openAs } from './helpers/app';
import { resetHousehold } from './helpers/db';

// Minimal valid 2x2 blue PNG image for file-upload E2E testing.
const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAADklEQVR4nGNg+M/AQAQAAgAB/y9lBAAAAABJRU5ErkJggg==',
  'base64',
);

test.describe('one-time purchase rewards and reward photos', () => {
  test('parent creates a one-time reward with photo, kid buys it, parent approves, and status persists', async ({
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
      // Seed Kid A with $20.00 so they can buy the $12.00 one-time reward.
      const seedRes = await parent.context.request.post(
        `/api/admin/kids/${kidAUser.id}/adjustments`,
        {
          headers: { Origin: url },
          data: {
            clientId: 'e2e-onetime-seed-1',
            direction: 'add',
            amountCents: 2000,
            category: 'bonus',
            reason: 'Starting balance',
          },
        },
      );
      expect(seedRes.ok(), await seedRes.text()).toBe(true);

      // 1. Parent opens Manage rewards -> Add reward -> fills one-time details + uploads photo.
      await navigateParent(parent.page, 'Manage rewards');
      await expect(parent.page.getByRole('heading', { name: 'Rewards', level: 1 })).toBeVisible();
      await parent.page.getByRole('button', { name: 'Add reward' }).click();

      const panel = parent.page.getByRole('complementary');
      await panel.getByLabel('Name').fill('LEGO Star Wars');
      await panel.getByLabel('Custom price in dollars').fill('12.00');
      await panel.getByRole('tab', { name: 'One-time purchase' }).click();
      await expect(panel.getByLabel('Times per day')).toHaveCount(0);
      await panel.getByRole('button', { name: kidAUser.displayName }).click();

      // Upload a PNG, switch to Fit whole image in the cropper modal, and confirm.
      await panel.locator('#reward-photo-file').setInputFiles({
        name: 'lego.png',
        mimeType: 'image/png',
        buffer: TINY_PNG,
      });
      const cropDialog = parent.page.getByRole('dialog');
      await expect(cropDialog.getByRole('heading', { name: 'Adjust reward photo' })).toBeVisible();
      await cropDialog.getByRole('tab', { name: 'Fit whole image' }).click();
      await cropDialog.getByRole('button', { name: 'Use photo' }).click();
      await expect(parent.page.getByRole('dialog')).toHaveCount(0);
      await expect(panel.getByAltText('Reward preview')).toBeVisible();

      await panel.getByRole('button', { name: 'Save' }).click();

      // 2. Parent catalog shows the photo, One-time purchase description, and One-time tag.
      await expect(parent.page.getByText('LEGO Star Wars', { exact: true })).toBeVisible();
      await expect(parent.page.getByText('One-time purchase', { exact: true })).toBeVisible();
      await expect(parent.page.getByText('One-time', { exact: true })).toBeVisible();
      const parentPhoto = parent.page.locator('img.reward-media-img').first();
      await expect(parentPhoto).toBeVisible();
      await expect(parentPhoto).toHaveJSProperty('complete', true);
      expect(await parentPhoto.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(
        0,
      );
      await expectNoA11yViolations(parent.page, 'Parent Rewards with one-time photo reward');

      // 3. Kid A sees the reward photo and One-time tag in Shop, and buys it.
      await kidA.page.reload();
      await kidA.page.getByRole('tab', { name: 'Rewards' }).click();
      await expect(kidA.page.getByText('LEGO Star Wars', { exact: true })).toBeVisible();
      await expect(kidA.page.getByText('One-time', { exact: true })).toBeVisible();
      const kidPhoto = kidA.page.locator('img.reward-media-img').first();
      await expect(kidPhoto).toBeVisible();
      await expect
        .poll(() => kidPhoto.evaluate((el: HTMLImageElement) => el.naturalWidth))
        .toBeGreaterThan(0);

      // Sibling isolation: Kid B cannot fetch Kid A's reward image.
      const photoSrc = await kidPhoto.getAttribute('src');
      expect(photoSrc).toBeTruthy();
      const kidBImgRes = await kidB.context.request.get(photoSrc!);
      expect(kidBImgRes.status()).toBe(404);

      await kidA.page.getByRole('button', { name: 'Buy' }).click();
      await kidA.page.getByRole('dialog').getByRole('button', { name: 'Send request' }).click();

      // Moves from Available to Pending.
      await expect(kidA.page.getByText('Nothing left to buy for this day.')).toBeVisible();
      await kidA.page.getByRole('tab', { name: 'Pending' }).click();
      await expect(kidA.page.getByText('LEGO Star Wars', { exact: true })).toBeVisible();

      // 4. Parent approves on Home (photo renders on Home approval card too).
      await navigateParent(parent.page, 'Home');
      await parent.page.getByRole('tab', { name: kidAUser.displayName }).click();
      await expect(parent.page.getByText('LEGO Star Wars', { exact: true })).toBeVisible();
      await expect(parent.page.locator('img.reward-media-img').first()).toBeVisible();
      await parent.page.getByRole('button', { name: 'Approve' }).click();
      await expect(
        parent.page.getByText(`Nothing waiting for ${kidAUser.displayName}.`),
      ).toBeVisible();

      // 5. Kid A sees the one-time reward moved to Received as "Purchased" and out of Available.
      await kidA.page.reload();
      await kidA.page.getByRole('tab', { name: 'Rewards' }).click();
      await expect(kidA.page.getByText('Nothing left to buy for this day.')).toBeVisible();
      await kidA.page.getByRole('tab', { name: 'Received' }).click();
      await expect(kidA.page.getByText('LEGO Star Wars', { exact: true })).toBeVisible();
      await expect(kidA.page.getByText('Purchased', { exact: true })).toBeVisible();
      await expectNoA11yViolations(kidA.page, 'Kid Shop Received with one-time purchased reward');

      // 6. Parent Rewards catalog shows "Purchased by Sam Kid".
      await navigateParent(parent.page, 'Manage rewards');
      await expect(parent.page.getByText(`Purchased by ${kidAUser.displayName}`)).toBeVisible();
    } finally {
      await Promise.all([parent.context.close(), kidA.context.close(), kidB.context.close()]);
    }
  });
});
