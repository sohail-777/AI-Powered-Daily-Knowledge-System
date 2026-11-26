import { expect, test } from '@playwright/test';
import { signIn } from './helpers';

test.describe('search and filters', () => {
  test('keyword + type + tag + date filters combine; empty state; hit opens the day with the bullet highlighted', async ({ page }) => {
    await signIn(page);
    await page.goto('/search');
    const results = page.getByTestId('search-results');
    await expect(results).toContainText('Type a word');

    await page.getByLabel('Keyword').fill('postgres');
    await expect(results.locator('a.hit').first()).toBeVisible();
    await expect(results).toContainText('on the server (PostgreSQL)');
    const all = await results.locator('a.hit').count();
    expect(all).toBeGreaterThanOrEqual(2);
    await expect(results.locator('mark').first()).toHaveText(/postgres/i);

    await page.getByLabel('Type').selectOption('decision');
    await expect.poll(() => results.locator('a.hit').count()).toBeGreaterThanOrEqual(1);
    await page.getByLabel('Tag').selectOption('Engineering');
    await expect.poll(() => results.locator('a.hit').count()).toBeGreaterThanOrEqual(1);
    await page.getByLabel('From').fill('2026-11-06');
    await page.getByLabel('To').fill('2026-11-06');
    await expect(results.locator('a.hit')).toHaveCount(1);
    await expect(results.locator('a.hit')).toContainText('Select PostgreSQL');

    await page.getByLabel('Keyword').fill('zzzz-nothing');
    await expect(results).toContainText('No notes match');
    await expect(results).toContainText('Try a wider date range or remove a filter');
    await results.getByRole('button', { name: 'Clear filters' }).click();
    await expect(results).toContainText('Type a word');

    await page.getByLabel('Keyword').fill('Select PostgreSQL');
    await results.locator('a.hit', { hasText: /2026-11-06/ }).click();
    await expect(page).toHaveURL(/\/day\/2026-11-06/);
    await expect(page.locator('li.row.flash')).toContainText('Select PostgreSQL');
  });

  test('search keeps working offline (served from this device) and finds not-yet-synced bullets', async ({ page, context }) => {
    await signIn(page);
    await page.goto('/day/2031-05-01');
    await context.setOffline(true);
    await page.getByRole('button', { name: 'Write your first bullet' }).click();
    await page.locator('textarea.editor').fill('quokka sighting offline');
    await page.keyboard.press('Escape');
    await page.getByRole('link', { name: 'Search' }).click();
    await page.getByLabel('Keyword').fill('quokka');
    const results = page.getByTestId('search-results');
    await expect(results).toContainText('searched on this device');
    await expect(results.locator('a.hit')).toHaveCount(1);
    await context.setOffline(false);
  });
});
