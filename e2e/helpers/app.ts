// Shared Playwright browser helpers: isolated authenticated contexts, responsive navigation,
// theme switching, and axe-core accessibility assertions. Permanent.
//
// Why it exists: multi-context tests open simultaneous sessions for a parent and both kids, and
// every test runs at both desktop and mobile viewports (docs/architecture.md section 9). Keeping
// navigation and axe checks in one helper prevents brittle copy-pasted selectors across specs.
import AxeBuilder from '@axe-core/playwright';
import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { createSessionCookie, type SeededUser } from './db';

/** An isolated browser context and page signed in as one household member. */
export interface UserSession {
  context: BrowserContext;
  page: Page;
  user: SeededUser;
}

/**
 * Creates a fresh, isolated BrowserContext pre-authenticated as `user` with the current test's
 * viewport and device settings, then navigates to `/` and waits for the signed-in shell.
 */
export async function openAs(
  browser: Browser,
  user: SeededUser,
  options: {
    baseURL: string;
    viewport?: { width: number; height: number } | null;
    isMobile?: boolean;
    hasTouch?: boolean;
  },
): Promise<UserSession> {
  const context = await browser.newContext({
    baseURL: options.baseURL,
    viewport: options.viewport ?? undefined,
    isMobile: options.isMobile,
    hasTouch: options.hasTouch,
  });
  await context.addCookies([createSessionCookie(user.id, options.baseURL)]);
  const page = await context.newPage();
  await page.goto('/');
  // Profile menu button is rendered only once GET /api/me succeeds and the app shell mounts.
  await expect(page.getByRole('button', { name: 'Profile menu' })).toBeVisible();
  return { context, page, user };
}

/**
 * Navigates to a parent page via the SideNav. On mobile viewports the SideNav is a slide-over
 * drawer behind the "Open menu" button; on desktop it stays open beside the content.
 */
export async function navigateParent(
  page: Page,
  label:
    | 'Home'
    | 'History & ledger'
    | 'Manage chores'
    | 'Manage rewards'
    | 'Challenges & badges'
    | 'Manage people'
    | 'App settings',
): Promise<void> {
  const openMenu = page.getByRole('button', { name: 'Open menu' });
  if (await openMenu.isVisible()) {
    await openMenu.click();
  }
  await page
    .getByRole('navigation', { name: 'Main menu' })
    .getByRole('link', { name: label })
    .click();
}

/** Opens the header profile menu popover. */
export async function openProfileMenu(page: Page): Promise<void> {
  const trigger = page.getByRole('button', { name: 'Profile menu' });
  const expanded = await trigger.getAttribute('aria-expanded');
  if (expanded !== 'true') {
    await trigger.click();
  }
}

/** Switches the UI between light (g10) and dark (g100) themes through the Profile menu. */
export async function setTheme(page: Page, theme: 'light' | 'dark'): Promise<void> {
  await openProfileMenu(page);
  const label = theme === 'light' ? 'Light' : 'Dark';
  // Carbon Labs ThemeSwitcher renders a tablist inside the "Theme" group.
  await page
    .getByRole('group', { name: 'Theme' })
    .getByRole('tab', { name: label, exact: true })
    .click();
  // Close the popover so it does not obscure the page under test.
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: 'Profile menu' })).toHaveAttribute(
    'aria-expanded',
    'false',
  );
}

/**
 * Runs an axe-core WCAG 2.0 / 2.1 Level A & AA audit on the current page (or an optional CSS
 * selector such as `[role="dialog"]` when a modal scrim dims inert background elements) and fails
 * with actionable node summaries if any violation is detected (docs/architecture.md section 9).
 */
export async function expectNoA11yViolations(
  page: Page,
  screenName: string,
  include?: string,
): Promise<void> {
  let builder = new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']);
  if (include) builder = builder.include(include);
  const results = await builder.analyze();

  const summary = results.violations.map((v) => {
    const targets = v.nodes.map((n) => n.target.join(' ')).join('; ');
    return `[${v.impact ?? 'unknown'}] ${v.id}: ${v.help} (${targets})`;
  });

  expect(summary, `Accessibility violations on "${screenName}"`).toEqual([]);
}
