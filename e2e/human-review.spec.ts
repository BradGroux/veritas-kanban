import { test, expect } from '@playwright/test';
import { bypassAuth, seedTestTask, deleteTask, cleanupRoutes, unwrapApiData } from './helpers/auth';

// Use the owned local browser context. A service API key cannot approve work.
test.use({ extraHTTPHeaders: {} });
test('Assigned human review leaves Home and returns after a work change', async ({ page }) => {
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
    assignment: {
      workspaceId: workspace.id,
      workspaceCreatedAt: workspace.createdAt,
      reviewerId: profile.user.id,
    },
  });
  try {
    await page.goto('/home');
    const inbox = page.getByRole('region', { name: 'Review inbox' });
    await page
      .getByRole('region', { name: 'Next steps' })
      .getByText('Inspect evidence')
      .click({ timeout: 7000 });
    await expect(page.getByText('Evidence history', { exact: true }).first()).toBeVisible();
    await page.getByRole('button', { name: 'Close task workspace' }).click();
    await inbox.getByText('Review announcement', { exact: true }).click({ timeout: 9000 });
    await page.getByLabel(/Alternatives considered/).fill('Delay publication');
    await page.getByRole('button', { name: 'Approve work' }).click({ timeout: 7000 });
    await expect(page.getByText('Workspace review · approved')).toBeVisible();
    await page.getByRole('button', { name: 'Close task workspace' }).click();
    await expect(inbox).toHaveCount(0);
    let replayed = false;
    page.on('request', (r) => {
      if (r.method() === 'POST' && r.url().endsWith('/human-review')) replayed = true;
    });
    await page.goto('/?reviewTask=' + encodeURIComponent(String(task.id)) + '&revision=1');
    await expect(page.getByText('No rationale recorded.')).toBeVisible();
    await expect(page.getByText(/Alternatives considered · Delay publication/)).toBeVisible();
    await page.getByLabel('Decisions only').check();
    await expect(page.getByText('No linked evidence available.')).toBeVisible();
    expect(replayed).toBe(false);
    await page.goto('/');
    await page.locator('[data-task-id="' + task.id + '"]').click();
    await page.getByLabel('Task title', { exact: true }).fill('Revised announcement');
    await expect(page.getByRole('button', { name: 'Approve work' })).toBeVisible();
    await page.getByRole('button', { name: 'Close task workspace' }).click();
    await page.goto('/home');
    await expect(inbox).toContainText('Revised announcement');
  } finally {
    await cleanupRoutes(page);
    await deleteTask(page, String(task.id));
  }
});

test('Review waits for the reviewer assignment to be saved', async ({ page }) => {
  await bypassAuth(page);
  const task = await seedTestTask(page, { title: 'Check welcome copy' });
  let release = () => {};
  const saving = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    await page.route('**/api/tasks/' + task.id, async (route) => {
      if (route.request().method() === 'PATCH') await saving;
      await route.fallback();
    });
    await page.goto('/');
    await page.locator('[data-task-id="' + task.id + '"]').click();
    const panel = page.getByTestId('task-detail-panel');
    await panel.getByText('People', { exact: true }).click();
    await panel.getByLabel('Reviewer', { exact: true }).click();
    const assignment = page.waitForRequest(
      (r) => r.method() === 'PATCH' && r.url().endsWith('/tasks/' + task.id)
    );
    await page.getByRole('option', { name: /Local User/i }).click();
    const note = panel.getByLabel('Review note', { exact: true });
    const approve = panel.getByRole('button', { name: 'Approve work' });
    await expect(note).toBeDisabled();
    await assignment;
    await expect(approve).toBeDisabled();
    await expect(panel.getByRole('button', { name: 'Request changes' })).toBeDisabled();
    release();
    await note.fill('Reviewed the local copy.');
    await approve.click();
    await expect(panel.getByText('Workspace review · approved')).toBeVisible();
  } finally {
    release();
    await cleanupRoutes(page);
    await deleteTask(page, String(task.id));
  }
});
