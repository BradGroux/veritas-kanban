import test from 'node:test';
import assert from 'node:assert/strict';
import { start, launch, synced } from './support.js';
for (const dark of [false, true])
  test('Offline workspace and session controls ' + dark, async (t) => {
    const s = await start();
    t.after(() => s.close());
    const b = await launch();
    t.after(() => b.close());
    const p = await b.newPage({ colorScheme: dark ? 'dark' : 'light' });
    p.setDefaultTimeout(4000);
    await p.goto(s.url + '/?personal');
    await p.waitForSelector('header');
    await synced(p);
    await p.waitForSelector(dark ? 'body.dark' : 'body:not(.dark)');
    await p.evaluate(() => loadDemo(1));
    await synced(p);
    const out = await p.evaluate(async () => {
      const result = [],
        row = db.tasks[0];
      go('settings');
      view = 8;
      restoreSettings();
      result.push(view);
      window.webkit = {
        messageHandlers: {
          personalAgent: {
            postMessage: async () => {
              throw Error('Pi unavailable');
            },
          },
        },
      };
      render();
      await checkPersonalPi();
      result.push(document.querySelector('#pi-result')?.textContent);
      const zone = document.createElement('div');
      document.body.append(zone);
      zone.innerHTML = '<span id="probe-status"></span><vk-backup></vk-backup>';
      failed = true;
      zone.querySelector('vk-backup button').click();
      await savingDone;
      await Promise.resolve();
      result.push(
        zone.querySelector('[role=status]').textContent.includes('Finish saving changes first.')
      );
      failed = false;
      api = async () => {
        throw Error('Offline');
      };
      await probeWorkspace();
      result.push(zone.textContent.includes('Could not reach'));
      zone.insertAdjacentHTML('beforeend', '<vk-pi></vk-pi><vk-browsers></vk-browsers>');
      const list = zone.querySelector('vk-browsers');
      await list.refresh();
      result.push(list.textContent.includes('Offline'));
      confirmBrowserExit({ client: 'Private test', username: 'qa', last: Date.now(), id: 3 }, list);
      await document.querySelector('[data-confirm-exit]').onclick();
      result.push(document.querySelector('#toast').textContent);
      const pi = zone.querySelector('vk-pi button');
      if (pi) await pi.onclick();
      result.push(zone.textContent.includes('Couldn’t check Pi'));
      showInbox();
      await followNotice(row.id);
      result.push(document.querySelector('.alert-panel[open] [role=status]')?.textContent);
      db.archived = db.projects.map((_, i) => i);
      result.push(
        settingsDetail('board').includes('data-a="projects"'),
        recurringWork({}).includes('Choose an active project')
      );
      session.personal = false;
      db.accounts.push({ ...db.accounts[me], role: 'viewer' });
      me = db.accounts.length - 1;
      const info = settingsDetail('maintenance');
      result.push(info.includes('Only the owner'), info.includes('Ask your workspace owner'));
      return result;
    });
    assert.deepEqual(out, [
      0,
      'Pi unavailable',
      true,
      true,
      true,
      'Offline',
      true,
      'Cannot check this task. Try again.',
      true,
      true,
      true,
      true,
    ]);
  });
