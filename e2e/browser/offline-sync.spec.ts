import { expect, test, type Page } from '@playwright/test';
import { newDevice, signIn, syncStatus, waitForServiceWorker } from './helpers';

const DAY = '2031-04-01';

async function addBullet(page: Page, text: string) {
  await page.getByRole('button', { name: /Write your first bullet|Add bullet/ }).first().click();
  const ed = page.locator('textarea.editor');
  await expect(ed).toBeFocused();
  await ed.fill(text);
  await ed.press('Escape');
}
const bullet = (page: Page, text: string) => page.locator('li.row .md', { hasText: text });

test('offline edit -> refresh while offline -> reconnect -> synced; a second device receives it', async ({ browser }) => {
  const A = await newDevice(browser);
  await signIn(A.page);
  await waitForServiceWorker(A.page); // app shell is now precached: the app can open with no network
  await A.page.goto(`/day/${DAY}`);
  await expect(A.page.getByText('Nothing here yet')).toBeVisible();

  // ---- go offline
  await A.ctx.setOffline(true);
  await expect(A.page.getByText("You're offline.")).toBeVisible();
  await expect(syncStatus(A.page)).toContainText('Offline');

  // ---- keep working: the edit is written locally, never blocked on the network
  await addBullet(A.page, 'written while offline');
  await expect(bullet(A.page, 'written while offline')).toBeVisible();
  await expect(syncStatus(A.page)).toContainText(/Offline · \d+ changes? saved on this device/);

  // ---- hard refresh with no network: the app AND the data are still there
  await A.page.reload();
  await expect(A.page.getByText("You're offline.")).toBeVisible();
  await expect(bullet(A.page, 'written while offline')).toBeVisible();

  // ---- reconnect: automatic sync, status moves to Synced with nothing pending
  await A.ctx.setOffline(false);
  await expect(syncStatus(A.page)).toContainText('Synced', { timeout: 20_000 });
  await expect(A.page.getByText("You're offline.")).toHaveCount(0);

  // ---- a second device (its own browser storage) receives the change
  const B = await newDevice(browser);
  await signIn(B.page);
  await B.page.goto(`/day/${DAY}`);
  await expect(bullet(B.page, 'written while offline')).toBeVisible();

  // ---- and live changes flow the other way via pull-by-cursor
  await B.page.locator('li.row .md', { hasText: 'written while offline' }).click();
  await B.page.locator('textarea.editor').press('Enter');
  await B.page.locator('textarea.editor').fill('added on device B');
  await B.page.locator('textarea.editor').press('Escape');
  await expect(syncStatus(B.page)).toContainText('Synced', { timeout: 20_000 });
  await A.page.getByRole('button', { name: 'Sync now' }).click();
  await expect(bullet(A.page, 'added on device B')).toBeVisible({ timeout: 15_000 });
  await A.ctx.close(); await B.ctx.close();
});

test('retry after a server error keeps the data and eventually syncs (no duplicates)', async ({ browser }) => {
  const A = await newDevice(browser);
  await signIn(A.page);
  await A.page.goto('/day/2031-04-02');
  // make the API fail for the next push, then recover
  let fail = true;
  await A.page.route('**/api/sync/push', (route) => (fail ? route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: { code: 'INTERNAL', message: 'Something went wrong' } }) }) : route.continue()));
  await addBullet(A.page, 'survives a server error');
  await expect(syncStatus(A.page)).toContainText('Sync error', { timeout: 15_000 });
  await expect(syncStatus(A.page)).toContainText(/will retry in \d+s/);
  await expect(bullet(A.page, 'survives a server error')).toBeVisible(); // still editable and visible
  fail = false;
  await A.page.getByRole('button', { name: 'Sync now' }).click();
  await expect(syncStatus(A.page)).toContainText('Synced', { timeout: 15_000 });
  // exactly one copy on the server
  const token = await A.page.evaluate(() => JSON.parse(localStorage.getItem('dks.session')!).token);
  const res = await A.page.request.get('/api/search?q=survives%20a%20server%20error', { headers: { authorization: `Bearer ${token}` } });
  expect((await res.json()).hits).toHaveLength(1);
  await A.ctx.close();
});

test('two devices edit the same bullet offline: later edit wins, the other text is kept and can be restored', async ({ browser }) => {
  const A = await newDevice(browser);
  const B = await newDevice(browser);
  await signIn(A.page);
  await A.page.goto('/day/2031-04-03');
  await addBullet(A.page, 'shared bullet');
  await expect(syncStatus(A.page)).toContainText('Synced', { timeout: 20_000 });
  await signIn(B.page);
  await B.page.goto('/day/2031-04-03');
  await expect(bullet(B.page, 'shared bullet')).toBeVisible();

  const edit = async (p: Page, from: string, to: string) => {
    await bullet(p, from).click();
    const ed = p.locator('textarea.editor');
    await expect(ed).toBeFocused();
    await ed.fill(to);
    await ed.press('Escape');
  };
  await A.ctx.setOffline(true);
  await B.ctx.setOffline(true);
  await edit(A.page, 'shared bullet', 'edited on A (earlier)');
  await B.page.waitForTimeout(30);
  await edit(B.page, 'shared bullet', 'edited on B (later)');

  await A.ctx.setOffline(false);
  await expect(syncStatus(A.page)).toContainText('Synced', { timeout: 20_000 });
  await B.ctx.setOffline(false);
  await expect(syncStatus(B.page)).toContainText('Synced', { timeout: 20_000 });
  await A.page.getByRole('button', { name: 'Sync now' }).click();

  // converged: both devices show the later edit
  await expect(bullet(A.page, 'edited on B (later)')).toBeVisible({ timeout: 15_000 });
  await expect(bullet(B.page, 'edited on B (later)')).toBeVisible();
  // A is told its text was replaced, and can restore it
  await expect(A.page.getByTestId('open-conflicts')).toContainText('1 conflict');
  await A.page.getByTestId('open-conflicts').click();
  const dialog = A.page.getByRole('dialog', { name: 'Sync conflicts' });
  await expect(dialog).toContainText('edited on A (earlier)');
  await dialog.getByRole('button', { name: 'Restore my version as a new bullet' }).click();
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(bullet(A.page, 'edited on A (earlier)')).toBeVisible();
  await expect(A.page.getByTestId('open-conflicts')).toHaveCount(0);
  // the restored bullet syncs to B too
  await expect(syncStatus(A.page)).toContainText('Synced', { timeout: 20_000 });
  await B.page.getByRole('button', { name: 'Sync now' }).click();
  await expect(bullet(B.page, 'edited on A (earlier)')).toBeVisible({ timeout: 15_000 });
  await A.ctx.close(); await B.ctx.close();
});

test('simulate-offline toggle behaves like a dropped network', async ({ page }) => {
  await signIn(page);
  await page.goto('/day/2031-04-04');
  await page.getByLabel('Simulate offline').check();
  await expect(syncStatus(page)).toContainText('Offline');
  await addBullet(page, 'toggle test');
  await expect(syncStatus(page)).toContainText(/Offline · \d+ changes? saved on this device/);
  await page.getByLabel('Simulate offline').uncheck();
  await expect(syncStatus(page)).toContainText('Synced', { timeout: 20_000 });
});
