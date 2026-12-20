import { test, expect } from '@playwright/test';
import { bypassAuth, cleanupRoutes, seedTestTask, deleteTask } from './helpers/auth';
test.use({ extraHTTPHeaders: {} });
test('the bell keeps read state on retry, rejects deleted targets and returns to Projects', async ({
  page,
}) => {
  await bypassAuth(page);
  const task = await seedTestTask(page, { title: 'Bell review' });
  try {
    let mode = 'empty';
    await page.route('**/api/changes/inbox', (route) =>
      mode === 'error'
        ? route.fulfill({ status: 503, json: { message: 'Offline' } })
        : route.fulfill({
            json: {
              items:
                mode === 'item'
                  ? [
                      {
                        taskId: task.id,
                        sequence: 1,
                        kind: 'review',
                        changedAt: '2026-01-01T00:00:00Z',
                      },
                    ]
                  : [],
            },
          })
    );
    await page.goto('/');
    await expect(page.getByRole('button', { name: 'Notifications', exact: true })).toBeVisible();
    await page.keyboard.press('Alt+Shift+KeyP');
    const projects = page.getByRole('heading', { name: 'Projects', exact: true });
    await expect(projects).toBeVisible();
    const bell = page.getByRole('button', { name: 'Notifications', exact: true });
    const panel = page.getByRole('region', { name: 'Notifications', exact: true });
    await bell.click();
    await expect(panel.getByText('No new notifications.')).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(projects).toBeHidden();
    await page.keyboard.press('Escape');
    await expect(bell).toBeFocused();
    mode = 'error';
    await bell.click();
    await expect(panel.getByText(/Inbox unavailable/)).toBeVisible();
    mode = 'item';
    await panel.getByRole('button', { name: 'Retry', exact: true }).first().click();
    const review = panel.getByRole('button', { name: /Review request · Bell review/ });
    await expect(review).toBeVisible();
    await page.evaluate(() => {
      const write = Storage.prototype.setItem;
      Storage.prototype.setItem = function (k, v) {
        if (k.includes('.inbox.')) {
          Storage.prototype.setItem = write;
          throw new Error('blocked');
        }
        write.call(this, k, v);
      };
    });
    await panel.getByRole('button', { name: 'Mark read', exact: true }).first().click();
    await panel.getByRole('button', { name: 'Retry save' }).click();
    await expect(panel.getByText('Personal inbox · 0 unread')).toBeVisible();
    mode = 'empty';
    await review.click();
    await expect(panel.getByText('This item is no longer available.')).toBeVisible();
    await page.keyboard.press('Escape');
    mode = 'item';
    await bell.click();
    await expect(panel.getByText('Personal inbox · 0 unread')).toBeVisible();
    await review.click();
    await expect(page.getByRole('region', { name: /Task workspace: Bell review/ })).toBeVisible();
    await page.getByRole('button', { name: 'Close task workspace' }).click();
    await expect(projects).toBeVisible();
  } finally {
    await cleanupRoutes(page);
    await deleteTask(page, String(task.id));
  }
});
