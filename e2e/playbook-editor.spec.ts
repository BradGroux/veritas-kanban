import { test, expect } from '@playwright/test';
import { bypassAuth, cleanupRoutes, deleteTask, unwrapApiData } from './helpers/auth';
import type { Task } from '@veritas-kanban/shared';
test('Publish privately, cancel a preview and reuse one checklist twice', async ({ page }) => {
  await bypassAuth(page);
  await page.setViewportSize({ width: 1350, height: 900 });
  page.setDefaultTimeout(5500);
  const created: Task[] = [];
  const writes: string[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST') writes.push(new URL(r.url()).pathname);
  });
  const click = (name: string) => page.getByRole('button', { name, exact: true }).click();
  try {
    await page.goto('/playbooks');
    await click('Publish a newsletter');
    await page.getByRole('button', { name: 'Move up' }).nth(1).click();
    await expect(page.getByLabel('Step 1', { exact: true })).toHaveValue('Send a test');
    await page.getByLabel('Check 1 (optional)').fill('Open on a tablet');
    await click('Save private draft');
    const registration = await page.request.post(
      process.env.API_BASE_URL + '/api/agents/register',
      {
        headers: { 'X-API-Key': String(process.env.VERITAS_ADMIN_KEY) },
        data: { id: 'codex', name: 'Fixture Codex' },
      }
    );
    expect(registration.ok()).toBe(true);
    await page.getByLabel('Version note').fill('First checklist');
    await click('Publish version');
    await click('Preview new task');
    await click('Cancel');
    expect(writes.filter((p) => p.endsWith('/tasks'))).toHaveLength(0);
    for (const title of ['First issue', 'Second issue']) {
      await page.getByLabel('New task title').fill(title);
      await click('Preview new task');
      const response = page.waitForResponse(
        (r) => r.request().method() === 'POST' && r.url().endsWith('/tasks')
      );
      await click('Create task');
      const r = await response;
      expect(r.ok(), await r.text()).toBe(true);
      const task = unwrapApiData<Task>(await r.json());
      created.push(task);
      expect(task.subtasks?.[0]).toMatchObject({
        title: 'Send a test',
        acceptanceCriteria: ['Open on a tablet'],
        completed: false,
      });
      expect(task.type).toBe('content');
      expect(task.agent).toBeFalsy();
      await expect(page.getByRole('button', { name: 'Open ' + title })).toBeVisible();
    }
    expect(created[0].subtasks?.[0].id).not.toEqual(created[1].subtasks?.[0].id);
    await page.getByLabel('Work to create').selectOption('0');
    await page.getByLabel('AI helper').selectOption('codex');
    await page.getByLabel('New task title').fill('Test on tablet');
    await click('Preview new task');
    const single = page.waitForResponse(
      (r) => r.request().method() === 'POST' && r.url().endsWith('/tasks')
    );
    await click('Create task');
    const one = await single;
    expect(one.ok(), await one.text()).toBe(true);
    const step = unwrapApiData<Task>(await one.json());
    created.push(step);
    expect(step.agent).toBe('codex');
    expect(step.subtasks).toHaveLength(1);
    expect(step.attempt).toBeFalsy();
    await click('Duplicate privately');
    await expect(page.getByLabel('Playbook name')).toHaveValue('Publish a newsletter (copy)');
    expect(writes.some((p) => p.endsWith('/runs') || p.includes('/agents/'))).toBe(false);
  } finally {
    await cleanupRoutes(page);
    for (const t of created) await deleteTask(page, t.id);
  }
});
test('Blank task works when optional libraries and helpers are unavailable', async ({ page }) => {
  await bypassAuth(page);
  for (const segment of ['workflows', 'templates', 'config'])
    await page.route('**/api/' + segment, (r) =>
      r.fulfill({ status: 403, json: { error: 'Disabled' } })
    );
  let id: string | undefined;
  try {
    await page.goto('/playbooks');
    await page.getByRole('button', { name: 'Blank task' }).click({ timeout: 5000 });
    const creationPage = page.getByRole('region', { name: 'Create New Task' });
    await expect(creationPage).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await creationPage
      .getByLabel('Title', { exact: true })
      .fill('Write a short update', { timeout: 5000 });
    const response = page.waitForResponse(
      (r) => r.url().endsWith('/api/tasks') && r.request().method() === 'POST'
    );
    await creationPage.getByRole('button', { name: 'Create Task', exact: true }).click();
    const created = unwrapApiData<Task>(await (await response).json());
    id = created.id;
    expect(created.title).toBe('Write a short update');
    expect(created.attempt).toBeFalsy();
  } finally {
    await cleanupRoutes(page);
    if (id) await deleteTask(page, id);
  }
});
