import { expect, test } from '@playwright/test';
import type { Task } from '@veritas-kanban/shared';
import { bypassAuth, cleanupRoutes, deleteTask, unwrapApiData } from './helpers/auth';

// Reviewer decisions require the owned local browser context.
test.use({ extraHTTPHeaders: {} });
for (const starter of ['Publish a newsletter', 'Fix a bug']) {
  test('Local checklist · ' + starter, async ({ page }, testInfo) => {
    await bypassAuth(page);
    page.setDefaultTimeout(6500);
    await page.setViewportSize({ width: 1440, height: 920 });
    const newsletter = starter === 'Publish a newsletter';
    const title = newsletter
      ? 'June newsletter for volunteers'
      : 'Restore missing check state on a checklist';
    const proof = newsletter
      ? 'June update for volunteers. The library opens at nine on Saturday.'
      : 'A step had acceptance criteria without checkbox state. The Home regression passed after the fix in PR #2073.';
    let decisions = 0;
    page.on('request', (request) => {
      if (request.method() === 'POST' && request.url().endsWith('/human-review')) decisions++;
    });
    const external = new Set<string>();
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (
        !url.protocol.startsWith('http') ||
        ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)
      )
        return route.fallback();
      external.add(url.hostname);
      return route.abort();
    });
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const panel = page.getByTestId('task-detail-panel');
    let id: string | undefined;
    const start = Date.now();
    try {
      await page.goto('/playbooks');
      await button(starter).click();
      await page.getByLabel('Playbook name').fill(title);
      if (newsletter) {
        await page.getByLabel('Step 2', { exact: true }).fill('Review the local copy');
        await page.getByLabel('Check 2 (optional)').fill('Check for private information');
        await page
          .getByLabel('Step 3', { exact: true })
          .fill('Archive the approved copy without sending it');
      }
      await button('Save private draft').click();
      await page.getByLabel('Version note').fill('Internal checklist');
      await button('Publish version').click();
      if (!newsletter) {
        await page.getByLabel('Task type', { exact: true }).selectOption('code');
      }
      await page.getByLabel('New task title').fill(title);
      await button('Preview new task').click();
      const creation = page.waitForResponse(
        (r) => r.request().method() === 'POST' && r.url().endsWith('/api/tasks')
      );
      await button('Create task').click();
      const response = await creation;
      expect(response.ok()).toBe(true);
      const task = unwrapApiData<Task>(await response.json());
      id = task.id;
      const first = Date.now() - start;
      expect(task.attempt).toBeFalsy();
      expect(task.subtasks).toHaveLength(3);
      await button('Open ' + title).click();
      await panel.getByRole('button', { name: 'Plan', exact: true }).click();
      for (const step of task.subtasks ?? []) {
        if (step.acceptanceCriteria?.length) {
          await button('Expand criteria for ' + step.title).click();
          for (const check of step.acceptanceCriteria) {
            const criterion = page.getByLabel('Mark criterion ' + check, { exact: true });
            await criterion.click();
            await expect(criterion).toBeChecked();
          }
        }
        const done = page.getByLabel('Mark subtask ' + step.title, { exact: true });
        await done.click();
        await expect(done).toBeChecked();
      }
      await panel.getByText('People', { exact: true }).click();
      await panel.getByLabel('Reviewer', { exact: true }).click();
      await page.getByRole('option', { name: /Local User/i }).click();
      await panel.getByLabel('Review note', { exact: true }).fill(proof);
      await button('Approve work').click();
      await expect(panel.getByText('Workspace review · approved')).toBeVisible();
      const status = page.getByRole('combobox', { name: 'Status', exact: true });
      await status.click();
      await page.getByRole('option', { name: 'Done', exact: true }).click();
      await expect(status).toHaveValue('Done');
      await button('Close task workspace').click();
      await page.reload();
      await expect(button(starter)).toBeVisible();
      await page.keyboard.press('Control+k');
      await page.getByRole('textbox', { name: 'Search commands' }).fill(title);
      await page.locator('[data-command-id="task-' + id + '"]').click();
      await expect(status).toHaveValue('Done');
      await expect(panel.getByText('Workspace review · closed')).toBeVisible();
      await panel.getByRole('link', { name: /^View decision on revision / }).click();
      await expect(panel.getByText(proof, { exact: true }).first()).toBeVisible();
      await expect(
        panel.getByRole('link', { name: /^Decision on revision / }).first()
      ).toBeVisible();
      await expect(panel.getByText('Review · approved', { exact: true })).toBeFocused();
      await expect(panel.getByText('Earlier revision', { exact: true })).toBeVisible();
      await expect(panel.getByText('Awaiting human review')).toHaveCount(0);
      await expect(panel.getByText('Waiting for a reviewer.')).toHaveCount(0);
      expect(decisions).toBe(1);
      expect([...external]).toEqual([]);
      console.log('Local checklist timing (ms)', starter, first, Date.now() - start);
      await testInfo.attach('Reopened review', {
        body: await page.screenshot(),
        contentType: 'image/png',
      });
    } finally {
      await cleanupRoutes(page);
      if (id) await deleteTask(page, id);
    }
  });
}
