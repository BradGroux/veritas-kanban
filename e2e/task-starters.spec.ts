import { test, expect } from '@playwright/test';
import { bypassAuth, cleanupRoutes, deleteTask, unwrapApiData } from './helpers/auth';
import type { Task } from '@veritas-kanban/shared';

test('Getting started and New Task share independent editable checks', async ({ page }) => {
  await bypassAuth(page);
  const created: Task[] = [];
  try {
    await page.goto('/');
    await page.getByRole('button', { name: 'About VERITAS from Digital Meld' }).first().click();
    await page.getByRole('button', { name: 'Getting started', exact: true }).click();
    await page.getByRole('button', { name: 'Start from a template' }).click();
    const creationPage = page.getByRole('region', { name: 'Create New Task' });
    await expect(creationPage).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    const picker = creationPage.getByLabel('Task template', { exact: true });
    const checks = creationPage.getByLabel('Starting checks (optional)', { exact: true });
    const title = creationPage.getByLabel('Title', { exact: true });
    const choose = async (name: string) => {
      await picker.click();
      await page.getByRole('option', { name, exact: true }).first().click();
    };
    await choose('Release review');
    await expect(checks).toHaveValue(/release notes/);
    await creationPage.getByRole('button', { name: 'Cancel' }).click();
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 844 });
      await page.getByRole('button', { name: 'New Task', exact: true }).first().click();
      await expect(title).toHaveValue('');
      await expect(checks).toHaveValue('');
      await expect(picker).toHaveValue('No template');
      await choose('Design review');
      await expect(checks).toHaveValue(/contrast/);
      await choose('Bug report');
      await expect(checks).toHaveValue(/reproduce/);
      await title.fill('Check form at ' + width);
      await checks.fill('Reproduce\nCheck layout at ' + width);
      await creationPage.getByLabel('Board column', { exact: true }).click();
      await page.getByRole('option', { name: 'Done', exact: true }).click();
      const write = page.waitForResponse(
        (r) => r.url().endsWith('/api/tasks') && r.request().method() === 'POST'
      );
      await creationPage.getByRole('button', { name: 'Create Task', exact: true }).click();
      const response = await write;
      expect(response.ok()).toBeTruthy();
      const task = unwrapApiData<Task>(await response.json());
      created.push(task);
      await expect(creationPage).toBeHidden();
      expect(task.status).toBe('done');
      expect(task.verificationSteps?.map((s) => s.description)).toEqual([
        'Reproduce',
        'Check layout at ' + width,
      ]);
      expect(task.verificationSteps?.every((s) => !s.checked)).toBe(true);
    }
    expect(new Set(created.flatMap((t) => t.verificationSteps?.map((s) => s.id))).size).toBe(4);
    for (const target of [
      { status: 'removed-column' },
      { requireActiveProject: true, project: 'removed-project' },
    ]) {
      const status = await page.evaluate(
        async (target) =>
          (
            await fetch('/api/tasks', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ title: 'Invalid destination', ...target }),
            })
          ).status,
        target
      );
      expect(status).toBe(400);
    }
  } finally {
    for (const task of created) await deleteTask(page, task.id);
    await cleanupRoutes(page);
  }
});

test('saved template preview opens its editable defaults without creating a task', async ({
  page,
}) => {
  await bypassAuth(page);
  try {
    await page.route('**/api/templates', (route) =>
      route.fulfill({
        json: [
          {
            id: 'saved-example',
            name: 'Invitation draft',
            version: 1,
            created: '2026-09-04T00:00:00Z',
            updated: '2026-09-04T00:00:00Z',
            taskDefaults: { descriptionTemplate: 'Review the invitation copy' },
          },
        ],
      })
    );
    let posts = 0;
    page.on('request', (r) => {
      if (r.method() === 'POST' && r.url().endsWith('/api/tasks')) posts++;
    });
    await page.goto('/templates');
    await page.getByText('Invitation draft', { exact: true }).first().click();
    await page.getByRole('button', { name: 'Use template' }).first().click();
    const creationPage = page.getByRole('region', { name: 'Create New Task' });
    await expect(creationPage).toBeVisible();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect(creationPage.getByLabel('Description', { exact: true })).toHaveValue(
      'Review the invitation copy'
    );
    await creationPage.getByRole('button', { name: 'Cancel' }).click();
    expect(posts).toBe(0);
  } finally {
    await cleanupRoutes(page);
  }
});
