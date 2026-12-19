import { test, expect } from '@playwright/test';
import { bypassAuth, cleanupRoutes, seedTestTask, deleteTask } from './helpers/auth';

test('refreshes the second client on role change and clears work after removal', async ({
  page,
  browser,
}) => {
  await bypassAuth(page);
  const task = await seedTestTask(page, { title: 'Members only' });
  const second = await browser.newContext();
  const peer = await second.newPage();
  let role = 'member';
  try {
    await bypassAuth(peer);
    await peer.route('**/api/auth/status', (route) =>
      route.fulfill({
        json: {
          authenticated: !!role,
          authEnabled: true,
          needsSetup: false,
          ...(role
            ? { team: { userId: 'peer', workspaceId: 'local', role, createdAt: '2026-01-01' } }
            : {}),
        },
      })
    );
    await peer.route('**/api/auth/context', (route) =>
      route.fulfill({
        json: {
          role: 'read-only',
          userId: 'peer',
          workspaceId: 'local',
          permissions: [
            'workspace:read',
            'task:read',
            ...(role === 'member' ? ['task:write'] : []),
          ],
        },
      })
    );
    await peer.route('**/api/identity/profile', (route) =>
      route.fulfill({
        json: {
          user: { id: 'peer', displayName: 'Taylor' },
          workspaces: [
            {
              workspace: { id: 'local', name: 'Test team', createdAt: '2026-01-01' },
              membership: { userId: 'peer', workspaceId: 'local', role, status: 'active' },
            },
          ],
        },
      })
    );
    await page.goto('/');
    await peer.goto(page.url());
    const card = '[data-task-id="' + task.id + '"]';
    await expect(peer.locator(card)).toBeVisible();
    const create = peer.getByRole('button', { name: 'New Task', exact: true }).first();
    await expect(create).toBeEnabled();
    role = 'reviewer';
    await peer.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(create).toBeDisabled();
    await expect(peer.locator(card)).toBeVisible();
    role = '';
    await peer.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(peer.getByText(/Your session ended/)).toBeVisible();
    await expect(peer.locator('body')).not.toContainText(String(task.title));
    await expect(page.locator(card)).toBeVisible();
  } finally {
    await second.close();
    await cleanupRoutes(page);
    await deleteTask(page, String(task.id));
  }
});
