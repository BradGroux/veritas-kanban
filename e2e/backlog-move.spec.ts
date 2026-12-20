import { test, expect } from '@playwright/test';
import { bypassAuth, cleanupRoutes, deleteTask, unwrapApiData } from './helpers/auth';

test('a denied move can retry and open the same task', async ({ page }) => {
  await bypassAuth(page);
  const response = await page.request.post(process.env.API_BASE_URL + '/api/backlog', {
    headers: { 'X-API-Key': String(process.env.VERITAS_ADMIN_KEY) },
    data: { title: 'Prepare agenda', type: 'task', project: 'Cedar', estimateMinutes: 25 },
  });
  expect(response.ok()).toBeTruthy();
  const { id } = unwrapApiData<{ id: string }>(unwrapApiData(await response.json()));
  expect(id).toMatch(/^task_/);
  try {
    await page.goto('/backlog');
    const button = page.getByRole('button', { name: 'Promote', exact: true }).first();
    await button.click();
    const dialog = page.getByRole('region', { name: 'Move to Board' });
    await expect(dialog).toContainText('Cedar · task · 25 min');
    await page.route(
      '**/api/backlog/' + id + '/promote',
      (route) => route.fulfill({ status: 403, json: { error: 'Rejected' } }),
      { times: 1 }
    );
    await dialog.getByRole('button', { name: 'Move and open' }).click();
    await expect(dialog.getByRole('alert')).toBeVisible();
    await dialog.getByRole('button', { name: 'Retry' }).click();
    await expect(page.getByTestId('task-detail-panel')).toBeVisible();
    const saved = await page.request.get(process.env.API_BASE_URL + '/api/tasks/' + id, {
      headers: { 'X-API-Key': String(process.env.VERITAS_ADMIN_KEY) },
    });
    expect(unwrapApiData(await saved.json())).toMatchObject({
      id,
      project: 'Cedar',
      estimateMinutes: 25,
    });
  } finally {
    await cleanupRoutes(page);
    await deleteTask(page, id);
  }
});
