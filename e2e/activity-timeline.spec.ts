import { test, expect } from '@playwright/test';
import { bypassAuth, cleanupRoutes, seedTestTask, deleteTask } from './helpers/auth';
test.use({ extraHTTPHeaders: {} });
test('Activity retains actor selection on return and discards an invalidated page', async ({
  page,
}) => {
  await bypassAuth(page);
  const task = await seedTestTask(page, { title: 'Activity target' });
  try {
    await page.goto('/activity');
    const filter = page.getByRole('combobox', { name: 'Filter by actor' });
    const link = page
      .getByRole('region', { name: 'Workspace activity' })
      .getByRole('button', { name: 'Activity target', exact: true })
      .first();
    await expect(link).toBeVisible();
    const actor = { id: '12345678', kind: 'Agent', name: 'Agent 123456' };
    const event = {
      id: 'one',
      actor,
      summary: 'Task updated',
      timestamp: '2026-02-03T00:00:00Z',
      taskId: task.id,
      title: task.title,
    };
    await page.route('**/api/activity/timeline**', (r) => {
      const params = new URL(r.request().url()).searchParams;
      if (params.get('actor') !== 'Agent') return r.continue();
      return r.fulfill({
        json: params.has('before')
          ? { reset: true, actors: [], items: [], next: null }
          : { actors: [actor], items: [event, event], next: 'one' },
      });
    });
    await filter.click();
    await page.getByRole('option', { name: 'Agent activity', exact: true }).click();
    await expect(page.getByText('Agent 123456', { exact: true })).toHaveCount(1);
    await link.click();
    await expect(
      page.getByRole('dialog', { name: /Task workspace: Activity target/ })
    ).toBeVisible();
    await page.getByRole('button', { name: 'Close task workspace' }).click();
    await expect(filter).toHaveValue('Agent activity');
    await page.getByRole('button', { name: 'Load older activity' }).click();
    await expect(page.getByText('Reload activity')).toBeVisible();
    await expect(link).toHaveCount(0);
  } finally {
    await cleanupRoutes(page);
    await deleteTask(page, String(task.id));
  }
});

test('Decisions preserves the Activity origin while editing the query', async ({ page }) => {
  await bypassAuth(page);
  try {
    await page.goto('/activity');
    const shell = page.locator('[data-page-shell="primary"]');
    await shell.getByRole('button', { name: 'Decisions', exact: true }).click();
    await page.getByRole('textbox', { name: 'Search decisions' }).fill('example');
    await expect(page).toHaveURL(/\/decisions\?q=example$/);
    await shell.getByRole('button', { name: 'Back', exact: true }).click();
    await expect(page).toHaveURL(/\/activity$/);
    await expect(shell.getByRole('heading', { name: 'Activity', exact: true })).toBeFocused();
    await page.goForward();
    await expect(page.getByRole('textbox', { name: 'Search decisions' })).toHaveValue('example');
  } finally {
    await cleanupRoutes(page);
  }
});
