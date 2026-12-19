import { expect, test, type Page } from '@playwright/test';
import { bypassAuth, cleanupRoutes, deleteTask, seedTestTask } from './helpers/auth';

test('Sam and Eli see different review responsibilities on one board', async ({
  page,
  browser,
}) => {
  const context = await browser.newContext();
  const other = await context.newPage();
  const workspace = { id: 'local', name: 'Team', createdAt: '2026-01-01' };
  const members = [
    { id: 'sam', displayName: 'Sam', role: 'member' },
    { id: 'eli', displayName: 'Eli', role: 'read-only' },
  ].map((user) => ({
    role: user.role,
    workspaceId: 'local',
    status: 'active',
    userId: user.id,
    user,
  }));
  let reviewer = 'sam';
  async function view(client: Page, index: number) {
    const member = members[index];
    await bypassAuth(client);
    await client.route('**/api/auth/context', (r) =>
      r.fulfill({
        json: {
          userId: member.userId,
          role: 'read-only',
          permissions: ['task:read', 'workspace:read', ...(index ? [] : ['task:write'])],
        },
      })
    );
    await client.route('**/api/identity/profile', (r) =>
      r.fulfill({ json: { user: member.user, workspaces: [{ workspace, membership: member }] } })
    );
    await client.route('**/api/identity/workspaces/local/members', (r) =>
      r.fulfill({ json: members })
    );
    await client.route('**/api/tasks?view=board', async (route) => {
      const response = await route.fetch();
      const json = await response.json();
      const rows = json.data ?? json;
      for (const row of rows)
        row.assignment = {
          workspaceId: 'local',
          workspaceCreatedAt: workspace.createdAt,
          assigneeId: 'sam',
          reviewerId: reviewer,
          watcherIds: ['eli'],
        };
      await route.fulfill({ response, json });
    });
  }
  await view(page, 0);
  await view(other, 1);
  const task = await seedTestTask(page, { title: 'Review itinerary' });
  try {
    await page.goto('/');
    await other.goto(page.url());
    const selector = '[data-task-id="' + task.id + '"]';
    const sam = page.locator(selector),
      eli = other.locator(selector);
    await expect(sam).toContainText('Needs my review');
    await expect(eli).toContainText('Waiting for Sam');
    await expect(eli).toContainText('Watching');
    const search = other.getByLabel('Search tasks', { exact: true });
    await search.fill('itinerary');
    for (const layout of ['Compact', 'List']) {
      await other
        .getByRole('group', { name: 'Board layout' })
        .getByRole('button', { name: layout, exact: true })
        .click();
      await expect(eli).toContainText('Waiting for Sam');
    }
    await expect(other.getByLabel('Change status for Review itinerary')).toBeDisabled();
    reviewer = 'removed';
    // The author edits the actual task. Its live update triggers the second
    // client's refetch of the membership fixture without resetting the search.
    await sam.click();
    const title = page.getByLabel('Task title', { exact: true });
    await expect(title).toBeEditable();
    await title.fill('Review itinerary tomorrow');
    await expect(eli).toContainText('Review itinerary tomorrow');
    await expect(eli).toContainText('Reviewer unavailable');
    await expect(search).toHaveValue('itinerary');
    await eli.click();
    await expect(
      other.getByTestId('task-detail-panel').getByText('Read-only', { exact: true })
    ).toBeVisible();
  } finally {
    await context.close();
    await cleanupRoutes(page);
    await deleteTask(page, String(task.id));
  }
});
