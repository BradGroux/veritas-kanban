import { test, expect } from '@playwright/test';
import { bypassAuth, cleanupRoutes, seedTestTask, deleteTask } from './helpers/auth';

test('keeps a display-only execution reference across Cards, List and Run', async ({ page }) => {
  await bypassAuth(page);
  const task = await seedTestTask(page, { title: 'Run check', type: 'code' });
  try {
    await page.route('**/api/tasks/execution/summary', async (route) => {
      const empty = await route.fetch();
      expect(empty.status()).toBe(200);
      await route.fulfill({ json: [{ taskId: task.id, session: 'ab01234567', state: 'working' }] });
    });
    await page.goto('/');
    const card = page.locator('[data-task-id="' + task.id + '"]');
    await expect(card).toContainText('ab01234567');
    await page.getByRole('button', { name: 'List', exact: true }).click();
    await expect(card).toContainText('ab01234567');
    await card.click();
    const panel = page.getByTestId('task-detail-panel');
    await panel.getByRole('button', { name: 'More', exact: true }).click();
    await panel.getByRole('menuitem', { name: 'Run', exact: true }).click();
    await expect(panel).toContainText('ab01234567');
    await expect(panel).toContainText('Run · Working');
  } finally {
    await cleanupRoutes(page);
    await deleteTask(page, String(task.id));
  }
});
