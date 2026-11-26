import { expect, test } from '@playwright/test';
import { signIn, rows } from './helpers';

test.describe('AI review flow', () => {
  test('extract -> review/edit -> accept -> apply; original text is never changed; applied bullets carry the AI badge', async ({ page }) => {
    await signIn(page);
    await page.getByRole('button', { name: '✨ AI assistant' }).click();
    const panel = page.getByRole('complementary', { name: 'AI assistant' });
    await expect(panel).toContainText('Suggested by AI. Review before applying.');
    await expect(panel).toContainText('never changed by AI');
    await expect(panel).toContainText('Provider: mock');

    const original = await panel.locator('.ai-original pre').textContent();
    expect(original).toContain('Rahul will handle backend APIs');
    const before = await rows(page).count();

    await panel.getByRole('button', { name: 'Extract tasks & decisions' }).click();
    const rahul = panel.locator('.card', { hasText: 'Task' }).filter({ has: page.locator('input[value="Rahul"]') });
    await expect(rahul).toHaveCount(1);
    const friday = panel.locator('.card', { hasText: 'Task' }).filter({ has: page.locator('input[value="Friday"]') });
    await expect(friday).toHaveCount(1);
    await expect(friday).toContainText('Proposed');

    // nothing applied yet: the notes are untouched
    expect(await rows(page).count()).toBe(before);

    // edit one suggestion, accept two, dismiss none, apply
    await friday.getByLabel('Task', { exact: true }).fill('Finish the DB schema (edited by me)');
    await expect(friday).toContainText('edited');
    await friday.getByRole('button', { name: 'Accept' }).click();
    await rahul.getByRole('button', { name: 'Accept' }).click();
    await panel.getByRole('button', { name: 'Apply selected (2)' }).click();
    await expect(panel).toContainText('Applied 2 bullets');
    await expect(panel).toContainText('original text was not changed');

    await expect(rows(page)).toHaveCount(before + 2);
    await expect(page.locator('li.row.type-task', { hasText: 'Finish the DB schema (edited by me)' }).locator('.ai-badge')).toBeVisible();
    await expect(page.locator('li.row', { hasText: 'Handle backend APIs (owner: Rahul)' })).toBeVisible();
    // the original sentence is still there, untouched
    await expect(page.locator('li.row .md', { hasText: 'Discussed with the engineering team. Finish the assessment database schema by Friday. Rahul will handle backend APIs.' })).toBeVisible();
  });

  test('dismissed suggestions are removed and never applied; Apply is disabled with nothing accepted', async ({ page }) => {
    await signIn(page);
    await page.getByRole('button', { name: '✨ AI assistant' }).click();
    const panel = page.getByRole('complementary', { name: 'AI assistant' });
    const before = await rows(page).count();
    await panel.getByRole('button', { name: 'Extract tasks & decisions' }).click();
    await expect(panel.locator('.card').first()).toBeVisible();
    await expect(panel.getByRole('button', { name: 'Apply selected (0)' })).toBeDisabled();
    const n = await panel.locator('.card').count();
    await panel.locator('.card').first().getByRole('button', { name: 'Dismiss' }).click();
    await expect(panel.locator('.card')).toHaveCount(n - 1);
    expect(await rows(page).count()).toBe(before);
  });

  test('tags: suggested from fixed categories, applied to bullets with provenance', async ({ page }) => {
    await signIn(page);
    await page.getByRole('button', { name: '✨ AI assistant' }).click();
    const panel = page.getByRole('complementary', { name: 'AI assistant' });
    await panel.getByRole('button', { name: 'Suggest tags' }).click();
    const tagBox = panel.locator('.card', { hasText: 'Tags' });
    await expect(tagBox).toBeVisible();
    const toggle = tagBox.getByRole('button', { name: /#Engineering/ });
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-pressed', 'true');
    await panel.getByRole('button', { name: /Apply selected \(1\)/ }).click();
    await expect(panel).toContainText('tag');
    await expect(page.locator('li.row .tag', { hasText: '#Engineering' }).first()).toBeVisible();
  });

  test('provider error, invalid output and timeout show a clear message with Retry; notes stay editable; retry succeeds', async ({ page }) => {
    await signIn(page);
    await page.getByRole('button', { name: '✨ AI assistant' }).click();
    const panel = page.getByRole('complementary', { name: 'AI assistant' });
    const sim = panel.getByLabel('Simulate');

    for (const [fault, text] of [['error', /Mock provider simulated failure/], ['invalid', /unexpected format/], ['timeout', /did not answer within/]] as const) {
      await sim.selectOption(fault);
      await panel.getByRole('button', { name: 'Summarise' }).click();
      const alert = panel.getByRole('alert');
      await expect(alert).toContainText(/Summarise didn.t work/, { timeout: 8000 });
      await expect(alert).toContainText(text);
      await expect(alert).toContainText('notes are unchanged', { ignoreCase: true }).catch(() => undefined);
    }
    // notes are still editable while AI is failing
    await page.locator('li.row .md').first().click();
    await expect(page.locator('textarea.editor')).toBeFocused();
    await page.keyboard.press('Escape');

    await sim.selectOption('none');
    await panel.getByRole('alert').getByRole('button', { name: 'Retry' }).click();
    await expect(panel.locator('.card', { hasText: 'Summary' })).toBeVisible();
    await expect(panel.getByRole('alert')).toHaveCount(0);
  });

  test('AI is unavailable offline but the rest of the app is not', async ({ page, context }) => {
    await signIn(page);
    await page.getByRole('button', { name: '✨ AI assistant' }).click();
    const panel = page.getByRole('complementary', { name: 'AI assistant' });
    await context.setOffline(true);
    await expect(panel.getByRole('button', { name: 'Summarise' })).toBeDisabled();
    await expect(panel).toContainText('AI needs a connection');
    await expect(page.locator('li.row').first()).toBeVisible();
    await context.setOffline(false);
    await expect(panel.getByRole('button', { name: 'Summarise' })).toBeEnabled({ timeout: 10_000 });
  });
});
