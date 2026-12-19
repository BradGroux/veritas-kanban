import { test, expect } from '@playwright/test';
import { bypassAuth, cleanupRoutes, seedTestTask, deleteTask } from './helpers/auth';
test('Move rules show required review and advisory evidence in Plan', async ({ page }) => {
  await bypassAuth(page);
  const task = await seedTestTask(page, { title: 'Check first draft' });
  const url = process.env.API_BASE_URL + '/api/settings/transition-hooks';
  const initial = await (await page.request.get(url)).json();
  try {
    await page.goto('/#settings/enforcement');
    await page.getByText('Checks before moving', { exact: true }).click({ timeout: 7000 });
    const choose = async (label: string, value: string) => {
      await page.getByRole('combobox', { name: label }).click({ timeout: 6000 });
      await page.getByRole('option', { name: value, exact: true }).click();
    };
    await choose('Assigned human approval', 'Require');
    await choose('Verified output from a managed run', 'Suggest');
    await page.getByRole('checkbox', { name: /Enable transition hooks/ }).check();
    const save = page.waitForResponse(
      (r) => r.request().method() === 'PUT' && r.url().endsWith('/settings/transition-hooks')
    );
    await page.getByRole('button', { name: 'Save move checks' }).click();
    expect((await save).ok()).toBe(true);
    await page.goto('/');
    await page.reload();
    await page.locator('[data-task-id="' + task.id + '"]').click();
    await page.getByText('Check before moving', { exact: true }).click();
    await expect(page.getByText(/Assigned human approval · Required/)).toBeVisible();
    await expect(page.getByText(/Verified output from a managed run · Suggestion/)).toBeVisible();
  } finally {
    if (initial.data)
      expect((await page.request.put(url, { data: initial.data.data ?? initial.data })).ok()).toBe(
        true
      );
    await cleanupRoutes(page);
    await deleteTask(page, String(task.id));
  }
});
