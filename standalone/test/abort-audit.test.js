import test from 'node:test';
import assert from 'node:assert/strict';
import { start, launch, synced } from './support.js';
for (const dark of [false, true])
  test('Failed storage, inaccessible work and stale undo ' + dark, async (t) => {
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
    await p.evaluate(() => moveWithUndo([db.tasks[0]], false));
    await synced(p);
    await p.waitForSelector('.undo-notice');
    await p.evaluate(() => {
      session.holders = { [db.tasks[0].id]: { state: 'Working' } };
      document.querySelector('.undo-notice button').click();
    });
    assert.equal(await p.textContent('#toast'), 'Task unavailable.');
    await p.evaluate(() => {
      delete session.holders;
      projectInventory.open();
    });
    await p.fill('.screen [name=audience]', 'Product owner');
    await p
      .locator('.screen input[type=file]')
      .first()
      .setInputFiles({
        name: 'Guide.md',
        mimeType: 'text/markdown',
        buffer: Buffer.from('Launch'),
      });
    await p.evaluate(() => {
      document.querySelector('.screen input[type=checkbox]').checked = true;
      crypto.subtle.digest = async () => {
        throw Error('Read failed');
      };
    });
    await p.getByRole('button', { name: 'Review sources', exact: true }).click();
    await p.getByText('Could not read the selection. Try again.').waitFor();
    await p.evaluate(() => {
      returnFromScreen();
      go('library', 4);
      action('editReference');
      const write = Storage.prototype.setItem;
      Storage.prototype.setItem = function (key, value) {
        if (key.includes('draft.')) throw Error('Storage unavailable');
        return write.call(this, key, value);
      };
    });
    await p.fill('.screen [name=title]', 'Notes');
    await p.fill('.screen [name=body]', 'Pending text');
    await p.keyboard.press('Escape');
    assert.equal(await p.evaluate(() => document.activeElement.textContent), 'Keep editing');
    await p.getByRole('button', { name: 'Discard draft' }).click();
    await p.waitForSelector('.screen [name=body]', { state: 'detached' });
    await p.reload();
    await p.waitForSelector('header');
    await synced(p);
    const out = await p.evaluate(async () => {
      const out = [],
        row = db.tasks.find((t) => !t.bin),
        event = (kind, extras) => ({
          id: crypto.randomUUID(),
          actor: db.accounts[me].id,
          kind,
          at: Date.now(),
          task: row.id,
          ...extras,
        });
      const g = event('create', { title: 'Release' }),
        check = event('add', { goal: g.id, title: 'Price', method: 'Test' }),
        r = event('record', {
          goal: g.id,
          check: check.id,
          note: 'Missing file',
          outcome: 'Failed',
          revision: 1,
          edition: 1,
          run: 'a'.repeat(64),
        });
      for (const e of [g, check, r]) {
        const before = await api('state');
        const data = structuredClone(db);
        data.goalEvents = [...(before.shared.goalEvents || []), e];
        try {
          await api('save', {
            workspace: before.workspace,
            revision: before.revision,
            mutation: crypto.randomUUID(),
            data,
            name: db.people[me],
          });
        } catch (e) {
          out.push(e.message);
        }
      }
      db.goalEvents = [g, check, { ...r, product: 4 }];
      out.push(verificationPanel(row).includes('Work product unavailable'));
      const storage = await new Promise((resolve) => {
        const req = indexedDB.open('veritas-personal');
        req.onsuccess = () => resolve(req.result);
      });
      const tx = storage.transaction('board', 'readwrite');
      tx.objectStore('board').delete('personal');
      await new Promise((resolve) => (tx.oncomplete = resolve));
      const blank = await api('state');
      try {
        await browserBoard.api('recurring', {
          workspace: blank.workspace,
          revision: blank.revision,
        });
      } catch (e) {
        out.push(e.message);
      }
      out.push((await api('state')).revision);
      return out;
    });
    assert.deepEqual(out, [
      'Agent attempt unavailable on a personal board.',
      true,
      'Wait for the board to finish saving.',
      0,
    ]);
  });
