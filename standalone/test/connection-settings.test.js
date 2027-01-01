import { test } from 'node:test';
import assert from 'node:assert/strict';
import { start, launch, signup } from './support.js';
for (const dark of [false, true])
  test(
    'local owner manages change readers using the keyboard ' + (dark ? 'dark' : 'light'),
    async (t) => {
      const s = await start();
      t.after(() => s.close());
      const browser = await launch();
      t.after(() => browser.close());
      const p = await browser.newPage();
      p.setDefaultTimeout(4000);
      await signup(p, s.url);
      await p.evaluate(async (dark) => {
        await api('connections/reader', {
          workspace: session.workspace,
          scope: 'changes.read',
          version: 1,
        });
        if (isDark(db) !== dark) action('theme');
        go('settings');
      }, dark);
      await p.getByRole('button', { name: 'Access', exact: true }).click();
      await p.setViewportSize({ width: 390, height: 820 });
      const panel = p.locator('vk-local-readers');
      const press = (name) => panel.getByRole('button', { name, exact: true }).press('Enter');
      await press('View readers');
      await press('Pause reader');
      await panel.getByText(/Paused individually/).waitFor();
      await press('Pause all readers');
      await press('Resume all readers');
      await press('Resume reader');
      await panel.getByRole('button', { name: 'Pause reader', exact: true }).waitFor();
      assert.ok(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await press('Disconnect reader');
      await panel.getByText('No readers connected.').waitFor();
    }
  );
