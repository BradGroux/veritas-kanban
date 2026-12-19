import { test, expect } from '@playwright/test';
import { bypassAuth, cleanupRoutes, seedTestTask, deleteTask } from './helpers/auth';

test('a denied team deep link and reload leave the authorized board in its own tab', async ({
  page,
  context,
}) => {
  await bypassAuth(page);
  const task = await seedTestTask(page, { title: 'Personal draft for access check' });
  const team = await context.newPage();
  const reads: string[] = [];
  try {
    await page.goto('/');
    const card = page.locator('[data-task-id="' + task.id + '"]');
    await expect(card).toBeVisible();
    await team.route('**/api/auth/status', (route) =>
      route.fulfill({ json: { authEnabled: true, authenticated: false, needsSetup: false } })
    );
    team.on('request', (request) => {
      if (
        /^\/api\/(tasks|projects|run-sessions|task-counts)\b/.test(new URL(request.url()).pathname)
      )
        reads.push(request.url());
    });
    await team.goto('/runs/shared/team_denied');
    for (const reload of [false, true]) {
      if (reload) await team.reload();
      await expect(team.getByText('Enter your password to access Veritas Kanban.')).toBeVisible();
      await expect(team.locator('body')).not.toContainText(String(task.title));
      expect(reads).toEqual([]);
    }
    await expect(card).toBeVisible();
  } finally {
    await team.close();
    await cleanupRoutes(page);
    await deleteTask(page, String(task.id));
  }
});
