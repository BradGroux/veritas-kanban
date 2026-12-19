import { test, expect } from '@playwright/test';
import { bypassAuth, cleanupRoutes, seedTestTask, deleteTask } from './helpers/auth';

test('keeps a display-only execution reference across Cards, List and Run', async ({ page }) => {
  await bypassAuth(page);
  const task = await seedTestTask(page, { title: 'Run check', type: 'code' });
  try {
    await page.route('**/api/tasks/execution/summary', async (route) => {
      const empty = await route.fetch();
      expect(empty.status()).toBe(200);
      await route.fulfill({ json: [{ taskId: task.id, session: 'ab01234567', state: 'working' }] });
    });
    await page.goto('/');
    const card = page.locator('[data-task-id="' + task.id + '"]');
    await expect(card).toContainText('ab01234567');
    await page.getByRole('button', { name: 'List', exact: true }).click();
    await expect(card).toContainText('ab01234567');
    await card.click();
    const panel = page.getByTestId('task-detail-panel');
    await panel.getByRole('button', { name: 'More', exact: true }).click();
    await panel.getByRole('menuitem', { name: 'Run', exact: true }).click();
    await expect(panel).toContainText('ab01234567');
    await expect(panel).toContainText('Run · Working');
  } finally {
    await cleanupRoutes(page);
    await deleteTask(page, String(task.id));
  }
});

test('requires an explicit Rex reconnect even on a completed run without a current lease', async ({
  page,
}) => {
  await bypassAuth(page);
  const task = await seedTestTask(page, { title: 'Restore viewer', type: 'code' });
  try {
    const viewerId = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
    await page.route(/\/api\/tasks(?:\/[^/?]+)?(?:\?.*)?$/, async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const response = await route.fetch();
      const json = JSON.parse(JSON.stringify(await response.json()), (_, v) =>
        v && v.id === task.id
          ? { ...v, attempt: { id: 'attempt-one', agent: 'codex', status: 'complete' } }
          : v
      );
      await route.fulfill({ response, json });
    });
    const requests: unknown[] = [];
    await page.route('**/api/agents/' + task.id + '/rex', async (route) => {
      expect(route.request().headers()['content-type']).toContain('application/json');
      requests.push(route.request().postDataJSON());
      await route.fulfill({ json: { windowId: 'one', blockId: 'one' } });
    });
    await page.goto('/?runTask=' + task.id + '&attempt=attempt-one&rexViewer=' + viewerId);
    const button = page.getByRole('button', { name: 'Reconnect Rex viewer' });
    await expect(button).toBeVisible({ timeout: 8000 });
    expect(requests).toEqual([]);
    await button.click();
    await expect(page.getByText('Reconnected the read-only viewer.')).toBeVisible();
    expect(requests).toEqual([{ viewerId, attemptId: 'attempt-one' }]);
  } finally {
    await cleanupRoutes(page);
    await deleteTask(page, String(task.id));
  }
});

test('handoff displays the original holder through owner approval', async ({ page }) => {
  await bypassAuth(page);
  const task = await seedTestTask(page, { title: 'Request handoff', type: 'code' });
  try {
    await page.route(/\/api\/tasks(?:\/[^/?]+)?(?:\?.*)?$/, async (route) => {
      if (route.request().method() !== 'GET') return route.fallback();
      const response = await route.fetch();
      const json = JSON.parse(JSON.stringify(await response.json()), (_, v) =>
        v && v.id === task.id
          ? { ...v, attempt: { id: 'attempt-one', agent: 'codex', status: 'running' } }
          : v
      );
      await route.fulfill({ response, json });
    });
    let state = '';
    await page.route('**/api/agents/' + task.id + '/handoff*', async (route) => {
      const req = route.request();
      if (req.method() === 'POST') {
        expect(req.headers()['content-type']).toContain('application/json');
        expect(req.postDataJSON().holder).toBe('abc123456789');
        state = req.postDataJSON().action === 'request' ? 'requested' : 'approved';
      }
      await route.fulfill({
        json: {
          active: true,
          supported: true,
          holder: 'abc123456789',
          request: state
            ? {
                id: 'one',
                state,
                requester: 'alice',
                expiresAt: new Date(Date.now() + 600000).toISOString(),
              }
            : undefined,
        },
      });
    });
    await page.goto('/?runTask=' + task.id + '&attempt=attempt-one');
    await page.getByText('Execution handoff', { exact: true }).click({ timeout: 8000 });
    await page.getByRole('button', { name: 'Request handoff', exact: true }).click();
    await expect(page.getByText(/Requested by alice · requested/)).toBeVisible();
    await page.getByRole('button', { name: 'Approve on restart' }).click();
    await expect(page.getByText(/Requested by alice · approved/)).toBeVisible();
    await expect(page.getByText('abc123456789')).toBeVisible();
  } finally {
    await cleanupRoutes(page);
    await deleteTask(page, String(task.id));
  }
});
