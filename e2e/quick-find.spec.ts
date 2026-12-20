import { expect, test } from '@playwright/test';
import { bypassAuth, cleanupRoutes, deleteTask, seedTestTask } from './helpers/auth';

test('Quick find checks task freshness and hands off a single selected action', async ({
  page,
}) => {
  await bypassAuth(page);
  const task = await seedTestTask(page, {
    title: 'Print sketch',
    project: 'Studio',
    startingChecks: ['Request proof'],
  });
  let removed = false;
  try {
    await page.goto('/');
    const search = page.getByRole('textbox', { name: 'Search commands' });
    const open = async (text: string) => {
      await page.keyboard.press('Control+k');
      await search.fill(text);
    };
    const hit = page.locator('[data-command-id="task-' + task.id + '"]');
    await expect(page.locator('[data-task-id="' + task.id + '"]')).toBeVisible();
    await open('show list view');
    await search.press('Enter');
    await expect(page.getByRole('button', { name: 'List', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await open('proof studio sketch');
    await expect(hit).toBeVisible();
    await search.press('Enter');
    await expect(page.getByRole('region', { name: /Task workspace: Print sketch/ })).toBeVisible();
    await page.getByRole('button', { name: 'Close task workspace' }).click();
    await expect(page.locator('[data-workspace-page][data-overlay-active]')).toHaveCount(0);
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await open('sketch print');
    await expect(hit).toBeVisible();
    await page.route('**/api/tasks?view=quick-find*', (r) => r.fulfill({ json: [] }));
    await hit.click();
    await expect(page.getByText('This result is no longer available').first()).toBeVisible();
    await expect(page.getByRole('region', { name: /Task workspace/ })).toHaveCount(0);
    await page.unroute('**/api/tasks?view=quick-find*');
    await deleteTask(page, String(task.id));
    removed = true;
    const result = page.waitForResponse(
      (r) => r.url().includes('view=quick-find') && r.url().includes('sketch')
    );
    await open('sketch print');
    await result;
    await expect(page.getByText('No commands found')).toBeVisible();
    await search.fill('create task');
    await page.route('**/api/auth/context', async (r) => {
      const response = await r.fetch();
      const json = await response.json();
      Object.assign(json.data ?? json, { role: 'read-only', permissions: ['task:read'] });
      await r.fulfill({ json });
    });
    const recheck = page.waitForResponse((r) => r.url().endsWith('/api/auth/context'));
    await search.press('Enter');
    await recheck;
    await expect(search).toBeHidden();
    await expect(page.locator('[data-workspace-page][data-overlay-active]')).toHaveCount(0);
    await expect(page.getByRole('dialog')).toHaveCount(0);
  } finally {
    await cleanupRoutes(page);
    if (!removed) await deleteTask(page, String(task.id));
  }
});
