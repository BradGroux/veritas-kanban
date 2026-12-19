import { test, expect } from '@playwright/test';
import { bypassAuth, cleanupRoutes, seedTestTask, deleteTask } from './helpers/auth';

test('inspects and copies a linked commit without opening the external site', async ({
  page,
  context,
}) => {
  await bypassAuth(page);
  const task = await seedTestTask(page, {
    title: 'Commit review',
    type: 'code',
    git: { repo: 'sample' },
  });
  const id = 'ab12345678'.repeat(4);
  try {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await page.route('**/api/tasks/' + task.id, async (route) => {
      const response = await route.fetch();
      const json = await response.json();
      (json.data ?? json).commitEvidence = [
        {
          id,
          githubRepo: 'example/project',
          committedAt: '2026-01-02T12:30:45-04:30',
          linked: { actor: 'test', at: '2026-01-03T00:00:00Z' },
        },
      ];
      await route.fulfill({ response, json });
    });
    await page.goto('/');
    await page.locator('[data-task-id="' + task.id + '"]').click();
    const panel = page.getByTestId('task-detail-panel');
    await panel.getByRole('button', { name: 'More', exact: true }).click();
    await panel.getByRole('menuitem', { name: 'Git', exact: true }).click();
    await expect(panel).toContainText(id.slice(0, 10));
    await expect(panel).toContainText('2026-01-02T12:30:45-04:30');
    await expect(panel.getByRole('link', { name: /View on GitHub/ })).toHaveAttribute(
      'href',
      'https://github.com/example/project/commit/' + id
    );
    await expect(panel.getByLabel('Commit ID', { exact: true })).toBeVisible();
    await panel.getByRole('button', { name: 'Copy full ID' }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(id);
    const changed = page.waitForResponse((response) => response.url().endsWith('/commits'));
    await panel.getByLabel('Commit ID', { exact: true }).fill('deadbeef');
    await panel.getByRole('button', { name: 'Link commit' }).click();
    const response = await changed;
    expect(response.request().headers()['content-type']).toContain('application/json');
    expect(response.request().postDataJSON()).toEqual({
      action: 'link',
      id: 'deadbeef',
      repo: 'sample',
    });
    expect(response.status()).toBe(400);
    expect(await response.text()).toContain('Check the repository in Settings');
  } finally {
    await cleanupRoutes(page);
    await deleteTask(page, String(task.id));
  }
});
