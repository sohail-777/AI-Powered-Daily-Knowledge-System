import { expect, type BrowserContext, type Page } from '@playwright/test';

export const DEMO = { email: 'demo@example.test', password: 'demo-password-123' };

export async function signIn(page: Page) {
  await page.goto('/signin');
  await page.getByLabel('Email').fill(DEMO.email);
  await page.getByLabel('Password').fill(DEMO.password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page.getByRole('heading', { level: 1 }).first()).toContainText(/\d{4}/);
  await expect(page.getByTestId('sync-status')).toContainText('Synced', { timeout: 20_000 });
  await expect(page.locator('li.row').first()).toBeVisible(); // seeded page has rendered from the local store
}

export const syncStatus = (page: Page) => page.getByTestId('sync-status');

/** Wait until the service worker controls the page, so an offline reload can be served from the precache. */
export async function waitForServiceWorker(page: Page) {
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.reload();
  await page.waitForFunction(() => !!navigator.serviceWorker.controller);
}

export async function newDevice(browser: import('@playwright/test').Browser): Promise<{ ctx: BrowserContext; page: Page }> {
  const ctx = await browser.newContext();
  const page = await ctx.newPage();
  return { ctx, page };
}

/** A date far from the seeded days, so the page starts empty. */
export const EMPTY_DAY = '2031-03-14';
export const rows = (page: Page) => page.locator('li.row');
export const rowLevels = (page: Page) => rows(page).evaluateAll((els) => els.map((e) => `${e.getAttribute('aria-level')}:${(e.querySelector('textarea') as HTMLTextAreaElement | null)?.value ?? (e.querySelector('.md')?.textContent ?? '')}`));
