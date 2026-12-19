import { expect, test } from '@playwright/test';
import { bypassAuth, cleanupRoutes, deleteTask, seedTestTask } from './helpers/auth';
test('Quick find restores the project chat draft and reuses the request after a failed send', async ({
  page,
}) => {
  await bypassAuth(page);
  page.setDefaultTimeout(4500);
  const ids: string[] = [];
  try {
    for (const project of ['Cedar', 'Oak'])
      ids.push(String((await seedTestTask(page, { project, title: project + ' guide' })).id));
    await page.addInitScript(() =>
      Object.defineProperty(window, 'veritasDesktop', {
        value: { onMenuCommand: () => () => undefined },
      })
    );
    const sends: { projectId: string; operationId: string }[] = [];
    await page.route('**/api/chat/send', (r) => {
      sends.push(r.request().postDataJSON());
      return sends.length === 1
        ? r.abort()
        : r.fulfill({ json: { sessionId: 'chat_cedar', messageId: 'one' } });
    });
    await page.route('**/api/chat/sessions/chat_cedar**', (r) =>
      r.fulfill({
        json: {
          id: 'chat_cedar',
          projectId: 'Cedar',
          messages: [
            {
              id: 'one',
              role: 'user',
              content: 'Review the guide',
              timestamp: new Date().toISOString(),
            },
          ],
        },
      })
    );
    await page.goto('/?project=Cedar');
    await expect(page.getByRole('button', { name: 'Switch project, Cedar' })).toBeVisible();
    await page.keyboard.press('Control+k');
    const search = page.getByRole('textbox', { name: 'Search commands' });
    await search.fill('Board Chat');
    await page.locator('[data-command-id="board-chat"]').click();
    const input = page.getByRole('textbox', { name: 'Message Board Chat' });
    await expect(input).toBeEditable();
    await input.fill('Review the guide');
    const select = async (p: string) => {
      await page.getByRole('button', { name: 'Close Board Chat panel' }).click();
      await page.getByRole('button', { name: 'Projects', exact: true }).first().click();
      await page.getByRole('button', { name: 'Open ' + p, exact: true }).click();
      await expect(page.getByRole('button', { name: 'Switch project, ' + p })).toBeVisible();
      if (!(await input.isVisible()))
        await page.getByRole('button', { name: 'Open Board Chat', exact: true }).first().click();
    };
    await select('Oak');
    await expect(input).toHaveValue('');
    await select('Cedar');
    await expect(input).toHaveValue('Review the guide');
    await input.press('Enter');
    await page.getByRole('button', { name: 'Retry send' }).click();
    await expect(page.getByText('Review the guide', { exact: true })).toHaveCount(1);
    expect(sends).toHaveLength(2);
    expect(sends[0].projectId).toBe('Cedar');
    expect(sends[0].operationId).toBeTruthy();
    expect(sends[1].operationId).toBe(sends[0].operationId);
    await expect(page).toHaveURL(/project=Cedar/);
  } finally {
    await cleanupRoutes(page);
    for (const id of ids) await deleteTask(page, id);
  }
});
