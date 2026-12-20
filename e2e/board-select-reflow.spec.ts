import { expect, test, type Locator } from '@playwright/test';
import { bypassAuth, cleanupRoutes, deleteTask, seedTestTask } from './helpers/auth';

async function expectWithinWidth(locator: Locator) {
  await expect(locator).toBeVisible();
  await expect
    .poll(() =>
      locator.evaluate((element) => {
        const { left, right } = element.getBoundingClientRect();
        return left >= 0 && right <= document.documentElement.clientWidth + 1;
      })
    )
    .toBe(true);
}

for (const width of [320, 639, 640, 641, 768]) {
  test(`Board selection fits at ${width}px and keeps keyboard controls reachable`, async ({
    page,
  }) => {
    await bypassAuth(page);
    await page.setViewportSize({ width, height: 900 });
    const title = `Selection reflow ${width}`;
    const task = await seedTestTask(page, { title });
    try {
      await page.goto('/');
      const search = page.getByRole('textbox', { name: 'Search tasks', exact: true });
      await search.fill(title);
      const card = page.locator(`[data-task-id="${task.id}"]`);
      await expect(card).toBeVisible();

      const expectNoOverflow = () =>
        expect
          .poll(() => page.evaluate(() => document.documentElement.scrollWidth - innerWidth))
          .toBeLessThanOrEqual(1);
      const select = page.getByRole('button', { name: 'Select', exact: true });
      await expectNoOverflow();
      await expectWithinWidth(select);

      await search.focus();
      for (
        let tab = 0;
        tab < 20 && !(await select.evaluate((el) => el === document.activeElement));
        tab++
      ) {
        await page.keyboard.press('Tab');
      }
      await expect(select).toBeFocused();
      await expectWithinWidth(select);
      await page.keyboard.press('Enter');

      const toolbar = page.getByRole('toolbar', { name: 'Bulk actions' });
      const selectAll = toolbar.getByRole('button', { name: 'Select all tasks' });
      await expectWithinWidth(selectAll);
      await selectAll.press('Enter');
      await expect(toolbar.getByRole('status')).toHaveText('1 selected');
      const remove = toolbar.getByRole('button', { name: 'Delete', exact: true });
      await expectWithinWidth(remove);
      await expectNoOverflow();
      await remove.press('Enter');
      const confirmation = page.getByRole('region', { name: 'Delete 1 task?' });
      await expect(confirmation.getByRole('button', { name: 'Cancel', exact: true })).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(confirmation).toBeHidden();
      await expect(remove).toBeFocused();
      await toolbar.getByRole('button', { name: 'Exit selection mode' }).press('Enter');
      await expect(select).toBeVisible();

      const newTask = page.getByRole('button', { name: 'New Task', exact: true }).first();
      await newTask.press('Enter');
      const creation = page.getByRole('region', { name: 'Create New Task' });
      await expect(creation).toBeVisible();
      await expect(page.getByRole('dialog')).toHaveCount(0);
      await expect(creation).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(creation).toBeHidden();
      await expect(newTask).toBeFocused();
    } finally {
      await deleteTask(page, task.id as string);
      await cleanupRoutes(page);
    }
  });
}
