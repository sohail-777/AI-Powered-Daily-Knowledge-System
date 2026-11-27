import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

/** Opt-in: SCREENSHOTS=1 npx playwright test screenshots.spec.ts  -> docs/screenshots/*.png */
test.skip(!process.env['SCREENSHOTS'], 'set SCREENSHOTS=1 to regenerate docs/screenshots');
const out = (n: string) => `../docs/screenshots/${n}.png`;

test('capture screens', async ({ page, context, browser }) => {
  await page.setViewportSize({ width: 1280, height: 820 });
  await page.goto('/signin');
  await page.screenshot({ path: out('01-sign-in') });

  await signIn(page);
  await page.screenshot({ path: out('02-daily-outliner') });

  await page.getByRole('button', { name: /Pick a date/ }).click();
  await page.screenshot({ path: out('03-date-picker') });
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: '✨ AI assistant' }).click();
  await page.getByRole('button', { name: 'Run all' }).click();
  await expect(page.locator('.ai-suggestions .card').first()).toBeVisible();
  await page.locator('.ai-suggestions .card').first().getByRole('button', { name: 'Accept' }).click();
  await page.screenshot({ path: out('04-ai-review-panel') });
  await page.getByRole('complementary', { name: 'AI assistant' }).getByLabel('Simulate').selectOption('error');
  await page.getByRole('button', { name: 'Summarise' }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await page.screenshot({ path: out('05-ai-failure-retry') });
  await page.getByRole('button', { name: 'Close AI panel' }).click();

  await context.setOffline(true);
  await page.getByRole('button', { name: 'Previous day' }).click();
  await page.getByRole('button', { name: /Write your first bullet|Add bullet/ }).first().click();
  await page.locator('textarea.editor').fill('Written with no connection');
  await page.keyboard.press('Escape');
  await expect(page.getByTestId('sync-status')).toContainText('Offline');
  await page.screenshot({ path: out('06-offline-pending') });
  await context.setOffline(false);
  await expect(page.getByTestId('sync-status')).toContainText('Synced', { timeout: 20_000 });
  await page.screenshot({ path: out('07-synced') });

  await page.goto('/search?q=postgres&type=decision');
  await expect(page.locator('a.hit').first()).toBeVisible();
  await page.screenshot({ path: out('08-search') });

  const mobile = await browser.newContext({ viewport: { width: 390, height: 800 }, isMobile: true });
  const m = await mobile.newPage();
  await signIn(m);
  await m.screenshot({ path: out('09-mobile') });
});
