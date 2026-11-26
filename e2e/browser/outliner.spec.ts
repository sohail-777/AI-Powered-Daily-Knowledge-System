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

test.describe('drag & drop, collapse, links', () => {
  test('drag reorders and re-parents bullets; collapse hides children; changes persist', async ({ page }) => {
    await signIn(page);
    await page.goto('/day/2031-06-01');
    await page.getByRole('button', { name: 'Write your first bullet' }).click();
    const ed = page.locator('textarea.editor');
    const type = async (t: string) => { await expect(ed).toBeFocused(); await ed.fill(t); };
    await type('One'); await ed.press('Enter'); await expect(ed).toHaveValue('');
    await type('Two'); await ed.press('Enter'); await expect(ed).toHaveValue('');
    await type('Three'); await ed.press('Escape');
    await expect.poll(() => rowLevels(page)).toEqual(['1:One', '1:Two', '1:Three']);

    // drag "Three" onto the top edge of "One" -> becomes first
    const handle = page.locator('li.row', { hasText: 'Three' }).locator('button.handle');
    await handle.dragTo(page.locator('li.row', { hasText: 'One' }).locator('.content'), { targetPosition: { x: 20, y: 2 } });
    await expect.poll(() => rowLevels(page)).toEqual(['1:Three', '1:One', '1:Two']);

    // drag "Two" into the middle of "One" -> becomes its child
    await page.locator('li.row', { hasText: 'Two' }).locator('button.handle').dragTo(page.locator('li.row', { hasText: 'One' }).locator('.content'));
    await expect.poll(() => rowLevels(page)).toEqual(['1:Three', '1:One', '2:Two']);

    // collapse chevron hides the child, expand brings it back
    await page.locator('li.row', { hasText: 'One' }).getByRole('button', { name: 'Collapse children' }).click();
    await expect(page.locator('li.row', { hasText: 'Two' })).toHaveCount(0);
    await page.reload();
    await expect.poll(() => rowLevels(page)).toEqual(['1:Three', '1:One']);            // collapsed state persisted
    await page.locator('li.row', { hasText: 'One' }).getByRole('button', { name: 'Expand children' }).click();
    await expect.poll(() => rowLevels(page)).toEqual(['1:Three', '1:One', '2:Two']);
  });

  test('a link bullet references another bullet and navigates to it', async ({ page }) => {
    await signIn(page);
    const d = new Date(); d.setDate(d.getDate() - 2);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    await page.goto(`/day/${key}`);
    const chip = page.locator('a.link-chip').first();
    await expect(chip).toContainText('Outliner keyboard shortcuts agreed');
    await chip.click();
    await expect(page).toHaveURL(/node=/);
    await expect(page.locator('li.row.flash, li.row').filter({ hasText: 'Outliner keyboard shortcuts agreed' }).first()).toBeVisible();
  });

  test('pick a link target for a new link bullet (works from local data)', async ({ page }) => {
    await signIn(page);
    await page.goto('/day/2031-06-02');
    await page.getByRole('button', { name: 'Write your first bullet' }).click();
    await page.locator('textarea.editor').fill('See the shortcut decision');
    await page.locator('textarea.editor').press('Escape');
    await page.getByLabel(/Bullet type: Text/).selectOption('link');
    await page.getByRole('button', { name: /Choose a bullet to link to/ }).click();
    const dialog = page.getByRole('dialog', { name: 'Link to a bullet' });
    await dialog.getByLabel('Search your notes').fill('keyboard shortcuts agreed');
    await dialog.getByRole('button', { name: /Outliner keyboard shortcuts agreed/ }).click();
    await expect(page.locator('a.link-chip')).toContainText('Outliner keyboard shortcuts agreed');
  });
});
