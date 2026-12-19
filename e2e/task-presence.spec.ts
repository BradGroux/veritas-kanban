import { test, expect } from '@playwright/test';
import { bypassAuth, cleanupRoutes, deleteTask, seedTestTask } from './helpers/auth';
test.use({ extraHTTPHeaders: {} });
test('connected browsers report overlapping edits without locking the task', async ({
  browser,
  page,
}) => {
  const other = await browser.newPage();
  await bypassAuth(page);
  await bypassAuth(other);
  const task = await seedTestTask(page, { title: 'Presence draft' });
  try {
    for (const tab of [page, other]) {
      await tab.goto('/');
      await tab.locator('[data-task-id="' + task.id + '"]').click();
    }
    const status = page.getByRole('status', { name: 'Task presence' });
    await expect(status).toContainText('1 online');
    await other.getByLabel('Task title', { exact: true }).fill('Revised draft');
    await expect(status).toContainText('1 editing');
    await expect(page.getByLabel('Task title', { exact: true })).toBeEditable();
    await other.close();
    await expect(status).toHaveText('Online');
  } finally {
    if (!other.isClosed()) await other.close();
    await cleanupRoutes(page);
    await deleteTask(page, String(task.id));
  }
});
