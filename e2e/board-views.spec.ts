import { expect, test } from '@playwright/test';
import { bypassAuth, cleanupRoutes, deleteTask, seedTestTask } from './helpers/auth';

for (const width of [390, 1440]) {
  test('shared board views at ' + width, async ({ page }) => {
    await page.setViewportSize({ width, height: 860 });
    await bypassAuth(page);
    const ids: string[] = [];
    try {
      const first = await seedTestTask(page, {
        title: 'Alpha itinerary',
        dueDate: '2020-01-02',
        subtasks: [{ id: 'a', title: 'Confirm launch', completed: false, created: '2026-01-01' }],
      });
      ids.push(String(first.id));
      const second = await seedTestTask(page, {
        title: 'Zulu itinerary ' + 'extended'.repeat(18),
        status: 'blocked',
      });
      ids.push(String(second.id));
      await page.goto('/');
      const layout = page.getByRole('group', { name: 'Board layout' });
      const choose = async (name: string) =>
        layout.getByRole('button', { name, exact: true }).click();
      const row = page.locator('[data-task-id="' + first.id + '"]');
      await expect(row).toContainText('Confirm launch');
      const initial = await row.evaluate((element) => element.getBoundingClientRect().height);
      await choose('Compact');
      await expect(row).toContainText('Confirm launch');
      await expect
        .poll(() => row.evaluate((element) => element.getBoundingClientRect().height))
        .toBeLessThan(initial);
      if (width === 390) {
        const stages = page.getByRole('group', { name: 'Board stage' });
        await stages.getByRole('button', { name: /Blocked/ }).click();
        await expect(row).toHaveCount(0);
        await stages.getByRole('button', { name: /^All/ }).click();
      } else {
        await page.getByLabel('Search tasks', { exact: true }).fill('itinerary');
      }
      await choose('List');
      const sort = page.getByRole('group', { name: 'Sort tasks' });
      const title = sort.getByRole('button', { name: 'Title' });
      await title.click();
      const list = page.getByRole('list', { name: 'Tasks', exact: true });
      await expect(list.getByRole('listitem')).toHaveCount(2);
      await expect(list.getByRole('listitem').first()).toContainText('Alpha itinerary');
      await expect(row).toContainText('Overdue');
      await expect(row).toContainText('Confirm launch');
      await expect
        .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
        .toBe(width);
      await title.click();
      await expect(list.getByRole('listitem').first()).toContainText('Zulu itinerary');
      await row.click();
      const previous = page.getByRole('button', { name: 'Previous task', exact: true });
      await previous.click();
      await expect(page.getByRole('dialog', { name: /Task workspace: Zulu/ })).toBeVisible();
      await page.getByRole('button', { name: 'Next task', exact: true }).click();
      await expect(page.getByRole('dialog', { name: /Task workspace: Alpha/ })).toBeVisible();
      await page.getByRole('button', { name: 'Close task workspace' }).click();
      await expect(row).toBeFocused();
      await page.getByRole('button', { name: 'Select', exact: true }).click();
      await list.getByRole('checkbox', { name: 'Select Alpha itinerary' }).check();
      await choose('Cards');
      await expect(page.getByRole('toolbar', { name: 'Bulk actions' })).toContainText('1 selected');
      await choose('List');
      await expect(list.getByRole('checkbox', { name: 'Select Alpha itinerary' })).toBeChecked();
      if (width === 1440)
        await expect(page.getByLabel('Search tasks', { exact: true })).toHaveValue('itinerary');
    } finally {
      await cleanupRoutes(page);
      for (const id of ids) await deleteTask(page, id);
    }
  });
}
