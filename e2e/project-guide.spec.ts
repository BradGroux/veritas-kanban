import { test, expect } from '@playwright/test';
import { bypassAuth, cleanupRoutes, seedTestTask, deleteTask } from './helpers/auth';

test('A campaign guide stays optional and rechecks task context before copying', async ({
  page,
}) => {
  await bypassAuth(page);
  page.setDefaultTimeout(6000);
  await page.setViewportSize({ width: 1500, height: 960 });
  const task = await seedTestTask(page, { title: 'Draft welcome', project: 'Welcome' });
  const related = await seedTestTask(page, { title: 'Check calendar', project: 'Calendar' });
  try {
    await page.goto('/');
    await page.keyboard.press('Alt+Shift+KeyP');
    const card = page
      .getByRole('article')
      .filter({ has: page.getByRole('heading', { name: 'Welcome', exact: true }) });
    await card.getByText('Project guide').click();
    await card.getByText('Add guide').click();
    await card.getByLabel('Purpose').fill('Share the launch calendar');
    await card.getByLabel('Owner').fill('Casey');
    await card.getByLabel('Work type').selectOption('Campaign');
    await card.getByText('Optional details').click();
    await card.getByLabel('Related projects').click();
    await page.getByRole('option', { name: 'Calendar' }).click();
    await page.keyboard.press('Escape');
    await card.getByText('Save guide').click();
    await expect(card.getByText('Owner · Casey')).toBeVisible();
    await deleteTask(page, String(related.id));
    await card.getByRole('button', { name: 'Open Welcome' }).click();
    await page.locator('[data-task-id="' + task.id + '"]').click();
    const detail = page.getByTestId('task-detail-panel');
    await detail.getByRole('button', { name: 'Results', exact: true }).click();
    await detail.getByText('Prepare brief').click();
    await detail.getByText('Preview project context for AI').click();
    await expect(detail.getByText('Unavailable projects excluded.')).toBeVisible();
    await expect(detail.locator('pre').filter({ hasText: 'Work type' })).toHaveText(
      'Work type: Campaign\nData handling: Ask before sharing\nRelated projects: 0'
    );
    await page.route('**/project-guides/preview?*', (r) =>
      r.fulfill({ status: 403, json: { error: 'Access changed' } })
    );
    await detail.getByText('Copy project context').click();
    await expect(detail.getByText('Project context unavailable.')).toBeVisible();
    await expect(detail.getByText(/Work type: Campaign/)).toHaveCount(0);
  } finally {
    await cleanupRoutes(page);
    await deleteTask(page, String(task.id));
  }
});
