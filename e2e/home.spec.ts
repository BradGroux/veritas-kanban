import { expect, test } from '@playwright/test';
import { bypassAuth, cleanupRoutes, deleteTask, seedTestTask } from './helpers/auth';

test('Home follows current tasks, pins, local dates and startup choice', async ({ page }) => {
  await bypassAuth(page);
  const ids: string[] = [];
  try {
    for (const spec of [
      { title: 'Proof newsletter', project: 'Cedar', status: 'blocked', dueDate: '2020-01-01' },
      { title: 'Old fix', status: 'done', dueDate: '2020-01-02' },
      {
        title: 'Check route',
        project: 'Oak',
        dueDate: '2099-01-01',
        startingChecks: ['Confirm the result'],
      },
    ]) {
      const task = await seedTestTask(page, spec);
      ids.push(String(task.id));
    }
    await page.goto('/home');
    const region = (name: string) => page.getByRole('region', { name, exact: true });
    await expect(region('Overdue')).toContainText('Proof newsletter');
    await expect(region('Overdue')).not.toContainText('Old fix');
    await expect(region('Upcoming')).toContainText('Confirm the result');
    await expect(region('Needs attention')).toContainText('Proof newsletter');
    await region('Upcoming').getByRole('button', { name: 'Pin Check route' }).click();
    await region('Pinned').getByText('Check route', { exact: true }).click();
    await page.getByRole('button', { name: 'Close task workspace' }).click();
    await expect(page).toHaveURL(/\/home$/);
    await expect(region('Pinned')).toContainText('Check route');
    await page.getByRole('combobox', { name: 'Open at startup' }).click();
    await page.getByRole('option', { name: 'Start on Home' }).click();
    await page.goto('/');
    await expect(region('Pinned')).toContainText('Check route');
    await page.goto('/activity');
    await expect(page.getByRole('heading', { name: 'Activity', exact: true })).toBeVisible();
  } finally {
    await cleanupRoutes(page);
    for (const id of ids) await deleteTask(page, id);
  }
});

test('Home waits for authorized results and separates workspaces', async ({ page }) => {
  await bypassAuth(page);
  let workspaceId = 'first';
  let denied = false;
  let empty = false;
  const delayed = Promise.withResolvers<void>();
  await page.route('**/api/auth/context', (route) =>
    route.fulfill({
      json: {
        workspaceId,
        userId: 'member',
        permissions: ['task:read', 'workspace:read'],
        role: 'member',
      },
    })
  );
  await page.route('**/api/identity/profile', (route) =>
    route.fulfill({
      json: {
        user: { id: 'member', displayName: 'Member' },
        workspaces: [
          {
            workspace: { id: workspaceId, name: workspaceId, createdAt: '2026-01-01' },
            membership: { workspaceId, userId: 'member', status: 'active', role: 'member' },
          },
        ],
      },
    })
  );
  await page.route('**/api/tasks?view=board', async (route) => {
    await delayed.promise;
    if (denied) return route.fulfill({ status: 403, json: { error: 'Denied' } });
    return route.fulfill({
      json: empty
        ? []
        : [
            {
              id: 'common',
              title: workspaceId + ' draft',
              type: 'task',
              priority: 'medium',
              status: 'todo',
              updated: new Date().toISOString(),
              boardSummary: {},
            },
          ],
    });
  });
  await page.goto('/home');
  await expect(page.getByText('Checking your tasks…')).toBeVisible();
  delayed.resolve();
  await page.getByRole('button', { name: 'Pin first draft' }).click();
  const pinned = page.getByRole('region', { name: 'Pinned' });
  await expect(pinned).toContainText('first draft');
  workspaceId = 'second';
  await page.reload();
  await expect(page.getByRole('button', { name: 'Pin second draft' })).toBeVisible();
  await expect(pinned).not.toContainText('second draft');
  empty = true;
  await page.reload();
  await expect(page.getByText(/No tasks yet. Choose/)).toBeVisible();
  denied = true;
  await page.reload();
  await expect(page.getByText(/Unable to refresh Home/)).toBeVisible();
  await expect(page.getByText('second draft')).toHaveCount(0);
});
