import test from 'node:test';
import assert from 'node:assert/strict';
import { start, launch, signup, synced } from './support.js';

test('documentation and recording entry points use the current context without changing work', async (t) => {
  const b = await launch();
  t.after(async () => {
    await b.close();
  });
  for (const personal of [true, false])
    for (const dark of [false, true]) {
      const s = await start();
      t.after(() => s.close());
      const p = await b.newPage({ viewport: { width: 1280, height: 760 } });
      p.setDefaultTimeout(3200);
      const errors = [];
      p.on('pageerror', (err) => errors.push(err.message));
      if (personal) {
        await p.goto(s.url + '/?personal');
        await p.waitForSelector('header');
        await p.waitForFunction(() => navigator.serviceWorker.controller);
        await p.context().setOffline(true);
      } else await signup(p, s.url);
      const button = (name) => p.getByRole('button', { name, exact: true });
      await p.evaluate((d) => {
        if (isDark(db) !== d) action('theme');
      }, dark);
      await p.click('header [data-a=new]');
      await p.fill('.screen [name=title]', 'Check launch pricing');
      await p.click('.screen .primary');
      await synced(p);
      const snapshot = () =>
        p.evaluate(() => JSON.parse(JSON.stringify([db.tasks, db.sops, db.resources])));
      const before = await snapshot();
      for (const [start, menu] of [
        ['task', 'Task actions'],
        ['project', 'Project options'],
        ['library', null],
      ]) {
        if (start === 'project') await button('My project').first().click();
        if (start === 'library') {
          await button('Library').click();
          await button('Skills').click();
        }
        for (const demo of [false, true]) {
          if (menu) await button(menu).click();
          await button(demo ? 'Record demo' : 'Document this project').press('Enter');
          if (demo) {
            await p.locator('[name=goal]').waitFor();
            assert.equal(await p.locator('[name=start]').inputValue(), start);
          } else {
            await p.getByLabel(/Check launch pricing/).waitFor();
            await button('Create reusable skill').waitFor();
          }
          assert.equal(
            await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth),
            true
          );
          await button('Back').click();
          assert.deepEqual(await snapshot(), before);
        }
      }
      assert.deepEqual(errors, []);
      await p.close();
    }
});

test('record snapshots ignore key order but detect changed step order', async (t) => {
  const s = await start(),
    b = await launch();
  t.after(async () => {
    await b.close();
    await s.close();
  });
  const p = await b.newPage();
  await p.goto(s.url + '/?personal');
  await p.waitForSelector('header');
  const [original, equivalent, changed] = await p.evaluate(async () => {
    const item = { name: 'Launch', owner: 'Jo', location: 'Launch', facts: [] };
    const read = async (edition) =>
      (await projectInventory.inspect([{ ...item, edition }], []))[0].hash;
    return Promise.all([
      read({ owner: 1, steps: ['A', 'B'] }),
      read({ steps: ['A', 'B'], owner: 1 }),
      read({ owner: 1, steps: ['B', 'A'] }),
    ]);
  });
  assert.equal(original, equivalent);
  assert.notEqual(original, changed);
});
