import test from 'node:test';
import assert from 'node:assert/strict';
import { start, launch, synced } from './support.js';
for (const dark of [false, true])
  test('Failed discard leaves draft intact and available ' + dark, async (t) => {
    const s = await start();
    t.after(() => s.close());
    const b = await launch();
    t.after(() => b.close());
    const p = await b.newPage({ colorScheme: dark ? 'dark' : 'light' });
    p.setDefaultTimeout(5000);
    await p.goto(s.url + '/?personal');
    await p.waitForSelector('header');
    await synced(p);
    await p.waitForSelector(dark ? 'body.dark' : 'body:not(.dark)');
    await p.evaluate(() => loadDemo(1));
    await synced(p);
    const status = await p.evaluate(() => {
      const key = crypto.randomUUID(),
        prefix = homeKey('draft.'),
        task = db.tasks[0].id;
      localStorage.setItem(prefix + 'broken', '{');
      const name = 'comment/' + task;
      localStorage.setItem(
        prefix + key,
        JSON.stringify({
          task,
          key,
          name,
          page: 'task',
          text: 'Keep me',
          role: db.accounts[me].role,
          time: Date.now(),
          label: 'Comment',
        })
      );
      draftShelf.conversations.set(name, key);
      commentDrafts.set(task, 'Keep me');
      go('mine', 4);
      const old = Storage.prototype.removeItem;
      try {
        Storage.prototype.removeItem = () => {
          throw Error('busy');
        };
        draftShelf.discardLocal(key);
        return [
          draftShelf.records().length,
          commentDrafts.get(task),
          draftShelf.conversations.has(name),
          document.querySelector('#save-status').innerText,
          !!document.querySelector('.undo-notice'),
        ];
      } finally {
        Storage.prototype.removeItem = old;
      }
    });
    assert.deepEqual(status, [1, 'Keep me', true, 'Could not remove this draft', false]);
    await p.locator('.draft-row [data-a^="resumeLocal"]').click();
    assert.equal(await p.inputValue('[data-form=comment] input'), 'Keep me');
    await p.evaluate(() => go('mine', 4));
    await p.locator('.draft-row [data-a^="discardLocal"]').first().click();
    assert.equal(await p.locator('.draft-row').count(), 0);
    await p.evaluate(() => {
      Storage.prototype.setItem = () => {
        throw Error('unavailable');
      };
    });
    await p.locator('.undo-notice .blue').click();
    await p.getByText('Could not undo this change.').waitFor();
  });

for (const dark of [false, true])
  test('A failed cleanup remains visible after cancel and save ' + dark, async (t) => {
    const s = await start();
    t.after(() => s.close());
    const b = await launch();
    t.after(() => b.close());
    const p = await b.newPage({ colorScheme: dark ? 'dark' : 'light' });
    await p.goto(s.url + '/?personal');
    await p.waitForSelector('header');
    await synced(p);
    await p.waitForSelector(dark ? 'body.dark' : 'body:not(.dark)');
    const messages = await p.evaluate(() => {
      const form = document.createElement('form');
      document.body.append(form);
      const key = crypto.randomUUID();
      const status = document.querySelector('#save-status');
      const old = Storage.prototype.removeItem;
      try {
        Storage.prototype.removeItem = () => { throw Error('busy'); };
        draftShelf.attach(form, key);
        draftShelf.discard(form);
        const cancelled = status.textContent;
        draftShelf.attach(form, key);
        form.addEventListener('submit', (event) => {
          event.stopImmediatePropagation();
          event.preventDefault();
        });
        form.requestSubmit();
        const done = draftShelf.onSave();
        form.remove();
        done();
        return [cancelled, status.textContent];
      } finally {
        Storage.prototype.removeItem = old;
      }
    });
    assert.deepEqual(messages, ['Could not remove this draft', 'Saved · Could not remove this draft']);
  });
