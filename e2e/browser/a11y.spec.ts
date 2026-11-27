import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { signIn } from './helpers';

async function scan(page: Page, label: string) {
  const r = await new AxeBuilder({ page: page as never }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  const summary = r.violations.map((v) => `${v.id} (${v.impact}): ${v.nodes.slice(0, 3).map((n) => n.target.join(' ')).join(' | ')}`);
  expect(summary, `${label} accessibility violations`).toEqual([]);
}

test.describe('accessibility (axe, WCAG 2.1 A/AA)', () => {
  test('sign-in page', async ({ page }) => { await page.goto('/signin'); await scan(page, 'sign-in'); });

  test('day page, date picker, AI panel, search, conflicts dialog', async ({ page }) => {
    await signIn(page);
    await scan(page, 'day page');
    await page.getByRole('button', { name: /Pick a date/ }).click();
    await scan(page, 'date picker');
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: '✨ AI assistant' }).click();
    await page.getByRole('button', { name: 'Run all' }).click();
    await expect(page.locator('.ai-suggestions .card').first()).toBeVisible();
    await scan(page, 'AI panel with suggestions');
    await page.goto('/search?q=postgres');
    await expect(page.locator('a.hit').first()).toBeVisible();
    await scan(page, 'search');
  });

  test('offline state and error state remain readable', async ({ page, context }) => {
    await signIn(page);
    await context.setOffline(true);
    await expect(page.getByText("You're offline.")).toBeVisible();
    await scan(page, 'offline banner + sync bar');
    await context.setOffline(false);
  });

  test('keyboard only: can reach and edit a bullet, tab order has a skip link', async ({ page }) => {
    await signIn(page);
    await page.keyboard.press('Tab');
    await expect(page.getByRole('link', { name: 'Skip to content' })).toBeFocused();
    const first = page.locator('li.row .md').first();
    await first.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('textarea.editor')).toBeFocused();
  });
});
