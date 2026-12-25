// Browser E2E tests for the money flows that move a kid's balance outside chores and rewards:
// a parent adding or deducting money (ADR 0020), a kid moving money into and out of Savings
// (ADR 0035), and a kid opening and redeeming a Time Vault (ADR 0034, ADR 0035). Permanent.
//
// Why this exists: these flows change real balances, so they must work through the real sign-in
// session, the real Worker and the real database, and each screen must agree with the others (the
// kid's balance, the parent's view of that kid, and the sibling who must see nothing). The view
// states and the cents sent are covered faster by tests/ui; this file proves the whole loop.
// Spec: docs/test-plan.md step E3.
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { expectNoA11yViolations, openAs } from './helpers/app';
import { resetHousehold, updateE2eDb, type SeededUser } from './helpers/db';

const ONE_DAY_SECONDS = 86_400;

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
      clientId: `e2e-seed-${kid.id}-${amountCents}`,
      direction: 'add',
      amountCents,
      category: 'bonus',
      reason: 'Starting balance',
    },
  });
  expect(res.ok(), await res.text()).toBe(true);
}

/** Opens a kid's top-level tab, which is "Investments (n)" when something there is ready. */
async function openKidTab(page: Page, name: 'Home' | 'Investments'): Promise<void> {
  await page.getByRole('tab', { name: new RegExp(`^${name}`) }).click();
}

test.describe('parent adjustments, Savings and Time Vaults', () => {
  test('parent adds and deducts money, and the kid sees each change with its reason', async ({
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
      // 1. Parent opens Home on Kid A, who has no money yet.
      await parent.page.getByRole('tab', { name: kidAUser.displayName }).click();
      await expect(parent.page.locator('.kid-balance')).toContainText('0.00');

      // 2. Adding money needs a category, an amount and a reason before it can be saved.
      await parent.page.getByRole('button', { name: 'Add money' }).click();
      const addDialog = parent.page.getByRole('dialog');
      await expect(
        addDialog.getByRole('heading', { name: `Add money for ${kidAUser.displayName}` }),
      ).toBeVisible();
      const addButton = addDialog.getByRole('button', { name: 'Add money', exact: true });
      await expect(addButton).toBeDisabled();
      await addDialog.getByRole('button', { name: 'Bonus / gift' }).click();
      await addDialog.getByLabel('Amount ($)').fill('5');
      await expect(addButton).toBeDisabled();
      await addDialog.getByLabel('Reason').fill('Birthday money');
      await expect(addButton).toBeEnabled();
      await expectNoA11yViolations(parent.page, 'Add money dialog', '[role="dialog"]');
      await addButton.click();
      await expect(parent.page.getByRole('dialog')).toHaveCount(0);
      await expect(parent.page.locator('.kid-balance')).toContainText('5.00');

      // 3. Kid A sees the new balance and the reason, with a plus sign. Kid B sees nothing.
      await kidA.page.reload();
      await expect(kidA.page.locator('.kid-balance')).toContainText('5.00');
      await expect(kidA.page.getByText('Birthday money', { exact: true })).toBeVisible();
      await expect(kidA.page.getByText('+$5.00', { exact: true })).toBeVisible();
      await kidB.page.reload();
      await expect(kidB.page.locator('.kid-balance')).toContainText('0.00');
      await expect(kidB.page.getByText('Birthday money', { exact: true })).toHaveCount(0);

      // 4. Deducting more than the kid has is refused, the dialog stays open, and nothing changes.
      await parent.page.getByRole('button', { name: 'Deduct money' }).click();
      const deductDialog = parent.page.getByRole('dialog');
      await deductDialog.getByRole('button', { name: 'Consequence / fine' }).click();
      await deductDialog.getByLabel('Amount ($)').fill('8');
      await deductDialog.getByLabel('Reason').fill('Left a mess');
      await deductDialog.getByRole('button', { name: 'Deduct money', exact: true }).click();
      await expect(
        deductDialog.getByText(`${kidAUser.displayName} does not have that much available.`, {
          exact: false,
        }),
      ).toBeVisible();
      await expect(parent.page.locator('.kid-balance')).toContainText('5.00');

      // 5. Fixing the amount to $1.50 saves, and both screens show $3.50.
      await deductDialog.getByLabel('Amount ($)').fill('1.50');
      await deductDialog.getByRole('button', { name: 'Deduct money', exact: true }).click();
      await expect(parent.page.getByRole('dialog')).toHaveCount(0);
      await expect(parent.page.locator('.kid-balance')).toContainText('3.50');

      await kidA.page.reload();
      await expect(kidA.page.locator('.kid-balance')).toContainText('3.50');
      await expect(kidA.page.getByText('Left a mess', { exact: true })).toBeVisible();
      await expect(kidA.page.getByText('-$1.50', { exact: true })).toBeVisible();
      await expect(kidA.page.getByText('Birthday money', { exact: true })).toBeVisible();
    } finally {
      await Promise.all([parent.context.close(), kidA.context.close(), kidB.context.close()]);
    }
  });

  test('kid moves money into Savings and back out, and the parent sees it', async ({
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
      await seedBalance(parent.context, url, kidAUser, 2000);
      await kidA.page.reload();
      await expect(kidA.page.locator('.kid-balance')).toContainText('20.00');

      // 1. Kid A opens Investments, where Savings is the first pane, and starts a deposit.
      await openKidTab(kidA.page, 'Investments');
      await expect(kidA.page.getByText('Savings balance')).toBeVisible();
      await expect(kidA.page.getByRole('button', { name: 'Withdraw' })).toBeDisabled();
      await kidA.page.getByRole('button', { name: 'Deposit', exact: true }).click();
      const deposit = kidA.page.getByRole('dialog');
      await expect(deposit.getByRole('heading', { name: 'Deposit to Savings' })).toBeVisible();
      await expect(deposit.getByText('Available Spendable balance:')).toContainText('$20.00');

      // 2. More than the kid has is refused before anything is sent.
      await deposit.getByRole('button', { name: 'Custom' }).click();
      await deposit.getByLabel('Custom amount ($)').fill('99');
      await expect(deposit.getByText('Max available is $20.00')).toBeVisible();
      await expect(deposit.getByRole('button', { name: /^Deposit/ })).toBeDisabled();

      // 3. A quick amount of $5.00 moves right away, with a preview and no parent approval.
      await deposit.getByRole('button', { name: '$5.00' }).click();
      await expect(deposit.getByText('New Savings balance')).toBeVisible();
      await expect(deposit.getByText('New Spendable available')).toBeVisible();
      await expectNoA11yViolations(kidA.page, 'Savings deposit dialog', '[role="dialog"]');
      await deposit.getByRole('button', { name: 'Deposit $5.00' }).click();
      await expect(kidA.page.getByRole('dialog')).toHaveCount(0);
      await expect(kidA.page.getByText('Deposited $5.00 into Savings.')).toBeVisible();
      await expect(kidA.page.locator('.kid-investing-sub')).toContainText('Savings: $5.00');
      await expect(kidA.page.locator('.kid-balance')).toContainText('15.00');

      // 4. The parent sees the same split on Kid A, and Kid B has no Savings.
      await parent.page.reload();
      await parent.page.getByRole('tab', { name: kidAUser.displayName }).click();
      await expect(parent.page.locator('.kid-balance')).toContainText('15.00');
      await expect(parent.page.locator('.kid-investing-sub')).toContainText('Savings: $5.00');
      await kidB.page.reload();
      await expect(kidB.page.locator('.kid-balance')).toContainText('0.00');
      await expect(kidB.page.getByText(/Savings:/)).toHaveCount(0);

      // 5. Withdrawing $1.00 sends it back to Spendable.
      await kidA.page.getByRole('button', { name: 'Withdraw' }).click();
      const withdraw = kidA.page.getByRole('dialog');
      await expect(withdraw.getByRole('heading', { name: 'Withdraw from Savings' })).toBeVisible();
      await withdraw.getByRole('button', { name: '$1.00', exact: true }).click();
      await withdraw.getByRole('button', { name: 'Withdraw $1.00' }).click();
      await expect(kidA.page.getByRole('dialog')).toHaveCount(0);
      await expect(kidA.page.getByText('Withdrew $1.00 back to Spendable.')).toBeVisible();
      await expect(kidA.page.locator('.kid-investing-sub')).toContainText('Savings: $4.00');
      await expect(kidA.page.locator('.kid-balance')).toContainText('16.00');
    } finally {
      await Promise.all([parent.context.close(), kidA.context.close(), kidB.context.close()]);
    }
  });

  test('kid opens a Time Vault, waits for it to mature, and redeems it into Savings', async ({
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
      await seedBalance(parent.context, url, kidAUser, 2000);
      await kidA.page.reload();

      // 1. Kid A has no Time Vaults yet.
      await openKidTab(kidA.page, 'Investments');
      await kidA.page.getByRole('tab', { name: 'Time vaults' }).click();
      await expect(kidA.page.getByText('No active Time Vaults yet')).toBeVisible();

      // 2. Opening one shows exactly what comes back before anything is locked.
      await kidA.page.getByRole('button', { name: 'Open a Time Vault' }).click();
      const buy = kidA.page.getByRole('dialog');
      await expect(buy.getByRole('heading', { name: 'Open a Time Vault (CD)' })).toBeVisible();
      await buy.getByRole('button', { name: '$10.00' }).click();
      await buy.getByLabel('Duration').selectOption('30');
      await expect(buy.getByText('You get back')).toBeVisible();
      await expect(buy.locator('.invest-preview-total')).toContainText('$11.00');
      await expectNoA11yViolations(kidA.page, 'Open a Time Vault dialog', '[role="dialog"]');
      await buy.getByRole('button', { name: 'Invest $10.00' }).click();
      await expect(kidA.page.getByRole('dialog')).toHaveCount(0);

      // 3. The vault is locked: $10.00 left Spendable, and Redeem is not available yet.
      await expect(kidA.page.getByText('$10.00 → $11.00')).toBeVisible();
      await expect(kidA.page.getByText('30-day Time Vault')).toBeVisible();
      await expect(kidA.page.getByRole('button', { name: 'Redeem', exact: true })).toBeDisabled();
      await expect(kidA.page.locator('.kid-balance')).toContainText('10.00');
      await expect(kidA.page.locator('.kid-investing-sub')).toContainText('Time Vaults: $10.00');

      // 4. The parent sees the locked money on Kid A. Kid B sees no vault.
      await parent.page.reload();
      await parent.page.getByRole('tab', { name: kidAUser.displayName }).click();
      await expect(parent.page.locator('.kid-investing-sub')).toContainText('Time Vaults: $10.00');
      await kidB.page.reload();
      await expect(kidB.page.getByText(/Time Vaults:/)).toHaveCount(0);

      // 5. Thirty-one days later the vault has matured. The test moves its dates back, because the
      // Worker decides maturity from the clock and a real wait is not an option.
      updateE2eDb((db) => {
        db.prepare(
          'UPDATE investments SET created_at = created_at - ?, matures_at = matures_at - ? WHERE kid_id = ?',
        ).run(31 * ONE_DAY_SECONDS, 31 * ONE_DAY_SECONDS, kidAUser.id);
      });
      await kidA.page.reload();
      await openKidTab(kidA.page, 'Investments');
      await kidA.page.getByRole('tab', { name: 'Time vaults (1)' }).click();
      await expect(kidA.page.getByText('Ready to redeem!')).toBeVisible();

      // 6. Redeeming sends principal plus the 10% bonus to Savings, as chosen.
      await kidA.page.getByRole('button', { name: 'Redeem $11.00' }).click();
      const redeem = kidA.page.getByRole('dialog');
      await expect(redeem.getByRole('heading', { name: 'Redeem $11.00' })).toBeVisible();
      await expect(redeem.locator('.invest-preview-total')).toContainText('$11.00');
      await redeem.getByLabel(/^Savings account/).check({ force: true });
      await redeem.getByRole('button', { name: 'Send $11.00 to Savings' }).click();
      await expect(kidA.page.getByRole('dialog')).toHaveCount(0);
      await expect(kidA.page.getByText('Redeemed $11.00 to Savings!')).toBeVisible();
      await expect(kidA.page.getByText('No active Time Vaults yet')).toBeVisible();
      await expect(kidA.page.locator('.kid-investing-sub')).toContainText('Savings: $11.00');
      await expect(kidA.page.locator('.kid-investing-sub')).not.toContainText('Time Vaults');
      await expect(kidA.page.locator('.kid-balance')).toContainText('10.00');

      // 7. Redeeming twice is not possible: the vault is gone after a reload.
      await kidA.page.reload();
      await openKidTab(kidA.page, 'Investments');
      await kidA.page.getByRole('tab', { name: 'Time vaults' }).click();
      await expect(kidA.page.getByText('No active Time Vaults yet')).toBeVisible();
      await expect(kidA.page.locator('.kid-balance')).toContainText('10.00');
    } finally {
      await Promise.all([parent.context.close(), kidA.context.close(), kidB.context.close()]);
    }
  });

  test('kid sees and redeems ready weekly Savings interest directly on Home', async ({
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
      await seedBalance(parent.context, url, kidAUser, 10_000);
      const dep = await kidA.context.request.post('/api/me/savings/deposit', {
        headers: { Origin: url },
        data: { amountCents: 10_000, clientId: 'e2e-home-interest-deposit' },
      });
      expect(dep.ok(), await dep.text()).toBe(true);

      // Backdate the deposit by 14 days so at least one completed Mon-Sun week earns 1% interest.
      updateE2eDb((db) => {
        db.prepare('UPDATE savings_ledger SET created_at = created_at - ? WHERE kid_id = ?').run(
          14 * ONE_DAY_SECONDS,
          kidAUser.id,
        );
      });

      // 1. Kid A lands on Home and sees both the ready-to-claim tile and the Investments (1) badge.
      await kidA.page.reload();
      const banner = kidA.page.locator('.savings-claim-banner');
      await expect(banner).toBeVisible();
      await expect(banner).toContainText(/in weekly interest is ready!/);
      await expect(kidA.page.getByRole('tab', { name: 'Investments (1)' })).toBeVisible();
      await expectNoA11yViolations(kidA.page, 'Kid Home with ready weekly interest');

      // 2. Sibling Kid B does not see Kid A's interest tile.
      await kidB.page.reload();
      await expect(kidB.page.locator('.savings-claim-banner')).toHaveCount(0);

      // 3. Redeeming from Home compounds interest into Savings and clears the Investments badge.
      await banner.getByRole('button', { name: /^Redeem \$\d+\.\d{2} interest$/ }).click();
      await expect(
        kidA.page.getByText(
          /Redeemed \$\d+\.\d{2} in weekly interest .+ straight into your Savings!/,
        ),
      ).toBeVisible();
      await expect(banner).toHaveCount(0);
      await expect(kidA.page.getByRole('tab', { name: 'Investments', exact: true })).toBeVisible();
      await expect(kidA.page.locator('.kid-investing-sub')).toContainText(
        /Savings: \$10[12]\.\d{2}/,
      );
    } finally {
      await Promise.all([parent.context.close(), kidA.context.close(), kidB.context.close()]);
    }
  });

  test('parent gifts a Time Vault, kid sees the locked gift without early cancel, and redeems it at maturity', async ({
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
      // 1. Parent selects Kid A (starting at $0.00) and opens the Gift Time Vault modal.
      await parent.page.getByRole('tab', { name: kidAUser.displayName }).click();
      await expect(parent.page.locator('.kid-balance')).toContainText('0.00');
      await parent.page.getByRole('button', { name: 'Gift Time Vault' }).click();
      const giftDialog = parent.page.getByRole('dialog');
      await expect(
        giftDialog.getByRole('heading', { name: `Gift a Time Vault to ${kidAUser.displayName}` }),
      ).toBeVisible();
      await giftDialog.getByRole('button', { name: '$20.00' }).click();
      await giftDialog.getByLabel('Duration').selectOption('90');
      await giftDialog.getByLabel('Message (optional)').fill('Happy birthday!');
      await expect(giftDialog.locator('.invest-preview-total')).toContainText('$27.00');
      await expectNoA11yViolations(parent.page, 'Gift Time Vault dialog', '[role="dialog"]');
      await giftDialog.getByRole('button', { name: 'Gift $20.00' }).click();

      // 2. Confirmation appears; Kid A's Spendable stays $0.00 while Time Vaults shows $20.00.
      await expect(parent.page.getByRole('dialog')).toHaveCount(0);
      await expect(
        parent.page.getByText(`Gifted $20.00 90-day Time Vault to ${kidAUser.displayName}.`),
      ).toBeVisible();
      await expect(parent.page.locator('.kid-balance')).toContainText('0.00');
      await expect(parent.page.locator('.kid-investing-sub')).toContainText('Time Vaults: $20.00');

      // 3. Kid A lands on Home, sees the dismissible gift notification banner, can jump straight
      // to Time vaults, and sees the locked gift with Gift tag, note, and no Cancel button.
      await kidA.page.reload();
      await expect(kidA.page.locator('.kid-balance')).toContainText('0.00');
      await expect(kidA.page.locator('.kid-investing-sub')).toContainText('Time Vaults: $20.00');
      const giftBanner = kidA.page.locator('.gift-vault-banner');
      await expect(giftBanner).toBeVisible();
      await expect(giftBanner).toContainText(
        `${parentUser.displayName} gifted you a $20.00 Time Vault!`,
      );
      await expect(giftBanner).toContainText('90-day Time Vault · Grows to $27.00 (+$7.00 bonus)');
      await expect(giftBanner).toContainText('“Happy birthday!”');
      await expectNoA11yViolations(kidA.page, 'Kid Home with gifted Time Vault banner');

      // Tapping "View in Time vaults" lands directly on the Time vaults pane.
      await giftBanner.getByRole('button', { name: 'View in Time vaults' }).click();
      await expect(kidA.page.getByText('$20.00 → $27.00')).toBeVisible();
      await expect(kidA.page.locator('.cds--tag', { hasText: 'Gift' })).toBeVisible();
      await expect(kidA.page.getByText('“Happy birthday!”')).toBeVisible();
      await expect(kidA.page.getByRole('button', { name: 'Redeem', exact: true })).toBeDisabled();
      await expect(kidA.page.getByRole('button', { name: 'Cancel', exact: true })).toHaveCount(0);
      await expectNoA11yViolations(kidA.page, 'Kid Investments with gifted Time Vault');

      // Going back to Home and tapping Dismiss hides the banner permanently across reloads while
      // leaving the active Time Vault untouched in Investments.
      await openKidTab(kidA.page, 'Home');
      await expect(giftBanner).toBeVisible();
      await giftBanner.getByRole('button', { name: 'Dismiss' }).click();
      await expect(giftBanner).toHaveCount(0);
      await kidA.page.reload();
      await expect(kidA.page.locator('.gift-vault-banner')).toHaveCount(0);
      await expect(kidA.page.locator('.kid-investing-sub')).toContainText('Time Vaults: $20.00');

      // 4. Sibling Kid B sees nothing on Home or in Investments (ADR 0003).
      await kidB.page.reload();
      await expect(kidB.page.locator('.kid-balance')).toContainText('0.00');
      await expect(kidB.page.locator('.gift-vault-banner')).toHaveCount(0);
      await expect(kidB.page.getByText(/Time Vaults:/)).toHaveCount(0);
      await openKidTab(kidB.page, 'Investments');
      await kidB.page.getByRole('tab', { name: 'Time vaults' }).click();
      await expect(kidB.page.getByText('No active Time Vaults yet')).toBeVisible();

      // 5. Fast-forward 91 days to maturity and let Kid A redeem principal + bonus to Spendable.
      updateE2eDb((db) => {
        db.prepare(
          'UPDATE investments SET created_at = created_at - ?, matures_at = matures_at - ? WHERE kid_id = ?',
        ).run(91 * ONE_DAY_SECONDS, 91 * ONE_DAY_SECONDS, kidAUser.id);
      });
      await kidA.page.reload();
      await expect(kidA.page.getByRole('tab', { name: 'Investments (1)' })).toBeVisible();
      await openKidTab(kidA.page, 'Investments');
      await kidA.page.getByRole('tab', { name: 'Time vaults (1)' }).click();
      await kidA.page.getByRole('button', { name: 'Redeem $27.00' }).click();
      const redeem = kidA.page.getByRole('dialog');
      await expect(redeem.getByText('Gifted principal')).toBeVisible();
      await expect(redeem.locator('.invest-preview-total')).toContainText('$27.00');
      await expectNoA11yViolations(kidA.page, 'Redeem gifted Time Vault dialog', '[role="dialog"]');
      await redeem.getByRole('button', { name: 'Send $27.00 to Spendable' }).click();
      await expect(kidA.page.getByRole('dialog')).toHaveCount(0);
      await expect(kidA.page.locator('.kid-balance')).toContainText('27.00');
      await expect(kidA.page.getByText('No active Time Vaults yet')).toBeVisible();

      // 6. Parent sees the redeemed $27.00 in Kid A's Spendable balance.
      await parent.page.reload();
      await parent.page.getByRole('tab', { name: kidAUser.displayName }).click();
      await expect(parent.page.locator('.kid-balance')).toContainText('27.00');
    } finally {
      await Promise.all([parent.context.close(), kidA.context.close(), kidB.context.close()]);
    }
  });
});
