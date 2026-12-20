import { expect, test, type Page } from '@playwright/test';
import { bypassAuth, cleanupRoutes, deleteTask, seedTestTask } from './helpers/auth';

async function exerciseRecovery(page: Page, id: string) {
  let boardStatus = 403;
  let release!: () => void;
  const delay = new Promise<void>((resolve) => {
    release = resolve;
  });
  const board = '**/api/tasks?view=board';
  const detail = '**/api/tasks/' + id;
  const card = page.locator('[data-task-id="' + id + '"]');
  await page.route(board, async (route) => {
    if (!boardStatus) return route.fallback();
    await delay;
    await route.fulfill({ status: boardStatus, json: { error: 'Task read unavailable' } });
  });
  await page.goto('/');
  try {
    await expect(page.getByRole('status', { name: 'Loading board' })).toBeVisible();
    await expect(card).toHaveCount(0);
  } finally {
    release();
  }
  const error = page.getByRole('alert').filter({ hasText: 'Task sync unavailable' });
  await expect(error).toBeVisible();
  await expect(card).toHaveCount(0);
  boardStatus = 0;
  await error.getByRole('button', { name: 'Retry', exact: true }).press('Enter');
  await expect(card).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Search tasks', exact: true })).toBeFocused();
  let fail = true;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(detail, async (route) => {
    if (!fail) return route.fallback();
    await pending;
    await route.fulfill({ status: 503, json: { error: 'Temporarily unavailable' } });
  });
  await card.press('Enter');
  const loading = page.getByRole('region', { name: 'Task details', exact: true });
  try {
    await expect(loading.getByText('Loading task details…')).toBeInViewport();
    await expect(card).toBeHidden();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  } finally {
    release();
  }
  await expect(loading.getByRole('alert')).toContainText('Task details could not be loaded.', {
    timeout: 14000,
  });
  fail = false;
  await loading.getByRole('button', { name: 'Retry', exact: true }).press('Enter');
  await expect(page.getByLabel('Task title', { exact: true })).toHaveValue('Check the delivery');
  await expect(loading).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(card).toBeFocused();
  await expect(page.getByRole('dialog')).toHaveCount(0);
}

test('board and task reads recover in the workspace with keyboard focus', async ({ page }) => {
  await bypassAuth(page);
  const task = await seedTestTask(page, { title: 'Check the delivery' });
  try {
    await exerciseRecovery(page, String(task.id));
  } finally {
    await cleanupRoutes(page);
    await deleteTask(page, String(task.id));
  }
});

test('leaving a pending task keeps focus on the card after the response arrives', async ({
  page,
}) => {
  await bypassAuth(page);
  const task = await seedTestTask(page, { title: 'Review the brief' });
  const card = page.locator('[data-task-id="' + task.id + '"]');
  let release!: () => void;
  const pending = new Promise<void>((resolve) => {
    release = resolve;
  });
  try {
    await page.goto('/');
    await expect(card).toBeVisible();
    const path = '/api/tasks/' + task.id;
    await page.route('**' + path, async (route) => {
      await pending;
      await route.fallback();
    });
    const response = page.waitForResponse((r) => new URL(r.url()).pathname === path);
    await card.press('Enter');
    const loading = page.getByRole('region', { name: 'Task details', exact: true });
    await loading.getByRole('button', { name: 'Back', exact: true }).press('Enter');
    await expect(card).toBeFocused();
    release();
    expect((await response).ok()).toBe(true);
    await expect(page.getByTestId('task-detail-panel')).toBeHidden();
    await expect(card).toBeFocused();
  } finally {
    release();
    await cleanupRoutes(page);
    await deleteTask(page, String(task.id));
  }
});
