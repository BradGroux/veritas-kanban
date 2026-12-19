import { test, expect } from '@playwright/test';
import { bypassAuth, cleanupRoutes, seedTestTask, deleteTask } from './helpers/auth';

for (const desktop of [false, true])
  test(
    'Board shortcuts, focus and announcements in ' + (desktop ? 'desktop shell' : 'web'),
    async ({ page }) => {
      await bypassAuth(page);
      const ids: string[] = [];
      try {
        for (const project of ['Cedar', 'Oak'])
          ids.push(
            String((await seedTestTask(page, { project, title: project + ' itinerary' })).id)
          );
        if (desktop)
          await page.addInitScript(() =>
            Object.defineProperty(window, 'veritasDesktop', {
              value: { onMenuCommand: () => () => undefined },
            })
          );
        await page.goto('/');
        const row = page.locator('[data-task-id="' + ids[0] + '"]');
        const input = page.getByLabel('Rename task', { exact: true });
        const status = page
          .locator('[aria-live=polite]')
          .filter({ hasText: /moved to|Move failed|cannot be moved|Renamed task/ })
          .first();
        await expect(row).toBeVisible();
        if (desktop) await page.getByRole('button', { name: 'List', exact: true }).click();
        await row.press('F2');
        await input.fill('Temporary');
        await input.press('d');
        await input.press('Escape');
        await expect(row).toBeFocused();
        await expect(row).toContainText('Cedar itinerary');
        await row.press('F2');
        await input.fill('Revised trip');
        await input.press('Enter');
        await expect(row).toContainText('Revised trip');
        await expect(status).toContainText('Renamed task');
        await row.press(']');
        await expect(status).toContainText('Revised trip moved to');
        await row.press('[');
        await expect(status).toContainText(/moved to To.?Do/i);
        const url = process.env.API_BASE_URL + '/api/settings/transition-hooks';
        const initial = (await (await page.request.get(url)).json()).data;
        const original = initial.data ?? initial;
        try {
          expect(
            (
              await page.request.put(url, {
                data: {
                  enabled: true,
                  rules: [
                    {
                      id: 'test',
                      name: 'Review',
                      enabled: true,
                      from: '*',
                      to: 'done',
                      actions: [],
                      gates: [
                        {
                          id: 'approval',
                          type: 'require-human-approval',
                          name: 'Approval',
                          enabled: true,
                        },
                      ],
                    },
                  ],
                },
              })
            ).ok()
          ).toBe(true);
          await row.press('d');
          await expect(status).toContainText('Move failed');
        } finally {
          expect((await page.request.put(url, { data: original })).ok()).toBe(true);
        }
        await row.press('d');
        await expect(status).toContainText('moved to Done');
        await row.press('Alt+2');
        await expect(row).toHaveCount(0);
        await page.keyboard.press('Alt+1');
        await expect(row).toBeVisible();
        await page.route('**/api/auth/context', (r) =>
          r.fulfill({
            json: {
              role: 'read-only',
              userId: 'eli',
              permissions: ['task:read', 'workspace:read'],
            },
          })
        );
        await page.reload();
        await row.press('[');
        await expect(status).toContainText('cannot be moved');
        await row.press('F2');
        await expect(input).toHaveCount(0);
      } finally {
        await cleanupRoutes(page);
        for (const id of ids) await deleteTask(page, id);
      }
    }
  );
