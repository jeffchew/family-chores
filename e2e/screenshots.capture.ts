// Synthetic README screenshot capture suite (ADR 0038). Permanent.
// Run by `npm run screenshots` (`playwright.screenshots.config.ts`).
//
// Why it exists: public documentation needs crisp light-mode and dark-mode screenshots at desktop
// and mobile widths with zero real household PII. This script resets the isolated local E2E
// database, seeds a fictional household (Alex, Maya, Leo) via the real Worker API, captures
// representative screens, encodes them to optimized `.webp` via headless Chromium's canvas, and
// saves one `.png` hero image for the README.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test, type APIRequestContext, type Browser, type Page } from '@playwright/test';
import { openAs, setTheme } from './helpers/app';
import { resetHousehold, updateE2eDb, type SeededUser } from './helpers/db';

const OUT_DIR = resolve('docs/screenshots');
const WEBP_QUALITY = 0.82;
const SECONDS_PER_DAY = 86_400;

const DESKTOP = { viewport: { width: 1280, height: 800 }, isMobile: false, hasTouch: false };
const MOBILE = { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true };

// Formats a local YYYY-MM-DD date offset by `deltaDays` from today (America/New_York default).
function isoDayOffset(deltaDays: number): string {
  const date = new Date(Date.now() + deltaDays * SECONDS_PER_DAY * 1000);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/New_York',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const year = parts.find((p) => p.type === 'year')?.value ?? '2026';
  const month = parts.find((p) => p.type === 'month')?.value ?? '01';
  const day = parts.find((p) => p.type === 'day')?.value ?? '01';
  return `${year}-${month}-${day}`;
}

// Performs an authenticated JSON API call using a Playwright context's session cookie + Origin.
async function apiJson<T>(
  request: APIRequestContext,
  baseURL: string,
  method: 'GET' | 'POST' | 'PUT' | 'PATCH',
  path: string,
  data?: unknown,
): Promise<T> {
  const res = await request.fetch(path, {
    method,
    headers: {
      Origin: baseURL,
      ...(data !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    data: data !== undefined ? JSON.stringify(data) : undefined,
  });
  const text = await res.text();
  if (!res.ok()) {
    throw new Error(`API ${method} ${path} failed (${res.status()}): ${text}`);
  }
  return (text ? JSON.parse(text) : {}) as T;
}

// Converts a PNG buffer to WebP using Chromium's native canvas encoder (avoids extra npm binaries).
async function pngToWebp(encoderPage: Page, pngBuffer: Buffer): Promise<Buffer> {
  const pngDataUrl = `data:image/png;base64,${pngBuffer.toString('base64')}`;
  const webpDataUrl = await encoderPage.evaluate(
    async ({ src, quality }) => {
      const img = new Image();
      img.src = src;
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('Could not acquire 2D canvas context');
      ctx.drawImage(img, 0, 0);
      return canvas.toDataURL('image/webp', quality);
    },
    { src: pngDataUrl, quality: WEBP_QUALITY },
  );
  const prefix = 'data:image/webp;base64,';
  if (!webpDataUrl.startsWith(prefix)) {
    throw new Error(`Expected WebP data URL, got ${webpDataUrl.slice(0, 40)}`);
  }
  return Buffer.from(webpDataUrl.slice(prefix.length), 'base64');
}

// Captures a crisp viewport screenshot, saves optimized `.webp`, and optionally writes `.png` hero.
async function saveShot(
  page: Page,
  encoderPage: Page,
  name: string,
  options?: { alsoPngAs?: string },
): Promise<void> {
  // Let web fonts, charts, and badge images settle and avoid hovering/focused outlines.
  await page.evaluate(async () => {
    await document.fonts.ready;
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
  });
  await page.waitForTimeout(350);

  const png = await page.screenshot({ animations: 'disabled', caret: 'hide' });
  const webp = await pngToWebp(encoderPage, png);
  writeFileSync(join(OUT_DIR, `${name}.webp`), webp);

  if (options?.alsoPngAs) {
    writeFileSync(join(OUT_DIR, `${options.alsoPngAs}.png`), png);
  }
}

// Seeds a realistic synthetic household (Alex, Maya, Leo) via real HTTP routes + minimal date polish.
async function seedShowcaseHousehold(
  browser: Browser,
  baseURL: string,
): Promise<{ parent: SeededUser; maya: SeededUser; leo: SeededUser }> {
  const {
    parent,
    kidA: maya,
    kidB: leo,
  } = resetHousehold({
    parent: { displayName: 'Alex', email: 'alex@example.test' },
    kidA: { displayName: 'Maya', email: 'maya@example.test' },
    kidB: { displayName: 'Leo', email: 'leo@example.test' },
  });

  const parentSession = await openAs(browser, parent, { baseURL, ...DESKTOP });
  const mayaSession = await openAs(browser, maya, { baseURL, ...DESKTOP });
  const leoSession = await openAs(browser, leo, { baseURL, ...DESKTOP });

  try {
    const pReq = parentSession.context.request;
    const mReq = mayaSession.context.request;
    const lReq = leoSession.context.request;

    // 1. Seed four completed weeks of prior chore earnings ($50.00 total) so Maya can fund
    // Savings, Time Vaults, and Rewards, and so the Goal forecast has 4 weeks of affordable history.
    const mayaPriorWeeks: Array<{ id: number; daysAgo: number }> = [];
    for (const [i, [amountCents, daysAgo]] of (
      [
        [1200, 35],
        [1250, 28],
        [1300, 21],
        [1250, 14],
      ] as const
    ).entries()) {
      const adj = await apiJson<{ id: number }>(
        pReq,
        baseURL,
        'POST',
        `/api/admin/kids/${maya.id}/adjustments`,
        {
          clientId: `seed-maya-opening-balance-0${i + 1}`,
          direction: 'add',
          amountCents,
          reason: 'Prior chore earnings',
          note: i === 3 ? 'Carried over from last month' : undefined,
          category: 'bonus',
        },
      );
      mayaPriorWeeks.push({ id: adj.id, daysAgo });
    }
    await apiJson(pReq, baseURL, 'POST', `/api/admin/kids/${leo.id}/adjustments`, {
      clientId: 'seed-leo-opening-balance-01',
      direction: 'add',
      amountCents: 1850,
      reason: 'Prior chore earnings',
      category: 'bonus',
    });

    // 2. Create realistic chores covering daily, weekly, tiered, and weekly-streak habits.
    const reading = await apiJson<{ id: number }>(pReq, baseURL, 'POST', '/api/admin/chores', {
      title: 'Reading',
      description: 'Read for 20 minutes before bedtime',
      valueCents: 50,
      maxPerPeriod: 1,
      icon: 'book',
      category: 'learning',
      weeklyTargetDays: 5,
      weeklyBonusCents: 100,
      streakTheme: 'reading',
      kind: 'recurring',
      cadence: { type: 'daily' },
      kidIds: [maya.id, leo.id],
    });
    const piano = await apiJson<{ id: number }>(pReq, baseURL, 'POST', '/api/admin/chores', {
      title: 'Practice piano',
      description: '15 minutes of scales and current song',
      valueCents: 100,
      maxPerPeriod: 1,
      icon: 'music',
      category: 'learning',
      weeklyTargetDays: 5,
      weeklyBonusCents: 150,
      streakTheme: 'piano',
      kind: 'recurring',
      cadence: { type: 'daily' },
      kidIds: [maya.id],
    });
    const dishwasher = await apiJson<{ id: number }>(pReq, baseURL, 'POST', '/api/admin/chores', {
      title: 'Empty dishwasher',
      description: 'Unload dishes and put them away neatly',
      valueCents: 75,
      maxPerPeriod: 1,
      icon: 'restaurant-fine',
      category: 'kitchen',
      tiers: [
        { label: 'Half load', valueCents: 75 },
        { label: 'Full load', valueCents: 150 },
      ],
      kind: 'recurring',
      cadence: { type: 'daily' },
      kidIds: [maya.id, leo.id],
    });
    const makeBed = await apiJson<{ id: number }>(pReq, baseURL, 'POST', '/api/admin/chores', {
      title: 'Make bed',
      description: 'Straighten sheets and pillows after waking up',
      valueCents: 50,
      maxPerPeriod: 1,
      icon: 'home',
      category: 'personal',
      kind: 'recurring',
      cadence: { type: 'daily' },
      kidIds: [maya.id, leo.id],
    });
    const feedDog = await apiJson<{ id: number }>(pReq, baseURL, 'POST', '/api/admin/chores', {
      title: 'Feed the dog',
      description: 'Measure kibble and refresh water bowl',
      valueCents: 75,
      maxPerPeriod: 1,
      icon: 'cookie',
      category: 'household',
      kind: 'recurring',
      cadence: { type: 'daily' },
      kidIds: [maya.id, leo.id],
    });
    await apiJson<{ id: number }>(pReq, baseURL, 'POST', '/api/admin/chores', {
      title: 'Take out recycling',
      description: 'Rinse containers and carry bin to the garage',
      valueCents: 100,
      maxPerPeriod: 1,
      icon: 'recycle',
      category: 'cleaning',
      kind: 'recurring',
      cadence: { type: 'weekly' },
      kidIds: [maya.id, leo.id],
    });
    await apiJson<{ id: number }>(pReq, baseURL, 'POST', '/api/admin/chores', {
      title: 'Tidy study desk',
      description: 'Put away books, pencils, and homework folders',
      valueCents: 75,
      maxPerPeriod: 1,
      icon: 'clean',
      category: 'cleaning',
      kind: 'recurring',
      cadence: { type: 'daily' },
      kidIds: [maya.id, leo.id],
    });

    // 3. Create rewards in the shop.
    const movieNight = await apiJson<{ id: number }>(pReq, baseURL, 'POST', '/api/admin/rewards', {
      title: 'Movie night pick',
      description: 'Choose Friday night movie and popcorn flavor',
      priceCents: 300,
      dailyLimit: 1,
      icon: 'game-console',
      sound: 'fanfare',
      kidIds: [maya.id, leo.id],
    });
    const screenTime = await apiJson<{ id: number }>(pReq, baseURL, 'POST', '/api/admin/rewards', {
      title: 'Extra 30 min screen time',
      description: 'Weekend gaming or tablet bonus session',
      priceCents: 200,
      dailyLimit: 2,
      icon: 'keyboard',
      sound: 'coin',
      kidIds: [maya.id, leo.id],
    });
    await apiJson<{ id: number }>(pReq, baseURL, 'POST', '/api/admin/rewards', {
      title: 'Ice cream trip',
      description: 'Two scoops at the neighborhood creamery',
      priceCents: 500,
      dailyLimit: 1,
      icon: 'cookie',
      sound: 'celebrate',
      kidIds: [maya.id, leo.id],
    });
    await apiJson<{ id: number }>(pReq, baseURL, 'POST', '/api/admin/rewards', {
      title: 'Stay up 30 min late',
      description: 'Valid on Friday or Saturday night',
      priceCents: 400,
      dailyLimit: 1,
      icon: 'home',
      sound: 'treasure',
      kidIds: [maya.id, leo.id],
    });

    // 4. Create chore badges and a countdown challenge so Achievements looks vibrant.
    await apiJson(pReq, baseURL, 'POST', '/api/admin/chore-badges', {
      templateId: reading.id,
      metric: 'total_completions',
      seasonLabel: 'Spring',
      tiers: [
        {
          title: 'Bookworm I',
          description: 'Complete your first reading session',
          threshold: 1,
          bonusCents: 50,
          icon: 'badge-2027-winter-reading-1',
        },
        {
          title: 'Bookworm II',
          description: 'Complete 5 reading sessions',
          threshold: 5,
          bonusCents: 150,
          icon: 'badge-2027-winter-reading-2',
        },
      ],
    });
    await apiJson(pReq, baseURL, 'POST', '/api/admin/chore-badges', {
      templateId: dishwasher.id,
      metric: 'total_completions',
      seasonLabel: 'Spring',
      tiers: [
        {
          title: 'Dish Helper I',
          description: 'Unload the dishwasher 3 times',
          threshold: 3,
          bonusCents: 100,
          icon: 'badge-2027-winter-dishes-1',
        },
      ],
    });
    await apiJson(pReq, baseURL, 'POST', '/api/admin/challenges', {
      title: 'Spring Chore Sprint',
      description: 'Team up on daily chores before the weekend',
      startsOn: isoDayOffset(0),
      endsOn: isoDayOffset(10),
      targetCount: 6,
      bonusCents: 300,
      icon: 'badge-2026-christmas-challenge',
      choreIds: [reading.id, piano.id, dishwasher.id, makeBed.id, feedDog.id],
    });

    // 5. Maya submits chores: approve two (for balance/history/badge), leave two pending for Parent Home.
    const mayaChores = await apiJson<{ chores: { id: number; title: string }[] }>(
      mReq,
      baseURL,
      'GET',
      '/api/me/chores',
    );
    const findMayaChore = (title: string): number => {
      const found = mayaChores.chores.find((c) => c.title === title);
      if (!found) throw new Error(`Missing Maya chore: ${title}`);
      return found.id;
    };

    const readingSub = await apiJson<{ id: number }>(
      mReq,
      baseURL,
      'POST',
      `/api/me/chores/${findMayaChore('Reading')}/submit`,
      {
        clientId: 'seed-maya-reading-sub-01',
        comment: 'Finished two chapters of Percy Jackson',
      },
    );
    await apiJson(pReq, baseURL, 'POST', `/api/admin/submissions/${readingSub.id}/approve`, {
      comment: 'Awesome focus tonight!',
    });

    const bedSub = await apiJson<{ id: number }>(
      mReq,
      baseURL,
      'POST',
      `/api/me/chores/${findMayaChore('Make bed')}/submit`,
      { clientId: 'seed-maya-make-bed-sub-01' },
    );
    await apiJson(pReq, baseURL, 'POST', `/api/admin/submissions/${bedSub.id}/approve`, {
      comment: 'Nice and tidy',
    });

    await apiJson(
      mReq,
      baseURL,
      'POST',
      `/api/me/chores/${findMayaChore('Empty dishwasher')}/submit`,
      {
        clientId: 'seed-maya-dishwasher-sub-01',
        tierLabel: 'Full load',
        comment: 'Put away all the pots and pans too',
      },
    );
    await apiJson(mReq, baseURL, 'POST', `/api/me/chores/${findMayaChore('Feed the dog')}/submit`, {
      clientId: 'seed-maya-feed-dog-sub-01',
      comment: 'Refilled the water bowl',
    });

    // Leo submits one chore so both kids have realistic activity on Parent Home.
    const leoChores = await apiJson<{ chores: { id: number; title: string }[] }>(
      lReq,
      baseURL,
      'GET',
      '/api/me/chores',
    );
    const leoBed = leoChores.chores.find((c) => c.title === 'Make bed');
    if (leoBed) {
      await apiJson(lReq, baseURL, 'POST', `/api/me/chores/${leoBed.id}/submit`, {
        clientId: 'seed-leo-make-bed-sub-01',
        comment: 'Even fluffed the pillows',
      });
    }

    // 6. Claim Maya's unlocked Bookworm I badge so Achievements shows both earned & in-progress badges.
    const achievements = await apiJson<{
      badges: { id: number; title: string; status: string }[];
    }>(mReq, baseURL, 'GET', '/api/me/achievements');
    const readyBadge = achievements.badges.find(
      (b) => b.title === 'Bookworm I' && b.status === 'claimable',
    );
    if (readyBadge) {
      await apiJson(mReq, baseURL, 'POST', `/api/me/achievements/claim-badge/${readyBadge.id}`, {});
    }

    // 7. Maya funds Savings ($20.00 across 4 weekly deposits) and opens two Time Vault CDs
    // ($10/30d and $5/14d), then sets a Savings Goal for a new scooter.
    const mayaDeposits: Array<{ clientId: string; daysAgo: number }> = [
      { clientId: 'seed-maya-savings-dep-01', daysAgo: 33 },
      { clientId: 'seed-maya-savings-dep-02', daysAgo: 26 },
      { clientId: 'seed-maya-savings-dep-03', daysAgo: 19 },
      { clientId: 'seed-maya-savings-dep-04', daysAgo: 12 },
    ];
    for (const dep of mayaDeposits) {
      await apiJson(mReq, baseURL, 'POST', '/api/me/savings/deposit', {
        amountCents: 500,
        clientId: dep.clientId,
      });
    }
    const cd30 = await apiJson<{ id: number }>(mReq, baseURL, 'POST', '/api/me/investments', {
      principalCents: 1000,
      durationDays: 30,
      source: 'spendable',
      clientId: 'seed-maya-cd-30d-01',
    });
    const cd14 = await apiJson<{ id: number }>(mReq, baseURL, 'POST', '/api/me/investments', {
      principalCents: 500,
      durationDays: 14,
      source: 'spendable',
      clientId: 'seed-maya-cd-14d-01',
    });
    await apiJson(mReq, baseURL, 'POST', '/api/me/goal', {
      kind: 'amount',
      title: 'New scooter',
      targetCents: 8000,
      targetDate: isoDayOffset(45),
      clientId: 'seed-maya-goal-01',
    });

    // 8. Maya buys Movie night pick (approved) and requests Extra screen time (pending on Parent Home).
    const movieReq = await apiJson<{ id: number }>(
      mReq,
      baseURL,
      'POST',
      `/api/me/rewards/${movieNight.id}/request`,
      {
        clientId: 'seed-maya-movie-buy-01',
        comment: 'Can we watch How to Train Your Dragon?',
      },
    );
    await apiJson(pReq, baseURL, 'POST', `/api/admin/redemptions/${movieReq.id}/approve`, {
      comment: 'Popcorn is ready!',
    });
    await apiJson(mReq, baseURL, 'POST', `/api/me/rewards/${screenTime.id}/request`, {
      clientId: 'seed-maya-screen-buy-01',
      comment: 'For Saturday afternoon',
    });

    // 9. Backdate prior earnings, Savings deposits, and Time Vaults so progress bars, ready
    // weekly interest, and the 8-week Goal forecast show naturally.
    updateE2eDb((db) => {
      for (const week of mayaPriorWeeks) {
        const shift = week.daysAgo * SECONDS_PER_DAY;
        db.prepare('UPDATE adjustments SET created_at = created_at - ? WHERE id = ?').run(
          shift,
          week.id,
        );
        db.prepare(
          "UPDATE point_ledger SET created_at = created_at - ? WHERE ref_type = 'adjustment' AND ref_id = ?",
        ).run(shift, week.id);
      }
      for (const dep of mayaDeposits) {
        db.prepare(
          "UPDATE savings_ledger SET created_at = created_at - ? WHERE kid_id = ? AND ref_type = 'savings_transfer' AND ref_id = ?",
        ).run(dep.daysAgo * SECONDS_PER_DAY, maya.id, dep.clientId);
      }
      db.prepare(
        'UPDATE investments SET created_at = created_at - ?, matures_at = matures_at - ? WHERE id = ?',
      ).run(12 * SECONDS_PER_DAY, 12 * SECONDS_PER_DAY, cd30.id);
      db.prepare(
        'UPDATE investments SET created_at = created_at - ?, matures_at = matures_at - ? WHERE id = ?',
      ).run(6 * SECONDS_PER_DAY, 6 * SECONDS_PER_DAY, cd14.id);
    });
  } finally {
    await parentSession.context.close();
    await mayaSession.context.close();
    await leoSession.context.close();
  }

  return { parent, maya, leo };
}

test('capture light and dark screenshots for desktop and mobile', async ({ browser, baseURL }) => {
  if (!baseURL) throw new Error('baseURL is required');
  mkdirSync(OUT_DIR, { recursive: true });

  const { parent, maya } = await seedShowcaseHousehold(browser, baseURL);

  // Dedicated blank page used solely for PNG -> WebP encoding via Chromium's native canvas.
  const encoderContext = await browser.newContext();
  const encoderPage = await encoderContext.newPage();

  const viewports = [
    { key: 'desktop', config: DESKTOP },
    { key: 'mobile', config: MOBILE },
  ] as const;
  const themes = ['light', 'dark'] as const;

  try {
    for (const vp of viewports) {
      const parentSession = await openAs(browser, parent, { baseURL, ...vp.config });
      const mayaSession = await openAs(browser, maya, { baseURL, ...vp.config });

      try {
        for (const theme of themes) {
          const suffix = `${theme}-${vp.key}`;

          // 1. Parent Home (pending approvals for Maya: chores + reward request)
          await setTheme(parentSession.page, theme);
          await parentSession.page.getByRole('tab', { name: 'Maya' }).click();
          await expect(parentSession.page.getByText('Feed the dog', { exact: true })).toBeVisible();
          await saveShot(parentSession.page, encoderPage, `parent-home-${suffix}`, {
            alsoPngAs: vp.key === 'desktop' && theme === 'light' ? 'hero' : undefined,
          });

          // 2. Kid Chores (Maya's daily & weekly chore list + spendable/savings/vaults header)
          await setTheme(mayaSession.page, theme);
          await mayaSession.page.getByRole('tab', { name: 'Chores' }).click();
          await expect(mayaSession.page.getByText('Practice piano', { exact: true })).toBeVisible();
          await saveShot(mayaSession.page, encoderPage, `kid-chores-${suffix}`);

          // 3. Rewards Shop (Maya's rewards catalog with pending & approved items)
          await mayaSession.page.getByRole('tab', { name: 'Rewards' }).click();
          await expect(mayaSession.page.getByText('Ice cream trip', { exact: true })).toBeVisible();
          await saveShot(mayaSession.page, encoderPage, `rewards-shop-${suffix}`);

          // 4. Savings account (Maya's Savings balance, ready weekly interest & tracker)
          await mayaSession.page.getByRole('tab', { name: 'Investments' }).click();
          await expect(mayaSession.page.getByText(/Savings/i).first()).toBeVisible();
          await expect(mayaSession.page.getByText(/weekly interest/i).first()).toBeVisible();
          await saveShot(mayaSession.page, encoderPage, `savings-vaults-${suffix}`);

          // 4b. Time Vault CDs sub-tab (active 14-day and 30-day vaults with countdowns)
          await mayaSession.page.getByRole('tab', { name: /Time vaults/i }).click();
          await expect(mayaSession.page.getByText('$10.00').first()).toBeVisible();
          await saveShot(mayaSession.page, encoderPage, `time-vaults-${suffix}`);

          // 4c. Savings Goal sub-tab (Maya's progress ring, what-if readout, and forecast chart)
          await mayaSession.page.getByRole('tab', { name: 'Goal', exact: true }).click();
          await expect(mayaSession.page.locator('.goal-ring-title')).toHaveText('New scooter');
          await expect(mayaSession.page.locator('.goal-chart-wrap svg').first()).toBeVisible();
          await saveShot(mayaSession.page, encoderPage, `savings-goal-${suffix}`);
          await mayaSession.page.locator('.goal-chart-wrap').scrollIntoViewIfNeeded();
          await saveShot(mayaSession.page, encoderPage, `savings-goal-chart-${suffix}`);
          await mayaSession.page.evaluate(() => window.scrollTo(0, 0));
          // Switch back to Savings sub-tab for the next theme pass.
          await mayaSession.page.getByRole('tab', { name: /Savings/i }).click();

          // 5. Achievements & Streaks (Maya's My progress -> Achievements)
          await mayaSession.page.getByRole('button', { name: 'Insights' }).click();
          await mayaSession.page.getByRole('tab', { name: 'Achievements' }).click();
          await expect(
            mayaSession.page.getByText('Spring Chore Sprint', { exact: true }),
          ).toBeVisible();
          await saveShot(mayaSession.page, encoderPage, `achievements-${suffix}`);

          // Close Insights overlay before the next theme pass so KidScreens tabs are visible again.
          await mayaSession.page.getByRole('button', { name: /Back/i }).click();
          await expect(mayaSession.page.getByRole('tab', { name: 'Chores' })).toBeVisible();
        }
      } finally {
        await parentSession.context.close();
        await mayaSession.context.close();
      }
    }
  } finally {
    await encoderContext.close();
  }
});
