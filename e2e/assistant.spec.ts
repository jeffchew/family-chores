// Assistant overlay UI tests. Permanent.
//
// Why it exists: verifies Carbon AI Chat renders the short "Chores Assistant" header title without
// clipping on phone portrait viewports and replaces Carbon's default "Powered by IBM watsonx" AI
// label popover text with our actual Google Gemini model details.
import { expect, test } from '@playwright/test';
import { openAs } from './helpers/app';
import { resetHousehold } from './helpers/db';

test.describe('assistant overlay', () => {
  test('shows short header title without truncation and Gemini info in the AI button popover', async ({
    browser,
    baseURL,
    viewport,
    isMobile,
    hasTouch,
  }) => {
    const { parent } = resetHousehold();
    const session = await openAs(browser, parent, {
      baseURL: baseURL!,
      viewport,
      isMobile,
      hasTouch,
    });

    try {
      const { page } = session;
      await page.getByRole('button', { name: 'Ask assistant' }).click();

      const dialog = page.getByRole('dialog', { name: 'Chores Assistant' });
      await expect(dialog).toBeVisible();

      // Header title is visible and fits without horizontal clipping even on mobile portrait.
      const headerTitle = dialog.getByText('Chores Assistant', { exact: true }).first();
      await expect(headerTitle).toBeVisible();
      const box = await headerTitle.boundingBox();
      expect(box).not.toBeNull();
      const clipped = await headerTitle.evaluate((el) => el.scrollWidth > el.clientWidth + 1);
      expect(clipped).toBe(false);

      // Opening the AI label button shows Google Gemini + model name, not default IBM watsonx text.
      const aiButton = dialog.getByRole('button', { name: /AI/i }).first();
      await expect(aiButton).toBeVisible();
      await aiButton.click();

      await expect(dialog.getByText('Powered by Google Gemini')).toBeVisible();
      await expect(dialog.getByText(/gemini-3\.5-flash-lite/)).toBeVisible();
      await expect(dialog.getByText(/watsonx/i)).toHaveCount(0);
    } finally {
      await session.context.close();
    }
  });
});
