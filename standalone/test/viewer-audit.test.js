import test from 'node:test';
import assert from 'node:assert/strict';
import { start, launch, signup, synced } from './support.js';
for (const dark of [false, true])
  test('Read-only viewer and retry with simulated adapter ' + dark, async (t) => {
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
    assert.match(
      await p.evaluate(() => {
        openTask(db.tasks[0].id);
        const row = task();
        const original = api;
        let reads = 0,
          opens = 0;
        session.holders = { [id]: 'fixture' };
        api = async (path, data) => {
          if (path === 'agent/attempts') {
            const current = {
              ref: 'trial',
              agent: 'Pi',
              status: 'running',
              at: Date.now(),
              mode: 'review',
              progress: { phase: 'denied' },
            };
            if (!reads++) throw Error('lost connection');
            return { items: [current], current: reads === 2 ? null : current, rex: true };
          }
          if (path === 'agent/monitor') {
            if (!opens++) throw Error('viewer unavailable');
            window.viewed = data;
            return {};
          }
          return original(path, data);
        };
        const elem = document.createElement('vk-attempts');
        elem.dataset.task = id;
        elem.id = 'trial';
        document.querySelector('main').prepend(elem);
        return runPreview({ ...row, executor: 'missing', s: 0, block: null });
      }),
      /Provider unavailable/
    );
    const trial = p.locator('#trial');
    await trial.getByText('Retry loading sessions').click();
    await p.waitForFunction(
      () =>
        document.querySelector('#trial select')?.selectedOptions[0]?.textContent ===
        'Attempt unavailable'
    );
    await trial.locator('select').selectOption('trial');
    await trial.getByText(/Pi requested a tool/).waitFor();
    await trial.getByText('Follow in Rex').click();
    await trial.locator('[data-monitor]').click();
    await trial.getByText('Enter a Rex session ID.').waitFor();
    await trial.locator('[data-rex-session]').fill('session:trial');
    await trial.locator('[data-monitor]').click();
    await trial.getByText(/Viewer unavailable/).waitFor();
    await trial.locator('[data-monitor]').click();
    await trial.getByText('Viewer opened in Rex.').waitFor();
    assert.equal(await p.evaluate(() => window.viewed.session), 'session:trial');
  });
