import { test, expect } from '@playwright/test';
import { bypassAuth, cleanupRoutes, seedTestTask, deleteTask } from './helpers/auth';

test('project switch restores the board and rejects a stale pin', async ({ page }) => {
  await bypassAuth(page);
  const ids: string[] = [];
  try {
    for (const project of ['Cedar', 'Oak']) {
      const task = await seedTestTask(page, { project, title: project + ' itinerary' });
      ids.push(String(task.id));
    }
    await page.setViewportSize({ width: 1440, height: 780 });
    await page.addInitScript(() => {
      localStorage.setItem('veritas.desktop.leftRailOpen', 'true');
      Object.defineProperty(window, 'veritasDesktop', {
        value: { onMenuCommand: () => () => undefined },
      });
    });
    await page.goto('/');
    const open = page.getByRole('button', { name: /Switch project,/ });
    await expect(open).toBeVisible();
    await page.keyboard.press('Alt+Shift+KeyP');
    await expect(page.getByRole('heading', { name: 'Projects', exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Pin Cedar' }).click();
    await expect(page.getByRole('button', { name: 'Unpin Cedar' })).toBeVisible();
    await page.getByRole('button', { name: 'Open Cedar' }).click();
    await expect(open).toHaveAccessibleName('Switch project, Cedar');
    await page.getByRole('button', { name: 'List', exact: true }).click();
    await page.getByLabel('Search tasks', { exact: true }).fill('itinerary');
    await page.getByRole('button', { name: 'Collapse left sidebar' }).click();
    await page.getByRole('button', { name: 'New Task', exact: true }).first().click();
    await expect(page.getByRole('combobox', { name: 'Project (optional)' })).toHaveValue('Cedar');
    await page.getByRole('button', { name: 'Cancel', exact: true }).click();
    await page.setViewportSize({ width: 1440, height: 380 });
    const main = page.locator('#main-content');
    await main.evaluate((node) => {
      node.scrollTop = 64;
    });
    await expect.poll(() => main.evaluate((node) => node.scrollTop)).toBe(64);
    const choose = async (name: string) => {
      await open.click();
      await page.getByRole('menuitem', { name, exact: true }).click();
    };
    await choose('Oak');
    await expect(open).toHaveAccessibleName('Switch project, Oak');
    await expect(page.getByLabel('Search tasks', { exact: true })).toHaveValue('');
    await page.getByRole('button', { name: 'Compact', exact: true }).click();
    await page.getByRole('button', { name: 'Expand left sidebar' }).click();
    await open.click();
    await page.getByRole('menuitem', { name: /Cedar/ }).click();
    await expect(page.getByLabel('Search tasks', { exact: true })).toHaveValue('itinerary');
    expect(
      await page.evaluate(() =>
        Object.keys(localStorage)
          .filter((key) => key.startsWith('vk.project.'))
          .map((key) => localStorage.getItem(key))
          .join('')
      )
    ).not.toContain('itinerary');
    await expect.poll(() => main.evaluate((node) => node.scrollTop)).toBe(64);
    await expect(page.getByRole('button', { name: 'List', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await expect(page.getByRole('button', { name: 'Expand left sidebar' })).toBeVisible();
    await choose('Oak');
    await expect(page).toHaveURL(/project=Oak/);
    await page.reload();
    await expect(open).toHaveAccessibleName('Switch project, Oak');
    await expect(page.getByRole('button', { name: 'Compact', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await page.route('**/api/task-projects', (r) =>
      r.fulfill({ json: [{ id: 'Oak', label: 'Oak' }] })
    );
    await open.click();
    await page.getByRole('menuitem', { name: /Cedar/ }).click();
    await expect(page.getByText('Could not switch project').first()).toBeVisible();
    await expect(open).toHaveAccessibleName('Switch project, Oak');
    await expect(page.getByRole('button', { name: 'Compact', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
    await expect
      .poll(() =>
        page.evaluate(() =>
          Object.keys(localStorage)
            .filter((k) => k.endsWith('.pins'))
            .map((k) => localStorage.getItem(k))
        )
      )
      .toEqual(['[]']);
    await page.setViewportSize({ width: 375, height: 800 });
    await expect(open).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
      .toBeLessThanOrEqual(375);
  } finally {
    for (const id of ids) await deleteTask(page, id);
    await cleanupRoutes(page);
  }
});
