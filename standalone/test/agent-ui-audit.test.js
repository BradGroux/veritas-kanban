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
      db.sops = [{ name: 'Plan launch', steps: ['Check dates'], version: 1, tools: [] }];
      session.engines = ['Fixture'];
      db.resources = [
        {
          kind: 'Skill',
          name: 'Check totals',
          summary: 'Verify the cart',
          body: 'Compare unit prices.',
          examples: 'Fictional cart details',
          tests: 'Expected line totals',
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
    assert.equal(await panel.locator('textarea').inputValue(), 'Current profile\nCompare unit prices.');
    const picker = panel.getByLabel('Copy SOP instructions');
    const profile = panel.locator('textarea');
    const original = await profile.inputValue();
    await picker.selectOption('0');
    assert.equal(await profile.inputValue(), original);
    await panel.getByRole('button', {name:'Add instructions'}).press('Enter');
    const v1 = await profile.inputValue();
    assert.ok(v1.startsWith(original));
    assert.match(v1, /Check dates/);
    await p.evaluate(() => {
      const old = db.sops[0];
      db.sops[0] = {...old, history:[old], version:2, steps:['Check dates and prices']};
    });
    assert.equal(await profile.inputValue(), v1);
    await picker.selectOption('0');
    const comparison = panel.locator('[data-comparison]');
    assert.match(await comparison.innerText(), /Current copy[\s\S]*Check dates[\s\S]*Proposed copy[\s\S]*Check dates and prices/);
    const apply = comparison.getByRole('button', {name:'Replace copy'});
    await profile.fill(v1 + '\nKeep this note');
    await apply.press('Enter');
    assert.match(await comparison.innerText(), /instructions changed/);
    await picker.selectOption('');
    await picker.selectOption('0');
    await apply.press('Enter');
    const v2 = await profile.inputValue();
    assert.ok(v2.startsWith(original) && v2.endsWith('Keep this note'));
    assert.doesNotMatch(v2, /Version 1/);
    assert.match(v2, /Check dates and prices/);
    await picker.selectOption('0');
    assert.match(await comparison.innerText(), /already has/);
    await profile.fill(v2.replace('unit prices','unit quantities'));
    await picker.selectOption('');
    await picker.selectOption('0');
    assert.match(await comparison.innerText(), /already has/);
    await profile.fill(v2.replace('dates and prices','dates and quantities'));
    await picker.selectOption('');
    await picker.selectOption('0');
    assert.match(await comparison.innerText(), /edited or multiple/);
    assert.equal(await p.evaluate(() => operations.includes('configure')), false);
    const res = await p.evaluate(async () => {
      const elem = document.querySelector('#vk-helpers');
      const output = [];
      elem.candidates = [];
      elem.describe();
      output.push(elem.querySelector('[data-summary]').textContent);
      const details = document.createElement('details');
      details.open = true;
      const draft = document.createElement('textarea');
      draft.value = 'Unsaved limits';
      details.append(draft);
      elem.querySelector('[data-summary]').append(details);
      await elem.load();
      output.push(elem.queue.unverified, typeof details.ontoggle, draft.isConnected && draft.value);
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
      'Unsaved limits',
      'Browser storage unavailable.',
      [],
      true,
    ]);
  });
