import { test, expect } from '@playwright/test';
import { bypassAuth, cleanupRoutes } from './helpers/auth';

test('personal defaults survive restart and stay separate from project choices and teammates', async ({
  page,
}) => {
  await bypassAuth(page);
  let userId = 'sam';
  const key = 'vk.personal.v1.["local","sam"]';
  await page.route('**/api/auth/context', (r) =>
    r.fulfill({
      json: {
        userId,
        workspaceId: 'local',
        role: 'read-only',
        permissions: ['task:read', 'workspace:read'],
      },
    })
  );
  await page.route('**/api/identity/profile', (r) =>
    r.fulfill({
      json: {
        user: { id: userId },
        workspaces: [
          {
            workspace: { id: 'local', name: 'Team' },
            membership: { userId, workspaceId: 'local', status: 'active', role: 'read-only' },
          },
        ],
      },
    })
  );
  await page.addInitScript(() => {
    localStorage.setItem('veritas-kanban-theme', 'dark');
    Object.defineProperty(window, 'veritasDesktop', {
      value: { onMenuCommand: () => () => undefined },
    });
  });
  const mode = (name: string) => page.getByRole('button', { name, exact: true });
  async function choose(label: string, option: string) {
    await page.getByRole('combobox', { name: label, exact: true }).click();
    await page.getByRole('option', { name: option, exact: true }).click();
  }
  try {
    await page.goto('/#settings/general');
    await choose('Appearance', 'Light');
    await choose('Default board view', 'List');
    await mode('Cancel changes').click();
    await expect(page.getByRole('combobox', { name: 'Default board view' })).toHaveValue(
      'Shared default'
    );
    await choose('Default board view', 'Compact');
    await page.evaluate(() => {
      const write = Storage.prototype.setItem;
      Storage.prototype.setItem = function (k, v) {
        if (k.startsWith('vk.personal')) {
          Storage.prototype.setItem = write;
          throw new Error('blocked');
        }
        write.call(this, k, v);
      };
    });
    await mode('Save personal defaults').click();
    await mode('Retry save').click();
    await expect
      .poll(() => page.evaluate((k) => JSON.parse(localStorage.getItem(k) ?? '{}').layout, key))
      .toBe('compact');
    await page.goto('/');
    await expect(mode('Compact')).toHaveAttribute('aria-pressed', 'true');
    await mode('List').click();
    await choose('Filter by owner', 'No owner');
    await page.reload();
    await expect(mode('List')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('combobox', { name: 'Filter by owner' })).toHaveValue('No owner');
    await expect(page.locator('html')).toHaveAttribute('data-mantine-color-scheme', 'light');
    userId = 'eli';
    await page.reload();
    await expect(mode('Cards')).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('combobox', { name: 'Filter by owner' })).toHaveValue('All owners');
    await expect(page.locator('html')).toHaveAttribute('data-mantine-color-scheme', 'dark');
    userId = 'sam';
    await page.reload();
    await mode('Use default view').click();
    await expect(mode('Compact')).toHaveAttribute('aria-pressed', 'true');
    await page.evaluate((k) => localStorage.setItem(k, '{'), key);
    await page.reload();
    await expect(mode('Cards')).toHaveAttribute('aria-pressed', 'true');
  } finally {
    await cleanupRoutes(page);
  }
});
