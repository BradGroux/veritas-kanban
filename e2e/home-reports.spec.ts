import { expect, test } from '@playwright/test';
import { bypassAuth, cleanupRoutes, deleteTask, seedTestTask } from './helpers/auth';
test.use({ timezoneId: 'America/Los_Angeles' });
test('Home reports use local completion dates and restore the matching tasks', async ({ page }) => {
  await bypassAuth(page);
  const ids: string[] = [];
  try {
    for (const spec of [
      { title: 'Publish', status: 'done' },
      { title: 'Follow up', status: 'blocked', startingChecks: ['Check one', 'Check two'] },
      { title: 'Elsewhere', project: 'Oak' },
    ]) {
      const task = await seedTestTask(page, { project: 'Cedar', ...spec });
      ids.push(String(task.id));
    }
    await page.goto('/home');
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    await button('Reports').first().click();
    const project = page.getByRole('combobox', { name: 'Project', exact: true });
    await project.selectOption('Cedar');
    await expect(button('Blocked · 1')).toBeVisible();
    await expect(button('Open · 1')).toBeVisible();
    await expect(button('Pending checks · 2')).toBeVisible();
    await expect(
      page.getByText('1 without a recorded date excluded.', { exact: false })
    ).toHaveCount(0);
    await page.route('**/api/activity/completions', (r) =>
      r.fulfill({ json: [{ id: ids[0], completed: '2026-03-09T06:59:59Z' }, { id: ids[1] }] })
    );
    await page.reload();
    await page.getByLabel('Through', { exact: true }).fill('2026-03-09');
    const row = page.getByRole('row').filter({ hasText: '2026-03-08' });
    await expect(row.getByRole('cell')).toHaveText('1');
    // The report lists only dates with completions. The UTC date has no local entry.
    await expect(page.getByRole('row').filter({ hasText: '2026-03-09' })).toHaveCount(0);
    await expect(
      page.getByRole('table', { name: 'Completed tasks by local date' }).getByRole('cell')
    ).toHaveCount(1);
    await expect(row.locator('[aria-hidden=true] > div')).toHaveCSS('width', /^[1-9]/);
    await button('2026-03-08').click();
    await button('Publish').click();
    await button('Close task workspace').click();
    await expect(page.getByLabel('Through', { exact: true })).toHaveValue('2026-03-09');
    await expect(project).toHaveValue('Cedar');
    await expect(button('Publish')).toBeVisible();
  } finally {
    await cleanupRoutes(page);
    for (const id of ids) await deleteTask(page, id);
  }
});
