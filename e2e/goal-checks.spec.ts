import { test, expect } from '@playwright/test';
import { bypassAuth, seedTestTask, deleteTask, cleanupRoutes } from './helpers/auth';

test('Plan revises one check without losing previous results', async ({ page }) => {
  await bypassAuth(page);
  const task = await seedTestTask(page, { title: 'Software release', type: 'task' });
  try {
    await page.goto('/');
    await page.locator('[data-task-id="' + task.id + '"]').click();
    const section = page.getByRole('region', { name: 'Goal and checks' });
    const click = (name: string) => section.getByRole('button', { name, exact: true }).click();
    await click('Add goal');
    await section.getByLabel('What does success look like?').fill('Ready to publish');
    for (const [index, label] of ['Human review', 'Test the fix'].entries()) {
      await click('Add check');
      await section.getByLabel('Check ' + (index + 1), { exact: true }).fill(label);
    }
    await click('Save goal');
    const review = section.getByRole('checkbox', { name: 'Human review' });
    await review.click();
    await expect(review).toBeChecked();
    await click('Edit goal');
    await section.getByLabel('Check 2', { exact: true }).fill('Run regression test');
    await click('Save goal');
    await expect(section.getByText('Check again after change')).toBeVisible();
    await expect(review).toBeChecked();
    await section.getByText('Previous results').click();
    await expect(section).toContainText('Human review · Checked');
    await expect(section).toContainText('Test the fix · Open');
  } finally {
    await cleanupRoutes(page);
    await deleteTask(page, String(task.id));
  }
});
