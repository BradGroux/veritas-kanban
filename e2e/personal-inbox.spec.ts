import { test, expect } from '@playwright/test';
import { bypassAuth, cleanupRoutes, seedTestTask, deleteTask } from './helpers/auth';
test.use({ extraHTTPHeaders: {} });
test('Home keeps mutes and read state across reconnect and only opens current items', async ({
  page,
}) => {
  await bypassAuth(page);
  const task = await seedTestTask(page, { title: 'Release notes' });
  try {
    let allowed = true;
    await page.route('**/api/changes/inbox', (r) =>
      allowed
        ? r.fulfill({
            json: {
              items: ['mention', 'comment'].map((kind, i) => ({
                sequence: 2 - i,
                taskId: task.id,
                kind,
                changedAt: '2026-01-01T14:00:00Z',
              })),
            },
          })
        : r.fulfill({ status: 403, json: { message: 'Removed' } })
    );
    await page.goto('/home');
    const summary = page.getByText(/Personal inbox ·/);
    await expect(summary).toContainText('2 unread');
    await summary.click();
    await page.getByLabel('Include comments on tasks I follow').uncheck();
    await expect(summary).toContainText('1 unread');
    await page.getByRole('button', { name: 'Mute task' }).click();
    await expect(summary).toContainText('0 unread');
    await page.reload();
    await summary.click();
    await page.getByRole('button', { name: 'Unmute Release notes' }).click();
    await page.getByRole('button', { name: /Mention · Release notes/ }).click();
    await expect(page.getByRole('region', { name: /Task workspace: Release notes/ })).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.goto('/home');
    await expect(summary).toContainText('0 unread');
    await summary.click();
    await page.getByRole('button', { name: 'Mark unread' }).click();
    await page.context().setOffline(true);
    const refreshed = page.waitForResponse(
      (r) => r.url().endsWith('/api/changes/inbox') && r.ok(),
      { timeout: 6000 }
    );
    await page.context().setOffline(false);
    await refreshed;
    await expect(summary).toContainText('1 unread');
    const mention = page.getByRole('button', { name: /Mention · Release notes/ });
    if (!(await mention.isVisible())) await summary.click();
    await expect(mention).toBeVisible();
    allowed = false;
    await page.getByRole('button', { name: /Mention · Release notes/ }).click();
    await expect(page.getByText(/Inbox unavailable/)).toBeVisible();
    await expect(page.getByRole('region', { name: /Task workspace/ })).toHaveCount(0);
  } finally {
    await cleanupRoutes(page);
    await deleteTask(page, String(task.id));
  }
});
