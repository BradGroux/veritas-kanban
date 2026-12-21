import { expect, test } from '@playwright/test';
import { bypassAuth, cleanupRoutes, deleteTask, seedTestTask } from './helpers/auth';
for (const desktop of [false, true])
  test(
    'Task chat stays with the selected task ' + (desktop ? 'desktop' : 'web'),
    async ({ page }) => {
      await bypassAuth(page);
      await page.setViewportSize({ width: 1700, height: 940 });
      if (desktop)
        await page.addInitScript(() =>
          Object.defineProperty(window, 'veritasDesktop', {
            value: { onMenuCommand: () => () => undefined },
          })
        );
      const other = await seedTestTask(page, { title: 'Unrelated conversation' });
      const first = await seedTestTask(page, { title: 'First conversation' });
      const second = await seedTestTask(page, { title: 'Second conversation' });
      let release!: () => void;
      const wait = new Promise<void>((resolve) => {
        release = resolve;
      });
      const sent: string[] = [];
      let denied = false;
      let count = 34;
      try {
        await page.route('**/api/chat/sessions/task_*', (route) => {
          const id = route.request().url().split('/task_').at(-1)!;
          if (denied) return route.fulfill({ status: 403, json: { error: 'Unavailable' } });
          return route.fulfill({
            json: {
              id: 'task_' + id,
              taskId: id,
              messages: Array.from({ length: count }, (_, i) => ({
                id: String(i),
                role: 'assistant',
                content: id + ' item ' + i,
                timestamp: '2026-01-01T00:00:00Z',
              })),
            },
          });
        });
        await page.route('**/api/chat/send', async (r) => {
          const input = r.request().postDataJSON();
          sent.push(input.taskId);
          await wait;
          await r.fulfill({ json: { sessionId: input.sessionId, messageId: 'sent' } });
        });
        // Older cards can follow the pair, so Next being enabled does not
        // establish which direction leads to the other conversation.
        await page.goto('/');
        const card = (id: unknown) => page.locator('[data-task-id="' + id + '"]').first();
        for (const task of [first, second, other]) await expect(card(task.id)).toBeVisible();
        const order = await page
          .locator('[data-task-id]')
          .evaluateAll((nodes) => nodes.map((node) => node.getAttribute('data-task-id')));
        const offset = order.indexOf(String(second.id)) - order.indexOf(String(first.id));
        expect(Math.abs(offset)).toBe(1);
        const forward = offset > 0;
        await page.goto('/?taskChat=' + first.id);
        const input = page.getByRole('textbox', { name: 'Message Task Chat' });
        await expect(input).toBeEditable();
        const next = page.getByRole('button', { name: 'Next task', exact: true });
        const prev = page.getByRole('button', { name: 'Previous task', exact: true });
        await expect(forward ? next : prev).toBeEnabled();
        const transcript = page.locator('.vk-task-chat-dock .vk-chat-transcript');
        await expect(transcript).toContainText(String(first.id) + ' item 1');
        await transcript.evaluate((e) => {
          e.scrollTop = 80;
          e.dispatchEvent(new Event('scroll'));
        });
        await input.fill('First draft');
        await (forward ? next : prev).click();
        await expect(transcript).toContainText(String(second.id) + ' item 1');
        await expect(input).toHaveValue('');
        await input.fill('Second draft');
        await input.press('Enter');
        await expect.poll(() => sent).toEqual([second.id]);
        await (forward ? prev : next).click();
        await expect(input).toHaveValue('First draft');
        await expect.poll(() => transcript.evaluate((e) => e.scrollTop)).toBe(80);
        release();
        await expect(transcript).toContainText(String(first.id) + ' item 1');
        await page.getByRole('button', { name: 'Close Task Chat panel' }).click();
        count++;
        const chat = page
          .getByTestId('task-detail-panel')
          .getByRole('button', { name: 'Chat', exact: true })
          .first();
        await chat.click();
        await expect(input).toHaveValue('First draft');
        await page.context().setOffline(true);
        denied = true;
        await page.context().setOffline(false);
        await expect(page.getByText('Conversation unavailable.', { exact: false })).toBeVisible();
        await expect(input).toBeDisabled();
        await expect(transcript).not.toContainText(String(first.id));
      } finally {
        release();
        await cleanupRoutes(page);
        for (const t of [first, second, other]) await deleteTask(page, String(t.id));
      }
    }
  );
