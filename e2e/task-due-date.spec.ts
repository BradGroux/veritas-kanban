import { test, expect } from '@playwright/test';
import { bypassAuth, cleanupRoutes, deleteTask, seedTestTask } from './helpers/auth';

test.use({ timezoneId: 'America/Los_Angeles' });
test('keeps the calendar day through edits, reload and removal', async ({ page }) => {
  await bypassAuth(page);
  const task = await seedTestTask(page, { title: 'Review itinerary', type: 'research' });
  try {
    await page.goto('/');
    const card = page.locator('[data-task-id="' + task.id + '"]');
    const field = page.getByLabel('Due date', { exact: true });
    const save = async (date: string) => {
      const response = page.waitForResponse(
        (r) => r.url().endsWith('/tasks/' + task.id) && r.request().method() === 'PATCH'
      );
      await field.fill(date);
      expect((await response).ok()).toBeTruthy();
    };
    await card.click();
    await save('2020-01-02');
    await page.reload();
    await expect(card.locator('time[datetime="2020-01-02"]')).toContainText('Overdue');
    await card.click();
    await expect(field).toHaveValue('2020-01-02');
    const today = await page.evaluate(() => new Intl.DateTimeFormat('sv-SE').format(new Date()));
    await save(today);
    await page.keyboard.press('Escape');
    await expect(card.locator('time')).toContainText('Today');
    await card.click();
    await save('');
    await page.reload();
    await expect(card).toBeVisible();
    await expect(card.locator('time')).toHaveCount(0);
  } finally {
    await cleanupRoutes(page);
    await deleteTask(page, task.id);
  }
});
