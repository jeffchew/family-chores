// Service worker precache completeness and stale-chunk recovery tests. Permanent.
//
// Why it exists: if Vite splits shared modules out of the entry bundle and they miss the service
// worker precache, a deploy replaces those hashed chunks on Cloudflare (which falls back to
// text/html index.html) and the app boots into a blank white screen. Likewise, opening a lazy
// view (Insights / Assistant) after a deploy must show a recovery screen instead of unmounting
// the whole React root.
import { readFileSync } from 'node:fs';
import { posix, resolve } from 'node:path';
import { expect, test } from '@playwright/test';
import { openAs } from './helpers/app';
import { resetHousehold } from './helpers/db';

const DIST_CLIENT = resolve('dist/client');
const STATIC_IMPORT_RE =
  /(?:^|[;{}()\s])(?:import|export)\s*(?:[^"'`(\n;]+?\bfrom\s*)?["'](\.\/[^"']+\.js)["']/g;

test.describe('PWA precache and stale-chunk recovery', () => {
  test('service worker precaches every static boot asset referenced by index.html', () => {
    const html = readFileSync(resolve(DIST_CLIENT, 'index.html'), 'utf8');
    const sw = readFileSync(resolve(DIST_CLIENT, 'sw.js'), 'utf8');
    const headers = readFileSync(resolve(DIST_CLIENT, '_headers'), 'utf8');

    const bootAssets = new Set<string>();
    const queue: string[] = [];
    for (const m of html.matchAll(
      /<(?:script|link)\b[^>]*(?:src|href)=["']\/(assets\/[^"']+)["']/g,
    )) {
      const rel = m[1];
      if (rel && !bootAssets.has(rel)) {
        bootAssets.add(rel);
        queue.push(rel);
      }
    }

    while (queue.length > 0) {
      const rel = queue.shift()!;
      if (!rel.endsWith('.js')) continue;
      const code = readFileSync(resolve(DIST_CLIENT, rel), 'utf8');
      for (const m of code.matchAll(STATIC_IMPORT_RE)) {
        const spec = m[1];
        if (!spec) continue;
        const dep = posix.normalize(posix.join(posix.dirname(rel), spec));
        if (!bootAssets.has(dep)) {
          bootAssets.add(dep);
          queue.push(dep);
        }
      }
    }

    expect(bootAssets.size).toBeGreaterThan(1);
    for (const asset of bootAssets) {
      expect(sw, `sw.js must precache boot asset ${asset}`).toContain(asset);
    }

    expect(headers).toContain('/assets/*');
    expect(headers).toContain('immutable');
    expect(headers).toContain('/sw.js');
  });

  test('reloads cleanly offline from the active service worker precache', async ({
    browser,
    baseURL,
    viewport,
    isMobile,
    hasTouch,
  }) => {
    const url = baseURL ?? 'http://localhost:4173';
    const { kidA } = resetHousehold();
    const session = await openAs(browser, kidA, {
      baseURL: url,
      viewport,
      isMobile,
      hasTouch,
    });

    try {
      const { page, context } = session;
      // Wait for the service worker to install and take control on a fresh reload.
      await page.evaluate(async () => {
        await navigator.serviceWorker.ready;
      });
      await page.reload();
      await expect(page.locator('.kid-balance')).toBeVisible();
      const hasController = await page.evaluate(() => Boolean(navigator.serviceWorker.controller));
      expect(hasController).toBe(true);

      // Go offline and perform a full page reload: every static boot chunk must come from precache.
      await context.setOffline(true);
      await page.reload();

      await expect(page.locator('.kid-balance')).toBeVisible();
      await expect(page.getByText("You're offline.")).toBeVisible();
    } finally {
      await session.context.close();
    }
  });

  test('shows in-app recovery instead of a blank screen when a lazy Insights chunk is stale', async ({
    browser,
    baseURL,
    viewport,
    isMobile,
    hasTouch,
  }) => {
    const url = baseURL ?? 'http://localhost:4173';
    const { kidA } = resetHousehold();
    const session = await openAs(browser, kidA, {
      baseURL: url,
      viewport,
      isMobile,
      hasTouch,
    });

    try {
      const { page } = session;
      // Simulate Cloudflare SPA fallback returning index.html for a replaced hashed chunk after a deploy.
      await page.route('**/assets/KidInsights-*.js', (route) =>
        route.fulfill({
          status: 200,
          contentType: 'text/html; charset=utf-8',
          body: '<!doctype html><html><body>replaced by newer deploy</body></html>',
        }),
      );

      await page.getByRole('button', { name: 'Insights' }).click();

      // App shell stays mounted and offers Reload + Back instead of unmounting to a white screen.
      await expect(page.getByRole('banner', { name: 'Family Chores' })).toBeVisible();
      await expect(page.getByText('Could not open progress.')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Reload app' })).toBeVisible();

      await page.getByRole('button', { name: 'Back' }).click();
      await expect(page.locator('.kid-balance')).toBeVisible();
    } finally {
      await session.context.close();
    }
  });
});
