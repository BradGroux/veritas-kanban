import { expect, test, type Page } from '@playwright/test';
import {
  bypassAuth,
  cleanupRoutes,
  deleteTask,
  seedTestTask,
  unwrapTaskList,
} from './helpers/auth';

async function expectRestored(page: Page, id: string) {
  const archived = await page.request.get(`${process.env.API_BASE_URL}/api/tasks/archived`);
  expect(archived.ok()).toBe(true);
  const task = unwrapTaskList<{ id: string; deletedAt: string; purgeAfter: string }>(
    await archived.json()
  ).find((entry) => entry.id === id);
  expect(task).toBeDefined();
  const days = (Date.parse(task!.purgeAfter) - Date.parse(task!.deletedAt)) / 86_400_000;
  expect(days).toBeCloseTo(30, 5);

  await page.goto('/archive');
  const row = page.getByTestId(`archive-task-card-${id}`);
  await expect(row).toContainText(/30 days left.*No project.*To Do/i);
  const restored = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === `/api/tasks/${id}/restore` &&
      response.request().method() === 'POST'
  );
  await row.getByRole('button', { name: 'Restore', exact: true }).click();
  expect((await restored).ok()).toBe(true);
  await expect(row).toBeHidden();
  const response = await page.request.get(`${process.env.API_BASE_URL}/api/tasks`);
  expect(response.ok()).toBe(true);
  expect(unwrapTaskList(await response.json()).map((task) => task.id)).toContain(id);
}

test.beforeEach(async ({ page }) => bypassAuth(page));
test.afterEach(async ({ page }) => cleanupRoutes(page));

test('task details explain recovery, cancel safely, and allow restoring from Archive', async ({
  page,
}) => {
  const { id } = (await seedTestTask(page, { title: 'Recoverable detail deletion' })) as {
    id: string;
  };
  const path = `/api/tasks/${id}`;
  const deletes: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'DELETE' && new URL(request.url()).pathname === path) {
      deletes.push(id);
    }
  });

  try {
    const openConfirmation = async () => {
      await page.goto('/');
      await page.locator(`[data-task-id="${id}"]`).press('Enter');
      const detail = page.getByTestId('task-detail-panel');
      await detail.getByRole('button', { name: 'Plan', exact: true }).click();
      await detail.getByRole('tab', { name: 'Details', exact: true }).click();
      const trigger = detail.getByRole('button', { name: 'Delete', exact: true });
      await trigger.click();
      return trigger;
    };

    const trigger = await openConfirmation();
    const dialog = page.getByRole('dialog', { name: 'Delete this task?' });
    await expect(dialog).toContainText('You can restore this task from Archive for 30 days');
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
    expect(deletes).toEqual([]);

    await trigger.click();
    await dialog.getByRole('link', { name: 'Archive', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Archive', exact: true })).toBeVisible();
    expect(deletes).toEqual([]);

    await openConfirmation();
    const deleted = page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname === path && response.request().method() === 'DELETE'
    );
    await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
    expect((await deleted).ok()).toBe(true);
    await expectRestored(page, id);
    expect(deletes).toEqual([id]);
  } finally {
    await deleteTask(page, id);
  }
});

test('bulk deletion explains the recovery window for the selected tasks', async ({ page }) => {
  const title = 'Recoverable bulk deletion';
  const first = await seedTestTask(page, { title: title + ' first' });
  const second = await seedTestTask(page, { title: title + ' second' });
  const ids = [first.id as string, second.id as string];
  const deletes: string[] = [];
  page.on('request', (request) => {
    if (request.method() === 'DELETE') deletes.push(new URL(request.url()).pathname);
  });

  try {
    await page.goto('/');
    await page.getByRole('textbox', { name: 'Search tasks', exact: true }).fill(title);
    for (const id of ids) await expect(page.locator(`[data-task-id="${id}"]`)).toBeVisible();
    await page.getByRole('button', { name: 'Select', exact: true }).click();
    const toolbar = page.getByRole('toolbar', { name: 'Bulk actions' });
    await toolbar.getByRole('button', { name: 'Select all tasks' }).click();
    const trigger = toolbar.getByRole('button', { name: 'Delete', exact: true });
    await trigger.click();

    const dialog = page.getByRole('dialog', { name: 'Delete 2 tasks?' });
    await expect(dialog).toContainText('You can restore these tasks from Archive for 30 days');
    await expect(dialog.getByRole('link', { name: 'Archive', exact: true })).toHaveAttribute(
      'href',
      '/archive'
    );
    await dialog.getByRole('button', { name: 'Cancel', exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(trigger).toBeFocused();
    expect(deletes).toEqual([]);

    await trigger.click();
    const deleted = ids.map((id) =>
      page.waitForResponse(
        (response) =>
          new URL(response.url()).pathname === `/api/tasks/${id}` &&
          response.request().method() === 'DELETE'
      )
    );
    await dialog.getByRole('button', { name: 'Delete', exact: true }).click();
    expect((await Promise.all(deleted)).every((response) => response.ok())).toBe(true);
    await expectRestored(page, ids[0]);
    await expect(page.getByTestId(`archive-task-card-${ids[1]}`)).toBeVisible();
  } finally {
    for (const id of ids) await deleteTask(page, id);
  }
});

test('backlog deletion identifies permanent loss and allows canceling', async ({ page }) => {
  const base = process.env.API_BASE_URL;
  const title = 'Permanent backlog deletion';
  const created = await page.request.post(`${base}/api/backlog`, {
    data: { title, description: 'Disposable backlog fixture', type: 'task' },
  });
  expect(created.ok()).toBe(true);
  const listed = await page.request.get(`${base}/api/backlog?search=${encodeURIComponent(title)}`);
  expect(listed.ok()).toBe(true);
  const task = unwrapTaskList(await listed.json()).find((entry) => entry.title === title);
  expect(task).toBeDefined();
  const id = task!.id;
  try {
    await page.goto('/backlog');
    await expect(page.getByRole('heading', { name: 'Backlog', exact: true })).toBeVisible();
    const trigger = page.getByRole('button', { name: `Delete backlog task ${title}`, exact: true });
    const dialogEvent = page.waitForEvent('dialog');
    const click = trigger.click();
    const dialog = await dialogEvent;
    try {
      expect(dialog.message()).toBe(
        'Permanently delete this backlog task? This action is irreversible.'
      );
    } finally {
      await dialog.dismiss();
      await click;
    }
    expect((await page.request.get(`${base}/api/backlog/${id}`)).ok()).toBe(true);
  } finally {
    await page.request.delete(`${base}/api/backlog/${id}`);
  }
});
