import { expect, test } from '@playwright/test';
import { bypassAuth, cleanupRoutes, seedTestTask, deleteTask } from './helpers/auth';
test('Results separates manual checks from attempts and rechecks the exact file version', async ({
  page,
}) => {
  await bypassAuth(page);
  await page.setViewportSize({ width: 1700, height: 980 });
  page.setDefaultTimeout(5000);
  const task = await seedTestTask(page, {
    title: 'Newsletter proof',
    startingChecks: ['Confirm the audience'],
  });
  try {
    await page.goto('/');
    await page.locator('[data-task-id="' + task.id + '"]').click();
    const detail = page.getByTestId('task-detail-panel');
    const show = async () => {
      await detail.getByRole('button', { name: 'Results', exact: true }).click();
      await detail.getByRole('tab', { name: 'Evidence', exact: true }).click();
    };
    await show();
    const list = detail.getByRole('list', { name: 'Evidence history' });
    await expect(list).toContainText('Confirm the audience');
    await expect(list).toContainText('Task record');
    const failure = {
      kind: 'check',
      title: 'Check links',
      checkId: 'links',
      state: 'failed',
      attemptId: 'earlier',
      actor: 'Sam',
      source: 'Run check',
    };
    const extra = [
      failure,
      failure,
      { ...failure, checkId: 'other', attemptId: 'later' },
      { ...failure, attemptId: 'removed' },
    ];
    await page.route('**/api/tasks/' + task.id + '/result-history', (r) =>
      r.fulfill({
        json: {
          taskId: task.id,
          revision: 2,
          objective: 'Newsletter proof',
          files: 'available',
          attempts: [
            { id: 'later', agent: 'Lee', current: true },
            { id: 'earlier', agent: 'Sam' },
          ],
          items: [
            ...extra,
            {
              kind: 'check',
              title: 'Copy failed',
              state: 'failed',
              attemptId: 'earlier',
              actor: 'Sam',
              source: 'Run check',
            },
            {
              kind: 'artifact',
              title: 'Proof.pdf',
              state: 'recorded',
              attemptId: 'later',
              actor: 'Lee',
              source: 'Work product',
              download: { productId: 'file-1', version: 2 },
            },
          ],
        },
      })
    );
    await page.route('**/api/work-products/file-1/artifact/download?version=2', (r) =>
      r.fulfill({ status: 403, json: { error: 'Access changed' } })
    );
    await detail.getByRole('button', { name: 'Plan', exact: true }).click();
    await show();
    const warning = detail.getByRole('region', { name: 'Repeated check failure' });
    await expect(warning).toHaveCount(0);
    async function reloadResults() {
      await detail.getByRole('button', { name: 'Plan', exact: true }).click();
      await show();
    }
    extra.push({ ...failure, attemptId: 'later' });
    await reloadResults();
    await expect(warning).toContainText('failed on 2 attempts');
    await warning.getByRole('button', { name: 'Attempt 1 in History' }).click();
    await expect(detail.getByRole('combobox', { name: 'Attempt', exact: true })).toBeVisible();
    extra.pop();
    extra.push({ ...failure, attemptId: 'later', state: 'verified' });
    await reloadResults();
    await expect(list).toContainText('Copy failed');
    await detail.getByRole('combobox', { name: 'Show', exact: true }).selectOption('');
    await expect(list).toContainText('verified');
    await expect(warning).toHaveCount(0);
    const filter = detail.getByRole('combobox', { name: 'Show', exact: true });
    await filter.selectOption('earlier');
    await expect(list).toContainText('Copy failed');
    await expect(list).not.toContainText('Proof.pdf');
    await filter.selectOption('later');
    await expect(list).not.toContainText('Copy failed');
    await list.getByRole('button', { name: 'Download Proof.pdf' }).click();
    await expect(list).toContainText('File unavailable or access changed.');
    await page.route('**/api/tasks/' + task.id + '/result-history', (r) =>
      r.fulfill({ status: 403, json: { error: 'Denied' } })
    );
    await reloadResults();
    await expect(detail.getByText(/Results unavailable/)).toBeVisible();
    await expect(warning).toHaveCount(0);
    await expect(list).toHaveCount(0);
  } finally {
    await cleanupRoutes(page);
    await deleteTask(page, String(task.id));
  }
});
