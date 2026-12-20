import { expect, test } from '@playwright/test';
import { bypassAuth, cleanupRoutes, deleteTask, unwrapApiData } from './helpers/auth';
import type { Task } from '@veritas-kanban/shared';

for (const width of [390, 1440]) {
  test('Solo board and playbooks at ' + width, async ({ page }) => {
    await bypassAuth(page);
    await page.setViewportSize({ width, height: 860 });
    const ids: string[] = [];
    try {
      await page.goto('/');
      const button = (name: string) => page.getByRole('button', { name, exact: true });
      if (width === 390) await button('Filters and views').click();
      await expect(button('Archive')).toBeVisible();
      await expect(page.getByRole('button', { name: /^Backlog/ })).toBeVisible();
      if (width === 390) await button('More views').click();
      const nav = page.getByRole('navigation', {
        name: width === 390 ? 'Workspace navigation' : 'Workspace views',
      });
      await expect(
        nav.getByRole('button', { name: /Archive|Backlog|Templates|Workflows|Decisions|Evidence/ })
      ).toHaveCount(0);
      await nav.getByRole('button', { name: 'Playbooks' }).click();
      await expect(button('Task templates')).toBeVisible();
      await expect(button('Open workflows')).toBeHidden();
      await page.getByText('Automation', { exact: true }).first().click();
      await expect(button('Open workflows')).toBeVisible();
      await page.goto('/');
      for (const title of ['Publish a newsletter', 'Fix a bug']) {
        await button('New Task').first().click();
        const creationPage = page.getByRole('region', { name: 'Create New Task' });
        await expect(creationPage).toBeVisible();
        await expect(page.getByRole('dialog')).toHaveCount(0);
        await creationPage.getByLabel('Title', { exact: true }).fill(title + ' ' + width);
        const created = page.waitForResponse(
          (r) => r.url().endsWith('/api/tasks') && r.request().method() === 'POST'
        );
        await button('Create Task').click();
        const task = unwrapApiData<Task>(await (await created).json());
        ids.push(task.id);
        const row = page.locator('[data-task-id="' + task.id + '"]');
        await row.click();
        const patch = () =>
          page.waitForResponse(
            (r) => r.url().endsWith('/tasks/' + task.id) && r.request().method() === 'PATCH'
          );
        const edit = patch();
        await page.getByLabel('Task title', { exact: true }).fill(title + ' reviewed');
        expect((await edit).ok()).toBeTruthy();
        const status = page.getByRole('combobox', { name: 'Status', exact: true });
        await status.click();
        const done = patch();
        await page.getByRole('option', { name: 'Done', exact: true }).click();
        const saved = unwrapApiData<Task>(await (await done).json());
        expect(saved.title).toBe(title + ' reviewed');
        expect(saved.status).toBe('done');
        await button('Close task workspace').click();
      }
    } finally {
      await cleanupRoutes(page);
      for (const id of ids) await deleteTask(page, id);
    }
  });
}
