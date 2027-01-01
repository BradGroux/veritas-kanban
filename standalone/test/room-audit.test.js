import test from 'node:test';
import assert from 'node:assert/strict';
import { start, launch, signup, synced } from './support.js';
for (const dark of [false, true])
  test('Unavailable rooms and backup status ' + dark, async (t) => {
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
      const orig = api;
      let read = 0;
      window.roomStatus = 200;
      api = async (path, args) => {
        if (path === 'backups') {
          if (!read++) throw Error('Offline');
          return read === 2 ? { error: true } : { last: '2026-12-01', restoredAt: Date.now() };
        }
        if (path === 'room') {
          if (args.action === 'summary') throw Error('Disconnected');
          if (args.action === 'list') {
            if (roomStatus !== 200) throw Object.assign(Error('lost'), { status: roomStatus });
            return {
              messages: [
                {
                  actor: session.accounts[me].id,
                  name: 'Lee',
                  seq: 1,
                  at: Date.now(),
                  task: { id: 1, title: 'Review' },
                  body: 'Sample',
                },
              ],
              more: false,
            };
          }
          return {};
        }
        return orig(path, args);
      };
      go('project');
      openChat(true);
    });
    await p.locator('.chat-log [data-a="linkedChatTask:1"]').waitFor();
    await p.evaluate(async () => {
      await roomChanged();
      roomStatus = 404;
      await loadRoom(roomView);
    });
    await p.getByText('Conversation unavailable.').waitFor();
    assert.equal(await p.locator('[data-form=room]').count(), 0);
    await p.evaluate(async () => {
      roomStatus = 503;
      await loadRoom(roomView);
    });
    await p.getByText('Reconnecting…').waitFor();
    assert.match(
      await p.evaluate(() => {
        chatTask = 99999;
        roomAction('linkedChatTask', chatTask);
        return taskChip();
      }),
      /Linked task unavailable/
    );
    await p.getByText('Task unavailable.', { exact: true }).first().waitFor();
    await p.evaluate(() => {
      closeChat();
      document.querySelector('main').prepend(document.createElement('vk-backups'));
    });
    const panel = p.locator('vk-backups');
    await panel.getByText('Offline').waitFor();
    await panel.locator('button').click();
    await panel.getByText(/Backup check failed/).waitFor();
    await panel.locator('button').click();
    await panel.getByText(/Last verified database restore/).waitFor();
    const result = await p.evaluate(() => {
      const section = document.createElement('section');
      section.innerHTML =
        '<select><option value=""></option><option value="none">None</option></select><form data-form="comment"><input value="Review"></form>';
      document.body.append(section);
      const sel = section.querySelector('select'),
        input = section.querySelector('input');
      input.setSelectionRange(6, 6);
      sel.value = 'none';
      insertMention(sel);
      const values = [input.value];
      const account = db.accounts[me];
      sel.add(new Option('Sam', account.id));
      sel.value = account.id;
      insertMention(sel);
      values.push(input.value);
      section.remove();
      window.veritasServerWindow = true;
      switchWorkspace();
      const dialog = document.querySelector('dialog[open]');
      const a = dialog.querySelector('a');
      a.addEventListener('click', (e) => e.preventDefault());
      a.click();
      values.push(dialog.open);
      return values;
    });
    assert.deepEqual(result, ['Review', 'Review @samlee ', false]);
  });
