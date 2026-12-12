import { expect, test } from '@playwright/test';
import {
  bypassAuth,
  cleanupRoutes,
  deleteTask,
  seedTestTask,
  unwrapTaskList,
} from './helpers/auth';

test('bulk archive only affects selected tasks on the filtered board', async ({ page }) => {
  await bypassAuth(page);
  await page.setViewportSize({ width: 1520, height: 920 });
  const prefix = 'BulkScope' + Date.now();
  const ids: string[] = [];
  try {
    const first = await seedTestTask(page, { title: prefix + ' orchid' });
    ids.push(first.id as string);
    const second = await seedTestTask(page, { title: prefix + ' jasmine', status: 'blocked' });
    ids.push(second.id as string);
    const orchid = page.locator(`[data-task-id="${first.id}"]`);
    const jasmine = page.locator(`[data-task-id="${second.id}"]`);
    await page.goto('/');
    const search = page.getByLabel('Search tasks', { exact: true });
    await search.fill(prefix);
    await expect(orchid).toBeVisible();
    await expect(jasmine).toBeVisible();
    await page.getByRole('button', { name: 'Select', exact: true }).click();
    const bar = page.getByRole('toolbar', { name: 'Bulk actions' });
    const count = bar.getByRole('status');
    await orchid.getByRole('button', { name: 'Select task', exact: true }).click();
    await bar.getByRole('button', { name: 'Select all Blocked tasks (1)' }).click();
    await expect(count).toHaveText('2 selected');
    await page.getByRole('checkbox', { name: 'Select all Blocked tasks', exact: true }).uncheck();
    await expect(count).toHaveText('1 selected');

    await search.fill(prefix + ' jasmine');
    await expect(orchid).toHaveCount(0);
    await expect(jasmine).toBeVisible();
    await expect(count).toHaveText('0 selected · 1 hidden and excluded');
    await expect(bar.getByRole('button', { name: 'Select all tasks', exact: true })).toBeVisible();
    await expect(bar.getByRole('button', { name: 'Archive', exact: true })).toHaveCount(0);
    await jasmine.getByRole('button', { name: 'Select task', exact: true }).click();
    await expect(count).toHaveText('1 selected · 1 hidden and excluded');
    await expect(bar.getByRole('button', { name: 'Deselect all tasks' })).toBeVisible();

    const received = page.waitForResponse(
      (r) => r.url().endsWith('/api/tasks/bulk-archive-by-ids') && r.request().method() === 'POST'
    );
    await bar.getByRole('button', { name: 'Archive', exact: true }).click();
    const response = await received;
    expect(response.ok()).toBe(true);
    expect(response.request().postDataJSON().ids).toEqual([second.id]);

    const tasksAt = async (path: string) => {
      const result = await page.request.get(process.env.API_BASE_URL + path);
      expect(result.ok()).toBe(true);
      return unwrapTaskList(await result.json()).map((task) => task.id);
    };
    const active = await tasksAt('/api/tasks');
    const archived = await tasksAt('/api/tasks/archived');
    expect(active).toContain(first.id);
    expect(active).not.toContain(second.id);
    expect(archived).toContain(second.id);
    expect(archived).not.toContain(first.id);
  } finally {
    for (const id of ids) await deleteTask(page, id);
    await cleanupRoutes(page);
  }
});
