import { test, expect } from '@playwright/test';
import { bypassAuth, cleanupRoutes, seedTestTask, deleteTask } from './helpers/auth';
test('preview, cancel, apply and undo a local export with no tracker calls', async ({ page }) => {
  await bypassAuth(page);
  const task = await seedTestTask(page, { project: 'Letters' });
  const actions: string[] = [];
  const external: string[] = [];
  page.on('request', (req) => {
    const url = new URL(req.url());
    if (url.pathname.endsWith('/task-imports')) {
      actions.push(req.postDataJSON().action);
      expect(req.postData()).not.toContain('secret-label');
    }
    if (/github\.com|linear\.app|atlassian\.net/.test(url.hostname)) external.push(url.hostname);
  });
  try {
    await page.goto('/projects');
    const open = async () => {
      await page.getByRole('button', { name: 'Offline import' }).click();
      const dialog = page.getByRole('dialog', { name: 'Offline issue import' });
      await dialog.getByRole('combobox', { name: 'Destination project' }).click();
      await page.getByRole('option', { name: 'Letters' }).click();
      await dialog.locator('input[type=file]').setInputFiles({
        name: 'issues.csv',
        mimeType: 'text/csv',
        buffer: Buffer.from(
          'Issue key,Summary,Labels\nVK-24,Review copy,secret-label\nVK-24,Again,\n,No key,'
        ),
      });
      await dialog.getByRole('button', { name: 'Preview rows' }).click();
      await expect(dialog).toContainText('1 ready · 1 duplicate · 1 error');
      return dialog;
    };
    const first = await open();
    await first.getByRole('button', { name: 'Cancel' }).click();
    expect(actions).toEqual(['preview']);
    const dialog = await open();
    await dialog.getByRole('button', { name: /Import 1 task/ }).click();
    await expect(dialog).toContainText('1 created');
    await dialog.getByRole('button', { name: /Undo by archiving/ }).click();
    await expect(dialog).toContainText('1 moved to Archive');
    expect(actions).toEqual(['preview', 'preview', 'apply', 'undo']);
    expect(external).toEqual([]);
  } finally {
    await deleteTask(page, String(task.id));
    await cleanupRoutes(page);
  }
});
