import { test, expect } from '@playwright/test';
import { bypassAuth, cleanupRoutes, deleteTask, unwrapApiData } from './helpers/auth';
import type { Task } from '@veritas-kanban/shared';
import { starterPlaybooks } from '../shared/src/utils/playbook-catalog';

for (const key of ['release', 'request'] as const) {
  const starter = starterPlaybooks[key];
  test('Local pilot · ' + starter.name, async ({ page }) => {
    await bypassAuth(page);
    page.setDefaultTimeout(6500);
    await page.setViewportSize({ width: 1440, height: 920 });
    const external = new Set<string>();
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (
        ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
        !url.protocol.startsWith('http')
      )
        return route.fallback();
      external.add(url.hostname);
      return route.abort();
    });
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const title =
      key === 'release' ? 'Prepare the welcome email' : 'Keep missing checks visible on Home';
    let id: string | undefined;
    const start = Date.now();
    try {
      await page.goto('/playbooks');
      await page.getByText('More examples', { exact: true }).click();
      await button(starter.name).click();
      await page.getByLabel('Playbook name').fill(title);
      if (key === 'release') {
        await page.getByLabel('Step 4', { exact: true }).fill('Archive the reviewed draft');
        await page
          .getByLabel('Check 4 (optional)')
          .fill('Confirm the local copy opens without sending it');
      }
      await button('Save private draft').click();
      await page.getByLabel('Version note').fill('Pilot');
      await button('Publish version').click();
      if (key === 'request')
        await page.getByLabel('Task type', { exact: true }).selectOption('code');
      await button('Preview new task').click();
      const pending = page.waitForResponse(
        (r) => r.request().method() === 'POST' && r.url().endsWith('/api/tasks')
      );
      await button('Create task').click();
      const response = await pending;
      expect(response.ok()).toBe(true);
      const task = unwrapApiData<Task>(await response.json());
      id = task.id;
      const first = Date.now() - start;
      expect(task.attempt).toBeFalsy();
      expect(task.subtasks?.length).toBe(4);
      await button('Open ' + title).click();
      const panel = page.getByTestId('task-detail-panel');
      await panel.getByRole('button', { name: 'Plan', exact: true }).click();
      if (key === 'release') {
        for (const step of task.subtasks ?? []) {
          await button('Expand criteria for ' + step.title).click();
          const criterion = page.getByLabel('Mark criterion ' + step.acceptanceCriteria![0], {
            exact: true,
          });
          await criterion.click();
          await expect(criterion).toBeChecked();
          const done = page.getByLabel('Mark subtask ' + step.title, { exact: true });
          await done.click();
          await expect(done).toBeChecked();
        }
        const status = page.getByRole('combobox', { name: 'Status', exact: true });
        await status.click();
        await page.getByRole('option', { name: 'Done', exact: true }).click();
        await expect(status).toHaveValue('Done');
        await button('Close task workspace').click();
        await page.reload();
        await expect(page.getByText('More examples', { exact: true })).toBeVisible();
        await page.keyboard.press('Control+k');
        await page.getByRole('textbox', { name: 'Search commands' }).fill(title);
        await page.locator('[data-command-id="task-' + id + '"]').click();
        await expect(status).toHaveValue('Done');
      } else {
        await button('View checks and evidence').click();
        await expect(page.getByRole('region', { name: 'Work summary' })).toContainText(
          'No current run'
        );
        await expect(page.getByRole('region', { name: 'Work summary' })).toContainText(
          'No current decision'
        );
      }
      console.log(
        'Internal timing',
        key,
        first,
        Date.now() - start,
        'external origins blocked',
        external.size
      );
    } finally {
      await cleanupRoutes(page);
      if (id) await deleteTask(page, id);
    }
  });
}
