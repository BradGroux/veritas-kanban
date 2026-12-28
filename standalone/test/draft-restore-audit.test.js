import test from 'node:test';
import assert from 'node:assert/strict';
import { start, launch, synced } from './support.js';
for (const dark of [false, true])
  test('Stale drafts and unavailable editors ' + dark, async (t) => {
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
    const result = await p.evaluate(() => {
      const out = [],
        old = toast,
        orig = reopenEditor;
      const row = db.tasks[0],
        key = crypto.randomUUID(),
        role = db.accounts[me].role;
      function resume(data) {
        localStorage.setItem(
          homeKey('draft.') + key,
          JSON.stringify({
            key,
            time: Date.now(),
            page: 'task',
            task: row.id,
            p: row.p,
            role,
            ...data,
          })
        );
        draftShelf.resume(key);
      }
      function restore(data) {
        reloadDraft = {
          scope: homeKey('drafts'),
          role,
          page,
          p,
          view,
          task: id,
          forms: [],
          messages: [],
          comments: [],
          ...data,
        };
        restoreDrafts();
      }
      function capture() {
        const panel = document.querySelector('[data-recovery][open]');
        out.push(panel?.querySelector('textarea').value);
        panel?.close();
        panel?.remove();
      }
      const rename = { task: row.id, initial: row.title, value: 'Check subtotal' },
        stale = { ...rename, initial: 'Old title' };
      const saved = { route: 'missing', fields: [{ name: 'Title', value: 'Check subtotal' }] };
      try {
        toast = (message) => out.push(message);
        resume({ chat: { chatScope: 888 } });
        resume({ chat: { chatScope: row.p, chatTask: row.id, threadId: 'missing' } });
        resume({ rename: stale });
        capture();
        resume({ rename });
        out.push(document.querySelector('.rename-task input')?.value);
        renderBoardUpdate({ rejectedMove: true });
        out.push(document.querySelector('.rename-task input')?.value);
        const f = document.querySelector('.rename-task');
        f.elements[0].value = row.title;
        f.requestSubmit();
        out.push(!document.querySelector('.rename-task'));
        resume({ saved });
        capture();
        reopenEditor = () => {
          throw Error('gone');
        };
        resume({ saved });
        capture();
        restore({ forms: [saved] });
        capture();
        reopenEditor = orig;
        resume({});
        restore({ forms: [{ ...saved, route: '' }] });
        capture();
        restore({ title: stale });
        capture();
        restore({ title: { ...rename, key } });
        out.push(document.querySelector('.rename-task input')?.value);
        render();
        restore({ messages: null });
        chatScope = scopeOfPage();
        chatTask = id;
        threadId = null;
        restore({
          chat: { chatTask: id, chatScope: scopeOfPage(), threadId: null, roomOpen: false },
          messages: [[draftKey(), 'Private draft']],
        });
        out.push(chatOpen);
        closeChat();
        const desc = Object.getOwnPropertyDescriptor(window, 'localStorage');
        try {
          Object.defineProperty(window, 'localStorage', {
            configurable: true,
            get() {
              throw Error('busy');
            },
          });
          out.push(draftShelf.records().length);
          draftShelf.clearAccount();
        } finally {
          Object.defineProperty(window, 'localStorage', desc);
        }
      } finally {
        toast = old;
        reopenEditor = orig;
      }
      return out;
    });
    const copy = 'Title: Check subtotal';
    assert.deepEqual(result, [
      'Conversation unavailable.',
      'Conversation unavailable.',
      copy,
      'Check subtotal',
      'Check subtotal',
      true,
      copy,
      copy,
      copy,
      'This editor is unavailable.',
      copy,
      copy,
      'Check subtotal',
      'Could not reopen this draft.',
      true,
      0,
    ]);
  });
