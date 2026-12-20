import { test, expect } from '@playwright/test';
import { bypassAuth, cleanupRoutes, seedTestTask, deleteTask } from './helpers/auth';
test('Squad reconnect orders events and retries only the same local post', async ({ page }) => {
  await bypassAuth(page);
  page.setDefaultTimeout(5500);
  const task = await seedTestTask(page, { title: 'Review landing page' });
  try {
    await page.addInitScript(() =>
      Object.defineProperty(window, 'veritasDesktop', {
        value: { onMenuCommand: () => () => undefined },
      })
    );
    const event = {
      id: 'a',
      timestamp: '2026-01-01T00:00:00Z',
      system: true,
      agent: 'Lee',
      model: 'local-model',
      message: 'Review',
      links: [{ taskId: task.id }],
    };
    const response = {
      id: 'b',
      timestamp: '2026-01-01T00:01:00Z',
      agent: 'Helper',
      message: 'Check the proof',
      delivery: 'failed',
    };
    const sent: string[] = [];
    let reads = 0;
    await page.route('**/api/chat/squad?**', (r) => {
      reads++;
      return r.fulfill({ json: [response, event, response] });
    });
    await page.route('**/api/chat/squad', (r) => {
      sent.push(r.request().postDataJSON().operationId);
      return sent.length === 1 ? r.abort() : r.fulfill({ json: response });
    });
    await page.goto('/');
    await expect(page.locator('[data-task-id="' + task.id + '"]')).toBeVisible();
    await page.keyboard.press('Control+k');
    await page.getByRole('textbox', { name: 'Search commands' }).fill('Squad Chat');
    await page.locator('[data-command-id="squad-chat"]').click();
    await expect(page.getByText('Saved locally. External delivery failed.')).toHaveCount(1);
    await expect(page.locator('[id^="squad-message-"]')).toHaveCount(2);
    await expect(page.locator('[id^="squad-message-"]').first()).toHaveAttribute(
      'id',
      'squad-message-a'
    );
    await expect(page.getByText('local-model', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Board Chat', exact: true }).click();
    await page.getByRole('button', { name: 'Squad Chat', exact: true }).click();
    const before = reads;
    await page.context().setOffline(true);
    await page.context().setOffline(false);
    await expect.poll(() => reads).toBeGreaterThan(before);
    expect(sent).toEqual([]);
    const input = page.getByRole('textbox', { name: 'Message Squad Chat' });
    await input.fill('Review this');
    await input.press('Enter');
    await page.getByRole('button', { name: 'Retry send' }).click();
    await expect(input).toHaveValue('');
    expect(sent).toHaveLength(2);
    expect(sent[0]).toBeTruthy();
    expect(sent[1]).toBe(sent[0]);
    await page.getByRole('button', { name: 'Open task ' + task.id }).click();
    await expect(
      page.getByRole('region', { name: /Task workspace: Review landing page/ })
    ).toBeVisible();
  } finally {
    await cleanupRoutes(page);
    await deleteTask(page, String(task.id));
  }
});
