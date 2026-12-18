// Offline read cache and offline "I did it" submission queue tests (ADR 0023). Permanent.
//
// Why it exists: kids use the app on phones that lose signal. Phase 6 verified offline behaviour
// manually; this test proves in a real browser that cached screens work offline, an offline
// "I did it" tap queues in IndexedDB as "Waiting to send", and reconnecting replays it to the
// Worker exactly once.
import { expect, test, type Page } from '@playwright/test';
import { navigateParent, openAs, openProfileMenu } from './helpers/app';
import { getServerLogSize, resetHousehold, waitForLoginCode } from './helpers/db';

// Counts entries in an IndexedDB object store in the app's `family-chores` database.
async function countIdbStore(page: Page, storeName: 'reads' | 'queue'): Promise<number> {
  return page.evaluate(
    (name) =>
      new Promise<number>((resolve, reject) => {
        const req = indexedDB.open('family-chores', 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('reads')) db.createObjectStore('reads');
          if (!db.objectStoreNames.contains('queue')) {
            const q = db.createObjectStore('queue', { keyPath: 'seq', autoIncrement: true });
            q.createIndex('userId', 'userId');
          }
        };
        req.onsuccess = () => {
          const db = req.result;
          const tx = db.transaction(name, 'readonly');
          const countReq = tx.objectStore(name).count();
          countReq.onsuccess = () => {
            db.close();
            resolve(countReq.result);
          };
          countReq.onerror = () => {
            db.close();
            reject(countReq.error ?? new Error('count_failed'));
          };
        };
        req.onerror = () => reject(req.error ?? new Error('open_failed'));
      }),
    storeName,
  );
}

// Seeds a dummy entry in the Workbox `'avatars'` cache (vite.config.ts) to test cleanup.
async function seedAvatarCache(page: Page): Promise<void> {
  await page.evaluate(async () => {
    const cache = await caches.open('avatars');
    await cache.put('/api/me/avatar?u=1&v=1', new Response('fake-avatar'));
  });
}

async function hasAvatarCache(page: Page): Promise<boolean> {
  return page.evaluate(() => caches.has('avatars'));
}

test.describe('offline reads and submission queue', () => {
  test('kid queues "I did it" while offline and syncs exactly once on reconnect', async ({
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
      // Seed one chore via the parent UI so Kid A has something to complete offline.
      await navigateParent(parent.page, 'Manage chores');
      await parent.page.getByRole('button', { name: 'Add chore' }).click();
      const panel = parent.page.getByRole('complementary');
      await panel.getByLabel('Name').fill('Make bed');
      await panel.getByRole('button', { name: '$1.00' }).click();
      await panel.getByRole('button', { name: kidAUser.displayName }).click();
      await panel.getByRole('button', { name: 'Save' }).click();
      await expect(parent.page.getByText('Make bed', { exact: true })).toBeVisible();

      // Kid A visits Home and Chores online first so both screens are saved in IndexedDB (ADR 0023).
      await kidA.page.getByRole('tab', { name: 'Chores' }).click();
      await expect(kidA.page.getByText('Make bed', { exact: true })).toBeVisible();

      // Drop the network connection for Kid A's context only.
      await kidA.context.setOffline(true);
      await expect(kidA.page.getByText("You're offline.")).toBeVisible();

      // Kid A submits "Make bed" while offline; it must be queued locally with "Waiting to send".
      await kidA.page.getByRole('button', { name: 'I did it' }).click();
      await kidA.page
        .getByRole('dialog')
        .getByRole('button', { name: 'Send', exact: true })
        .click();

      await kidA.page.getByRole('tab', { name: 'Pending' }).click();
      await expect(kidA.page.getByText('Make bed', { exact: true })).toBeVisible();
      await expect(kidA.page.getByText('Waiting to send', { exact: true })).toBeVisible();

      // Cached reads still let the kid switch to Home and back to Chores without getting signed out.
      await kidA.page.getByRole('tab', { name: 'Home' }).click();
      await expect(kidA.page.locator('.kid-balance')).toContainText('0.00');
      await kidA.page.getByRole('tab', { name: 'Chores' }).click();
      await kidA.page.getByRole('tab', { name: 'Pending' }).click();
      await expect(kidA.page.getByText('Waiting to send', { exact: true })).toBeVisible();

      // Reconnect Kid A's browser: the offline notice clears, App.tsx remounts Content to load
      // fresh server data (which returns MyChores to its default Available tab), and the queued
      // submission replays automatically.
      await kidA.context.setOffline(false);
      await expect(kidA.page.getByText("You're offline.")).toHaveCount(0);
      await expect(kidA.page.getByText('No chores right now. Check back later.')).toBeVisible();
      await kidA.page.getByRole('tab', { name: 'Pending' }).click();
      await expect(kidA.page.getByText('Make bed', { exact: true })).toBeVisible();
      await expect(kidA.page.getByText('Awaiting approval', { exact: true })).toBeVisible();
      await expect(kidA.page.getByText('Waiting to send', { exact: true })).toHaveCount(0);

      // Parent sees exactly one waiting submission for "Make bed" and approves it.
      await navigateParent(parent.page, 'Home');
      await parent.page.getByRole('tab', { name: kidAUser.displayName }).click();
      await expect(parent.page.getByText('Make bed', { exact: true })).toHaveCount(1);
      await parent.page.getByRole('button', { name: 'Approve' }).click();
      await expect(parent.page.locator('.kid-balance')).toContainText('1.00');
    } finally {
      await Promise.all([parent.context.close(), kidA.context.close()]);
    }
  });

  test('sign-out surfaces an error while offline, recovers on 401, and wipes caches on 401 boot', async ({
    browser,
    baseURL,
    viewport,
    isMobile,
    hasTouch,
  }) => {
    const url = baseURL ?? 'http://localhost:4173';
    const { parent: parentUser } = resetHousehold();
    const ctxOpts = { baseURL: url, viewport, isMobile, hasTouch };

    const session = await openAs(browser, parentUser, ctxOpts);
    try {
      await expect(session.page.getByRole('heading', { name: 'Home', level: 1 })).toBeVisible();
      await seedAvatarCache(session.page);
      expect(await hasAvatarCache(session.page)).toBe(true);
      expect(await countIdbStore(session.page, 'reads')).toBeGreaterThan(0);

      // Clicking Sign out while offline must show an error instead of failing silently.
      await session.context.setOffline(true);
      await openProfileMenu(session.page);
      await session.page.getByRole('button', { name: 'Sign out' }).click();
      await expect(session.page.getByText('Could not sign out.')).toBeVisible();
      await expect(session.page.getByRole('button', { name: 'Profile menu' })).toBeVisible();

      // If the session already expired on the server (401), Sign out must still clear local state
      // and return to the sign-in screen instead of trapping the user.
      await session.context.setOffline(false);
      await session.page.route('**/api/me/logout', (route) =>
        route.fulfill({
          status: 401,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'unauthorized' }),
        }),
      );
      await openProfileMenu(session.page);
      await session.page.getByRole('button', { name: 'Sign out' }).click();
      await expect(session.page.getByLabel('Email address')).toBeVisible();
      expect(await countIdbStore(session.page, 'reads')).toBe(0);
      expect(await hasAvatarCache(session.page)).toBe(false);
    } finally {
      await session.context.close();
    }

    // A 401 during startup must delete both IndexedDB reads and the Workbox `'avatars'` cache.
    const bootSession = await openAs(browser, parentUser, ctxOpts);
    try {
      await expect(bootSession.page.getByRole('heading', { name: 'Home', level: 1 })).toBeVisible();
      await seedAvatarCache(bootSession.page);
      expect(await hasAvatarCache(bootSession.page)).toBe(true);
      expect(await countIdbStore(bootSession.page, 'reads')).toBeGreaterThan(0);

      await bootSession.context.clearCookies();
      await bootSession.page.reload();
      await expect(bootSession.page.getByLabel('Email address')).toBeVisible();
      expect(await countIdbStore(bootSession.page, 'reads')).toBe(0);
      expect(await hasAvatarCache(bootSession.page)).toBe(false);
    } finally {
      await bootSession.context.close();
    }
  });

  test('in-flight GET finishing after sign-out does not write back into IndexedDB', async ({
    browser,
    baseURL,
    viewport,
    isMobile,
    hasTouch,
  }) => {
    const url = baseURL ?? 'http://localhost:4173';
    const { parent: parentUser } = resetHousehold();
    const ctxOpts = { baseURL: url, viewport, isMobile, hasTouch };

    const session = await openAs(browser, parentUser, ctxOpts);
    try {
      await expect(session.page.getByRole('heading', { name: 'Home', level: 1 })).toBeVisible();

      let releaseGet!: () => void;
      const getReleased = new Promise<void>((resolve) => {
        releaseGet = resolve;
      });
      let requestSeen!: () => void;
      const gotRequest = new Promise<void>((resolve) => {
        requestSeen = resolve;
      });

      await session.page.route('**/api/admin/chores', async (route) => {
        requestSeen();
        await getReleased;
        await route.fulfill({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ chores: [] }),
        });
      });

      // Start an in-flight GET, then sign out before it resolves.
      await navigateParent(session.page, 'Manage chores');
      await gotRequest;

      await openProfileMenu(session.page);
      await session.page.getByRole('button', { name: 'Sign out' }).click();
      await expect(session.page.getByLabel('Email address')).toBeVisible();

      // Release the stale GET after sign-out finished; IndexedDB reads must remain empty.
      const lateResponse = session.page.waitForResponse('**/api/admin/chores');
      releaseGet();
      await lateResponse;
      await session.page.waitForTimeout(100);
      expect(await countIdbStore(session.page, 'reads')).toBe(0);
    } finally {
      await session.context.close();
    }
  });

  test('offline queue refusals from one kid never leak to the next kid on a shared device', async ({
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
    const shared = await openAs(browser, kidAUser, ctxOpts);

    try {
      // Parent creates a max-1 chore assigned to both kids.
      await navigateParent(parent.page, 'Manage chores');
      await parent.page.getByRole('button', { name: 'Add chore' }).click();
      const panel = parent.page.getByRole('complementary');
      await panel.getByLabel('Name').fill('Secret chore');
      await panel.getByRole('button', { name: '$1.00' }).click();
      await panel.getByRole('button', { name: kidAUser.displayName }).click();
      await panel.getByRole('button', { name: kidBUser.displayName }).click();
      await panel.getByRole('button', { name: 'Save' }).click();
      await expect(parent.page.getByText('Secret chore', { exact: true })).toBeVisible();

      // Kid A loads Chores, goes offline, and queues "Secret chore".
      await shared.page.getByRole('tab', { name: 'Chores' }).click();
      await expect(shared.page.getByText('Secret chore', { exact: true })).toBeVisible();
      await shared.context.setOffline(true);
      await shared.page.getByRole('button', { name: 'I did it' }).click();
      await shared.page
        .getByRole('dialog')
        .getByRole('button', { name: 'Send', exact: true })
        .click();
      expect(await countIdbStore(shared.page, 'queue')).toBe(1);

      // Kid A leaves Chores for Home while still offline so MyChores is unmounted during replay.
      await shared.page.getByRole('tab', { name: 'Home' }).click();

      // Meanwhile, parent submits "Secret chore" for Kid A via preview so Kid A's cap is reached.
      await openProfileMenu(parent.page);
      await parent.page.getByRole('button', { name: `View as ${kidAUser.displayName}` }).click();
      await parent.page.getByRole('tab', { name: 'Chores' }).click();
      await parent.page.getByRole('button', { name: 'Mark as done' }).click();
      await parent.page
        .getByRole('dialog')
        .getByRole('button', { name: 'Send', exact: true })
        .click();
      await expect(parent.page.getByText('No chores right now. Check back later.')).toBeVisible();

      // Kid A reconnects on Home: syncQueue() replays the tap, gets 409 cap_reached, and buffers
      // the refusal in memory (without Kid A visiting Chores).
      await shared.context.setOffline(false);
      await expect.poll(() => countIdbStore(shared.page, 'queue')).toBe(0);

      // Kid A signs out and Kid B signs in on the exact same SPA page (same JS module memory).
      await openProfileMenu(shared.page);
      await shared.page.getByRole('button', { name: 'Sign out' }).click();
      await expect(shared.page.getByLabel('Email address')).toBeVisible();

      const logOffset = getServerLogSize();
      await shared.page.getByLabel('Email address').fill(kidBUser.email);
      await shared.page.getByRole('button', { name: 'Send code' }).click();
      await expect(shared.page.getByText('Check your email')).toBeVisible();
      const code = await waitForLoginCode(kidBUser.email, logOffset);
      await shared.page.getByLabel('6-digit code').fill(code);
      await shared.page.getByRole('button', { name: 'Sign in' }).click();
      await expect(shared.page.getByRole('button', { name: 'Profile menu' })).toBeVisible();

      // Kid B opens Chores and must NOT see Kid A's refused chore banner.
      await shared.page.getByRole('tab', { name: 'Chores' }).click();
      await expect(shared.page.getByText('Secret chore', { exact: true })).toBeVisible();
      await expect(shared.page.getByText(/was not recorded/)).toHaveCount(0);
    } finally {
      await Promise.all([parent.context.close(), shared.context.close()]);
    }
  });

  test('keeps the same clientId on 502 retry so a committed write is not duplicated', async ({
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
    try {
      await navigateParent(parent.page, 'Home');
      await parent.page.getByRole('tab', { name: kidAUser.displayName }).click();

      const seenClientIds: string[] = [];
      let attempt = 0;
      let firstRealStatus: number | null = null;
      await parent.page.route('**/api/admin/kids/*/adjustments', async (route) => {
        attempt += 1;
        const body = route.request().postDataJSON() as { clientId?: string } | null;
        if (body?.clientId) seenClientIds.push(body.clientId);
        if (attempt === 1) {
          // Commit the write on the real Worker, then simulate a proxy 502 before the browser hears back.
          const realRes = await route.fetch();
          firstRealStatus = realRes.status();
          await route.fulfill({
            status: 502,
            contentType: 'application/json',
            body: JSON.stringify({ error: 'bad_gateway' }),
          });
          return;
        }
        await route.continue();
      });

      await parent.page.getByRole('button', { name: 'Add money' }).click();
      const dialog = parent.page.getByRole('dialog');
      await dialog.getByRole('button', { name: 'Bonus / gift' }).click();
      await dialog.getByLabel('Amount ($)').fill('5.00');
      await dialog.getByLabel('Reason').fill('Allowance');
      await dialog.getByRole('button', { name: 'Add money' }).click();

      // The 502 leaves the dialog open with an error; retrying must reuse the exact same clientId.
      await expect(dialog.getByText('Could not save that. Try again.')).toBeVisible();
      expect(firstRealStatus).toBe(201);
      await dialog.getByRole('button', { name: 'Add money' }).click();

      await expect(dialog).toHaveCount(0);
      expect(seenClientIds).toHaveLength(2);
      expect(seenClientIds[1]).toBe(seenClientIds[0]);
      // Balance must reflect a single $5.00 credit, never $10.00.
      await expect(parent.page.locator('.kid-balance')).toContainText('5.00');
    } finally {
      await parent.context.close();
    }
  });

  test('queues a blackholed chore submit after timeout instead of hanging indefinitely', async ({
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
    let releaseBlackhole: () => void = () => {};

    try {
      // Seed one chore via the parent UI.
      await navigateParent(parent.page, 'Manage chores');
      await parent.page.getByRole('button', { name: 'Add chore' }).click();
      const panel = parent.page.getByRole('complementary');
      await panel.getByLabel('Name').fill('Feed dog');
      await panel.getByRole('button', { name: '$1.00' }).click();
      await panel.getByRole('button', { name: kidAUser.displayName }).click();
      await panel.getByRole('button', { name: 'Save' }).click();
      await expect(parent.page.getByText('Feed dog', { exact: true })).toBeVisible();

      await kidA.page.getByRole('tab', { name: 'Chores' }).click();
      await expect(kidA.page.getByText('Feed dog', { exact: true })).toBeVisible();

      // Simulate a blackholed connection on the first submit: request never answers.
      let blockedOnce = false;
      const seenClientIds: string[] = [];
      await kidA.page.route('**/api/me/chores/*/submit', async (route) => {
        const body = route.request().postDataJSON() as { clientId?: string } | null;
        if (body?.clientId) seenClientIds.push(body.clientId);
        if (!blockedOnce) {
          blockedOnce = true;
          await new Promise<void>((resolve) => {
            releaseBlackhole = resolve;
          });
          await route.abort().catch(() => {});
          return;
        }
        await route.continue();
      });

      await kidA.page.getByRole('button', { name: 'I did it' }).click();
      await kidA.page
        .getByRole('dialog')
        .getByRole('button', { name: 'Send', exact: true })
        .click();

      // After SUBMIT_TIMEOUT_MS (8s), the tap must time out and queue locally instead of hanging.
      await expect.poll(() => countIdbStore(kidA.page, 'queue'), { timeout: 15_000 }).toBe(1);
      await kidA.page.getByRole('tab', { name: 'Pending' }).click();
      await expect(kidA.page.getByText('Feed dog', { exact: true })).toBeVisible();
      await expect(kidA.page.getByText('Waiting to send', { exact: true })).toBeVisible();

      // When connectivity resumes, the queued submit replays with the exact same clientId.
      releaseBlackhole();
      await kidA.page.evaluate(() => window.dispatchEvent(new Event('online')));
      await expect.poll(() => countIdbStore(kidA.page, 'queue')).toBe(0);
      await expect(kidA.page.getByText('Awaiting approval', { exact: true })).toBeVisible();
      expect(seenClientIds).toHaveLength(2);
      expect(seenClientIds[1]).toBe(seenClientIds[0]);
    } finally {
      releaseBlackhole();
      await Promise.all([parent.context.close(), kidA.context.close()]);
    }
  });
});
