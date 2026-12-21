import { test, expect } from '@playwright/test';
import { bypassAuth, cleanupRoutes, deleteTask, seedTestTask } from './helpers/auth';

test('diagnostics follows a connector, pauses and rechecks access before opening tasks', async ({
  page,
}) => {
  await bypassAuth(page);
  const task = await seedTestTask(page, { title: 'Connector proof' });
  try {
    let mode = 'pages';
    const visited: string[] = [];
    await page.route('**/api/changes?cursor=*', async (route) => {
      const cursor = new URL(route.request().url()).searchParams.get('cursor')!;
      visited.push(cursor);
      if (mode === 'drop') return route.abort();
      if (mode === 'denied')
        return route.fulfill({ status: 403, json: { message: 'Access lost' } });
      if (mode === 'expired') return route.fulfill({ status: 410, json: {} });
      const sequence = cursor === 'start' ? 1 : cursor.endsWith('.1') ? 2 : 3;
      const entry = (n: number) => ({
        sequence: n,
        taskId: task.id,
        revision: n,
        actor: 'user',
        operation: n === 1 ? 'create' : 'update',
        changedAt: '2026-01-01T00:00:00Z',
      });
      return route.fulfill({
        json: {
          version: 1,
          workspaceId: 'local',
          nextCursor: 'v1.local.test.' + sequence,
          hasMore: sequence === 1,
          events: sequence === 2 ? [entry(1), entry(2)] : [entry(sequence)],
        },
      });
    });
    await page.goto('/#settings/general');
    await page.getByText('Connection diagnostics', { exact: true }).click();
    const root = page.locator('#general-diagnostics');
    const resume = root.getByRole('button', { name: 'Resume feed' });
    const pause = root.getByRole('button', { name: 'Pause feed' });
    const events = root.getByRole('listitem');
    await resume.click();
    await expect(events).toHaveText([/#1 · create/, /#2 · update/]);
    await pause.click();
    await expect(events).toHaveCount(0);
    await expect(root.getByText('Paused', { exact: true })).toBeVisible();
    mode = 'drop';
    await resume.click();
    await expect(root.getByText(/Disconnected\. Resume/)).toBeVisible();
    mode = 'denied';
    await resume.click();
    await expect(root.getByText(/Access lost/)).toBeVisible();
    expect(visited.slice(-2)).toEqual(['v1.local.test.2', 'v1.local.test.2']);
    mode = 'expired';
    await resume.click();
    await expect(root.getByText(/Position expired/)).toBeVisible();
    await root.getByRole('button', { name: 'Use latest position' }).click();
    mode = 'pages';
    await resume.click();
    await events.getByRole('button', { name: String(task.id) }).click();
    await expect(
      page.getByRole('region', { name: /Task workspace: Connector proof/ })
    ).toBeVisible();
  } finally {
    await cleanupRoutes(page);
    await deleteTask(page, String(task.id));
  }
});
