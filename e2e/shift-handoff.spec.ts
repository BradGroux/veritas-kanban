import { expect, test } from '@playwright/test';
import { bypassAuth, cleanupRoutes } from './helpers/auth';
test.use({ timezoneId: 'UTC' });
test('Handoff counts the visible shift, opens linked work and refuses a stale copy', async ({
  page,
}) => {
  await bypassAuth(page);
  await page.clock.setFixedTime(new Date('2026-04-02T12:30:00Z'));
  await page.addInitScript(() => {
    let text = '';
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        readText: async () => text,
        writeText: async (value: string) => {
          text = value;
        },
      },
    });
  });
  const shift = '2026-04-02';
  const time = (h: number) =>
    new Date(shift + 'T' + String(h).padStart(2, '0') + ':00Z').toISOString();
  const rows = ['blocked', 'in-progress', 'done', 'done', 'done'].map((status, i) => ({
    id: 'task_shift_' + i,
    title: 'Item ' + i,
    type: 'task',
    status,
    priority: 'medium',
    updated: time([8, 9, 10, 11, 12][i]),
    boardSummary: { assigneeName: 'Sam' },
  }));
  let count = 4;
  let posted = false;
  page.on('request', (r) => {
    if (r.method() === 'POST' && r.url().includes('/chat')) posted = true;
  });
  await page.route('**/api/tasks?view=board', (r) => r.fulfill({ json: rows.slice(0, count) }));
  await page.route('**/api/run-approvals?status=pending', (r) => r.fulfill({ json: [] }));
  await page.goto('/home');
  await page.getByRole('button', { name: 'Prepare handoff' }).click();
  const panel = page.getByRole('region', { name: 'Handoff preview' });
  await panel.getByLabel('From').fill(shift + 'T09:00');
  await panel.getByLabel('Through').fill(shift + 'T12:00');
  for (const text of [
    'Outstanding decisions (1)',
    'Active tasks (1)',
    'Completed work (2)',
    'Owner · Sam',
  ])
    await expect(panel).toContainText(text);
  await expect(panel).not.toContainText('Item 4');
  const copy = panel.getByRole('button', { name: 'Copy handoff' });
  await copy.click();
  await expect(panel).toContainText('Copied. Nothing was sent.');
  const contents = await page.evaluate(() => navigator.clipboard.readText());
  expect(contents).toContain('handoffTask=task_shift_2');
  count = 3;
  await copy.click();
  await expect(panel).toContainText('Nothing copied');
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(contents);
  expect(posted).toBe(false);
  await page.route('**/api/tasks/task_shift_2', (r) =>
    r.fulfill({ json: { ...rows[2], description: 'Shift note', created: time(8) } })
  );
  const link = contents.split('\n').find((line) => line.endsWith('handoffTask=task_shift_2'));
  if (!link) throw Error('Missing task link');
  await page.goto(link);
  await expect(page.getByLabel('Task title', { exact: true })).toHaveValue('Item 2');
  await cleanupRoutes(page);
});
