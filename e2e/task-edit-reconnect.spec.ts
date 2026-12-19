import { expect, test } from '@playwright/test';
import { bypassAuth, cleanupRoutes, seedTestTask, deleteTask } from './helpers/auth';

test('offline draft needs review after another client changes the task', async ({
  page,
  browser,
  baseURL,
}) => {
  const peer = await browser.newPage({ baseURL });
  const task = await seedTestTask(page, { title: 'Review copy' });
  const id = String(task.id);
  try {
    for (const client of [page, peer]) {
      await bypassAuth(client);
      await client.goto('/');
      await client.locator('[data-task-id="' + id + '"]').click();
      await expect(client.getByLabel('Task title', { exact: true })).toHaveValue('Review copy');
    }
    const title = page.getByLabel('Task title', { exact: true });
    const saved = (client: typeof page) =>
      client.waitForResponse(
        (r) => r.url().endsWith('/tasks/' + id) && r.request().method() === 'PATCH'
      );
    await page.context().setOffline(true);
    await expect.poll(() => page.evaluate(() => navigator.onLine)).toBe(false);
    await title.fill('My draft');
    const change = saved(peer);
    await peer.getByLabel('Task title', { exact: true }).fill('Shared title');
    expect((await change).status()).toBe(200);
    await page.context().setOffline(false);
    await expect(page.getByText('Update needs review')).toBeVisible();
    const panel = page.getByLabel('Compare edits');
    await expect(panel).toContainText('Shared title');
    await expect(panel).toContainText('My draft');
    const retry = saved(page);
    await page.getByRole('button', { name: /Retry preserved edits/ }).click();
    expect((await retry).status()).toBe(200);
    await expect(page.getByText('Update needs review')).toBeHidden();
    await peer.reload();
    await expect(peer.locator('[data-task-id="' + id + '"]')).toContainText('My draft');
  } finally {
    await page.context().setOffline(false);
    await peer.close();
    await cleanupRoutes(page);
    await deleteTask(page, id);
  }
});
