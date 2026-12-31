import assert from 'node:assert/strict';
import { test } from 'node:test';
import { browserFor } from '../../standalone/test/browser-fixture.js';
import { openBoard, start, synced, watchPage } from '../../standalone/test/support.js';

test('Native Library reads and reuses saved items without editing them', async (t) => {
  assert.ok(process.env.VERITAS_TEST_NATIVE, 'Choose an absolute path to the native host.');
  const server = await start();
  t.after(() => server.close());
  const browser = await browserFor(t);
  const page = await browser.newPage({ viewport: { width: 390, height: 820 }, colorScheme: 'dark' });
  watchPage(t, page);
  const denied = [];
  await page.context().route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === server.url && !url.pathname.startsWith('/api/agent')) return route.continue();
    denied.push(url.origin + url.pathname);
    return route.abort();
  });
  await openBoard(page, server.url, false);
  const open = tab => page.evaluate(tab => go('library', tab), tab);
  const button = name => page.getByRole('button', { name, exact: true });
  const screen = page.locator('.screen');
  const input = (name) => screen.locator('[name="' + name + '"]');
  const row = name => page.locator('.library-row').filter({ has: page.getByRole('heading', { name, exact: true }) });

  await open(0);
  await button('New template').click();
  assert.ok(await input('title').evaluate(el => document.activeElement === el));
  await input('title').fill('Library test handoff');
  await input('taskTitle').fill('Review fictional handoff');
  await input('description').fill('Confirm the fictional materials.');
  await input('text').fill('Check the notes\nRecord the result');
  await input('days').fill('7');
  await button('Save template').click();
  await synced(page);
  await row('Library test handoff').getByRole('button', { name: 'Read template' }).click();
  for (const text of ['Review fictional handoff', 'Confirm the fictional materials.', 'Check the notes', 'Record the result', '7']) {
    await screen.getByText(text, { exact: true }).waitFor();
  }
  await screen.getByRole('button', { name: 'Use template', exact: true }).click();
  assert.equal(await input('title').inputValue(), 'Review fictional handoff');
  await input('title').fill('Use a private copy');
  await button('Create task').click();
  await synced(page);
  assert.equal(await page.evaluate(() => db.tasks.find(task => task.title === 'Use a private copy').checks.length), 2);

  await open(0);
  const template = row('Library test handoff');
  await template.getByRole('button', { name: 'Edit', exact: true }).click();
  assert.equal(await input('taskTitle').inputValue(), 'Review fictional handoff');
  await input('days').fill('8');
  await button('Save template').click();
  await synced(page);
  await button('New template').click();
  await input('title').fill('library test handoff');
  await button('Save template').click();
  await page.getByText('Choose a different template name.', { exact: true }).waitFor();
  assert.ok(await input('title').evaluate(el => document.activeElement === el));
  await page.keyboard.press('Escape');
  await screen.waitFor({ state: 'hidden' });

  await page.setViewportSize({ width: 1280, height: 850 });
  await open(2);
  await button('Read action').first().click();
  await screen.getByText('This action provides instructions for an SOP. It has no built-in runner.').waitFor();
  await page.keyboard.press('Escape');

  await open(5);
  await button('New workflow').click();
  await screen.getByLabel('Workflow name').fill('Library test workflow');
  await button('Save workflow').click();
  await row('Library test workflow').waitFor();
  await synced(page);
  await row('Library test workflow').getByRole('button', { name: 'Archive', exact: true }).click();
  await synced(page);
  await page.getByText('Archive (1)', { exact: true }).click();
  await row('Library test workflow').getByRole('button', { name: 'Open workflow' }).click();
  await screen.getByText('Changes in this preview stay in the tab. The saved edition stays as it was.').waitFor();
  assert.equal(await screen.locator('[data-schedules], [data-store]').count(), 0);
  await page.keyboard.press('Escape');
  const restore = row('Library test workflow').getByRole('button', { name: 'Restore', exact: true });
  if (!await restore.isVisible()) await page.getByText('Archive (1)', { exact: true }).click();
  await restore.click();
  await synced(page);
  await row('Library test workflow').getByRole('button', { name: 'Edit workflow' }).click();
  await button('Save new edition').waitFor();
  assert.deepEqual(denied, []);
});
