import test from 'node:test';
import assert from 'node:assert/strict';
import { start, launch, synced } from './support.js';
for (const dark of [false, true])
  test('Device failure, cached state and session recovery ' + dark, async (t) => {
    const s = await start();
    t.after(() => s.close());
    const b = await launch();
    t.after(() => b.close());
    const p = await b.newPage({ colorScheme: dark ? 'dark' : 'light' });
    p.setDefaultTimeout(4000);
    // Fail the first registration, before startup can cache a working copy.
    await p.addInitScript(() => { navigator.serviceWorker.register = async () => ({}); });
    await p.goto(s.url + '/?personal');
    await p.waitForSelector('header');
    await synced(p);
    await p.waitForSelector(dark ? 'body.dark' : 'body:not(.dark)');
    await p.evaluate(() => loadDemo(1));
    await synced(p);
    const out = await p.evaluate(async () => {
      const result = [],
        text = () => document.querySelector('#toast').textContent;
      const row = db.tasks[0];
      await prepareOffline();
      result.push(offlineStatus.includes('Leave this tab open'));
      api = async () => {
        throw Error('Offline');
      };
      const extra = document.createElement('section');
      extra.innerHTML = '<vk-diagnostics></vk-diagnostics><vk-squad></vk-squad>';
      document.body.append(extra);
      const diag = extra.querySelector('vk-diagnostics');
      for (const [disconnected, paused, error] of [
        [false, false, ''],
        [true, false, ''],
        [true, true, ''],
        [true, false, 'Failed'],
      ]) {
        Object.assign(diag.current, { disconnected, paused, error });
        diag.drawStatus();
        result.push(diag.querySelector('[data-retry]').hidden);
      }
      await extra.querySelector('vk-squad').open(row.id);
      result.push(text());
      extra.remove();
      action('search');
      const button = document.querySelector('#hits button');
      await selectCommand(button);
      result.push(text());
      api = async () => ({ accepted: true });
      credentials('join');
      await gate
        .querySelector('form')
        .onsubmit({ currentTarget: gate.querySelector('form'), preventDefault() {} });
      result.push(gate.textContent.includes('Invitation accepted.'));
      return result;
    });
    assert.deepEqual(out, [
      true,
      true,
      false,
      true,
      true,
      'Couldn’t verify task access. Try again.',
      'Couldn’t verify this result. Check your connection and try again.',
      true,
    ]);
    await p.evaluate(() => {
      sessionStorage.setItem('vk.reload.drafts', '{');
      sessionStorage.setItem(homeKey('reload'), '{');
    });
    await p.reload();
    await p.waitForSelector('header');
    await synced(p);
    assert.deepEqual(
      await p.evaluate(() => [
        sessionStorage.getItem('vk.reload.drafts'),
        sessionStorage.getItem(homeKey('reload')),
      ]),
      [null, null]
    );
  });
