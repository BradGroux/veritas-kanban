import { test, expect } from '@playwright/test';
import { bypassAuth, cleanupRoutes, seedTestTask, deleteTask, unwrapApiData } from './helpers/auth';
test.use({ extraHTTPHeaders: {} });
test('Move rules show required review and advisory evidence in Plan', async ({ page }) => {
  await bypassAuth(page);
  const profile = unwrapApiData<{
    user: { id: string };
    workspaces: { workspace: { id: string; createdAt: string } }[];
  }>(
    await (
      await page.request.get(process.env.API_BASE_URL + '/api/identity/profile', {
        headers: { 'X-API-Key': String(process.env.VERITAS_ADMIN_KEY) },
      })
    ).json()
  );
  const { workspace } = profile.workspaces[0];
  const task = await seedTestTask(page, {
    title: 'Review announcement',
    startingChecks: ['Check copy'],
    assignment: {
      workspaceId: workspace.id,
      workspaceCreatedAt: workspace.createdAt,
      reviewerId: profile.user.id,
    },
  });
  const headers = { 'X-API-Key': String(process.env.VERITAS_ADMIN_KEY) };
  const url = process.env.API_BASE_URL + '/api/settings/transition-hooks';
  const initial = await (await page.request.get(url, { headers })).json();
  try {
    await page.goto('/#settings/enforcement');
    await page.getByText('Checks before moving', { exact: true }).click({ timeout: 7000 });
    const choose = async (label: string, value: string) => {
      await page.getByRole('combobox', { name: label }).click({ timeout: 6000 });
      await page.getByRole('option', { name: value, exact: true }).click();
    };
    await choose('Task checklist', 'Require');
    await page.getByRole('checkbox', { name: /Allow an assigned reviewer/ }).check();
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
    const policy = page.getByRole('region', { name: 'Move policy' });
    await expect(policy).toContainText('Review required before moving');
    await expect(policy).toContainText('You can review this work.');
    await expect(policy.getByRole('button', { name: 'Open enforcement settings' })).toBeVisible();
    await expect(page.getByText(/Assigned human approval · Required/)).toBeVisible();
    await expect(page.getByText(/Verified output from a managed run · Suggestion/)).toBeVisible();
    await page.getByText('Temporary checklist exception', { exact: true }).click();
    await page.getByLabel('Reason for the record').fill('Reviewed separately');
    await page.getByRole('button', { name: 'Grant exception' }).click();
    await expect(page.getByText(/Can move to done with unchecked items/)).toBeVisible();
    await page.getByText('Revoke exception', { exact: true }).click();
    await page.getByLabel('Reason for the record').fill('Check again');
    await page.getByRole('button', { name: 'Confirm revocation' }).click();
    await expect(page.getByText(/Task checklist · Required/)).toBeVisible();
  } finally {
    if (initial.data)
      expect(
        (await page.request.put(url, { headers, data: initial.data.data ?? initial.data })).ok()
      ).toBe(true);
    await cleanupRoutes(page);
    await deleteTask(page, String(task.id));
  }
});
