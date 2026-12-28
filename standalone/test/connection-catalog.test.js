import { test } from 'node:test';
import assert from 'node:assert/strict';
import { description } from '../public/connection-catalog.js';
import { start, launch, signup, synced } from './support.js';
const app = {
  name: 'Trial planner',
  version: 1,
  actions: ['task.update', 'events.read', 'review.respond', 'work.run'],
};
test('manifest never grants access or imports settings', () => {
  assert.deepEqual(description(app), { name: app.name, actions: app.actions });
  for (const bad of [
    { version: 2 },
    { code: 'example' },
    { actions: [] },
    { actions: ['unknown'] },
    { actions: ['task.update', 'task.update'] },
  ])
    assert.throws(() => description({ ...app, ...bad }), /version 1/);
});
test('separate owner discovery, role preview and paused activation in both themes', async (t) => {
  const s = await start();
  t.after(() => s.close());
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(4000);
  await signup(page, s.url);
  await synced(page);
  for (const dark of [false, true]) {
    await page.setViewportSize({ width: dark ? 320 : 1100, height: 800 });
    await page.evaluate((dark) => {
      if (isDark(db) !== dark) action('theme');
      go('settings');
    }, dark);
    await synced(page);
    await page.getByRole('button', { name: 'Access', exact: true }).click();
    const panel = page.locator('vk-callers:not([data-inbox])');
    const press = (name) => panel.getByRole('button', { name, exact: true }).press('Enter');
    await press('View connections');
    await press('Browse connections');
    const file = panel.locator('[type=file]');
    const select = async (data) =>
      file.setInputFiles({
        name: 'trial.json',
        mimeType: 'application/json',
        buffer: Buffer.from(JSON.stringify(data)),
      });
    await select({ ...app, version: 3 });
    await panel.getByText(/Use version 1/).waitFor();
    await select(app);
    await panel.getByText(/Requested actions only/).waitFor();
    assert.equal(await panel.getByText(/Unavailable until/).count(), 2);
    assert.equal(await panel.getByRole('button', { name: 'Check local access' }).count(), 2);
    const search = panel.getByRole('searchbox');
    await search.fill(dark ? 'subscriber' : 'caller');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await press('Check local access');
    await press('Preview access');
    assert.equal(await panel.getByLabel('App name').inputValue(), app.name);
    const count = () =>
      page.evaluate(
        async () =>
          (
            await api('connections/owner', {
              workspace: session.workspace,
              version: 1,
              command: 'list',
            })
          ).entries.length
      );
    assert.equal(await count(), dark ? 1 : 0);
    if (dark) await panel.getByLabel('Task created').check();
    else assert.equal(await panel.getByLabel('Allow requests to').inputValue(), 'task.update');
    await press('Create connection');
    await press('Done');
    await panel.getByText('Trial planner · paused').first().waitFor();
    assert.equal(await count(), dark ? 2 : 1);
    if (!dark) {
      await page.reload();
      await page.waitForSelector('header');
      await synced(page);
    }
  }
});
