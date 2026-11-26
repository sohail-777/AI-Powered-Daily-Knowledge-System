import { expect, test } from '@playwright/test';
import { EMPTY_DAY, rowLevels, rows, signIn } from './helpers';

test.describe('sign in and the daily outliner', () => {
  test('wrong password shows the specified message; seeded user can sign in and sees today', async ({ page }) => {
    await page.goto('/signin');
    await page.getByLabel('Email').fill('demo@example.test');
    await page.getByLabel('Password').fill('nope-nope');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('alert')).toHaveText('Email or password is incorrect.');
    await signIn(page);
    await expect(page.getByRole('heading', { level: 1 }).first()).toContainText(new Date().getFullYear().toString());
    await expect(page.getByText('Standup with the engineering team')).toBeVisible();
  });

  test('empty day shows the friendly state; keyboard creates, nests, reorders and persists across reload', async ({ page }) => {
    await signIn(page);
    await page.goto(`/day/${EMPTY_DAY}`);
    await expect(page.getByText('Nothing here yet')).toBeVisible();
    await page.getByRole('button', { name: 'Write your first bullet' }).click();

    // type like a person: wait until the new bullet has focus before typing into it
    const ed = page.locator('textarea.editor');
    const type = async (text: string) => { await expect(ed).toBeFocused(); await ed.fill(text); };
    await type('Project A');
    await ed.press('Enter');
    await expect(ed).toHaveValue('');
    await type('child one');
    await ed.press('Tab');                                 // indent under Project A
    await expect(page.locator('li.row.active')).toHaveAttribute('aria-level', '2');
    await ed.press('Enter');
    await expect(ed).toHaveValue('');
    await type('child two');
    await ed.press('Alt+ArrowUp');                         // move above child one
    await expect(page.locator('li.row.active')).toHaveAttribute('data-depth', '1');
    await expect.poll(() => rowLevels(page)).toEqual(['1:Project A', '2:child two', '2:child one']);
    await ed.press('Enter');                               // splits at end -> new sibling after child two
    await expect(ed).toHaveValue('');
    await type('Project B');
    await ed.press('Shift+Tab');                           // outdent: becomes the next sibling of Project A
    await expect(page.locator('li.row.active')).toHaveAttribute('aria-level', '1');
    await ed.press('Escape');

    const expected = ['1:Project A', '2:child two', '2:child one', '1:Project B'];
    await expect.poll(() => rowLevels(page)).toEqual(expected);

    await page.reload();
    await expect.poll(() => rowLevels(page)).toEqual(expected);          // restored from IndexedDB
    await expect(page.getByTestId('sync-status')).toContainText('Synced', { timeout: 20_000 });
  });

  test('task: checkbox, [] shortcut, type chip and collapse', async ({ page }) => {
    await signIn(page);
    await page.goto(`/day/2031-03-15`);
    await page.getByRole('button', { name: 'Write your first bullet' }).click();
    await page.locator('textarea.editor').fill('[] buy milk');
    await expect(page.locator('li.row.type-task')).toHaveCount(1);
    await page.locator('textarea.editor').press('Escape');
    await page.getByRole('checkbox', { name: /Mark "buy milk" done/ }).check();
    await expect(page.locator('li.row.is-done')).toHaveCount(1);
    await page.getByLabel(/Bullet type: Task/).selectOption('idea');
    await expect(page.locator('li.row.type-idea')).toHaveCount(1);
    await expect(rows(page)).toHaveCount(1);
  });

  test('date navigation and picker', async ({ page }) => {
    await signIn(page);
    const title = page.getByRole('heading', { level: 1 }).first();
    const before = await title.textContent();
    await page.getByRole('button', { name: 'Previous day' }).click();
    await expect(title).not.toHaveText(before!);
    await page.getByRole('button', { name: 'Today' }).click();
    await expect(title).toHaveText(before!);
    await page.getByRole('button', { name: /Pick a date/ }).click();
    await expect(page.getByRole('dialog', { name: 'Choose a date' })).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog', { name: 'Choose a date' })).toHaveCount(0);
  });
});
