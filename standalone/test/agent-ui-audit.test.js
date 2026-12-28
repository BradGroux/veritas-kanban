import test from 'node:test';
import assert from 'node:assert/strict';
import { start, launch, signup, synced } from './support.js';
for (const dark of [false, true])
  test('Oversight and notification fallback ' + dark, async (t) => {
    const s = await start();
    t.after(() => s.close());
    const b = await launch();
    t.after(() => b.close());
    const p = await b.newPage({ colorScheme: dark ? 'dark' : 'light' });
    await signup(p, s.url);
    await p.evaluate((d) => {
      if (isDark(db) !== d) action('theme');
    }, dark);
    await synced(p);
    await p.waitForSelector(dark ? 'body.dark' : 'body:not(.dark)');
    await p.evaluate(() => loadDemo(1));
    await synced(p);
    await p.evaluate(() => {
      openTask(db.tasks[0].id);
      const base = api;
      window.operations = [];
      session.engines = ['Fixture'];
      db.resources = [
        {
          kind: 'Skill',
          name: 'Check totals',
          summary: 'Verify the cart',
          body: 'Compare unit prices.',
        },
      ];
      api = async (k, v) => {
        if (k === 'agent/capacity') throw Error('queue unavailable');
        if (k !== 'agent/controls') return base(k, v);
        operations.push(v.action);
        if (operations.length <= 2) throw Error('offline');
        return {
          paused: v.action === 'pause',
          limit: 10,
          profiles: { Fixture: 'Current profile' },
          revision: 3,
          used: 2,
          waiting: [],
          history: [],
        };
      };
      const main = document.querySelector('main');
      for (const tag of ['vk-home-agents', 'vk-oversight', 'vk-helpers']) {
        const item = document.createElement(tag);
        item.id = tag;
        main.prepend(item);
      }
    });
    await p.locator('#vk-home-agents').getByText('Agent status unavailable.').waitFor();
    const panel = p.locator('#vk-oversight');
    await panel.getByText('offline').waitFor();
    await panel.evaluate((x) => x.run('read'));
    await panel.locator('[data-control=pause]').click();
    await panel.getByText(/Paused. Running/).waitFor();
    await panel.locator('[data-control=resume]').click();
    await panel.getByText('Fixture profile').click();
    await panel.locator('[data-copy]').click();
    assert.match(
      await panel.locator('textarea').inputValue(),
      /Current profile[\s\S]*Compare unit prices/
    );
    const res = await p.evaluate(async () => {
      const elem = document.querySelector('#vk-helpers');
      const output = [];
      elem.candidates = [];
      elem.describe();
      output.push(elem.querySelector('[data-summary]').textContent);
      const details = document.createElement('details');
      details.open = true;
      elem.prepend(details);
      await elem.load();
      output.push(elem.queue.unverified, typeof details.ontoggle);
      details.open = false;
      const before = document.querySelector('aside [data-a="go:inbox"]');
      const write = Storage.prototype.setItem,
        original = toast;
      try {
        Storage.prototype.setItem = () => {
          throw Error('unavailable');
        };
        toast = (msg) => output.push(msg);
        snoozeAlert(3);
      } finally {
        Storage.prototype.setItem = write;
        toast = original;
      }
      localStorage.setItem(homeKey('snooze'), '{');
      output.push(deviceItems('snooze'));
      homePreference('snooze', JSON.stringify([[3, Date.now() + 60]]));
      scheduleSnoozes();
      await new Promise((r) => setTimeout(r, 200));
      output.push(!!before && !before.isConnected);
      return output;
    });
    assert.deepEqual(res, [
      'No eligible helpers.',
      true,
      'function',
      'Browser storage unavailable.',
      [],
      true,
    ]);
  });
