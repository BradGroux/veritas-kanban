import test from 'node:test';
import assert from 'node:assert/strict';
import { start, launch, synced } from './support.js';
for (const dark of [false, true])
  test('Photo, preferences, transfer and recording faults ' + dark, async (t) => {
    const s = await start();
    t.after(() => s.close());
    const b = await launch();
    t.after(() => b.close());
    const p = await b.newPage({ colorScheme: dark ? 'dark' : 'light' });
    p.setDefaultTimeout(6500);
    await p.goto(s.url + '/?personal');
    await p.waitForSelector('header');
    await synced(p);
    await p.waitForSelector(dark ? 'body.dark' : 'body:not(.dark)');
    await p.evaluate(() => go('settings'));
    const photo = {
      name: 'photo.png',
      mimeType: 'image/png',
      buffer: await p.locator('header').screenshot(),
    };
    await p.setInputFiles('#profile-file', photo);
    await p.waitForSelector('#remove-photo');
    await synced(p);
    const prev = await p.evaluate(() => {
      window.canvasURL = HTMLCanvasElement.prototype.toDataURL;
      HTMLCanvasElement.prototype.toDataURL = () => 'x'.repeat(49153);
      return db.avatar;
    });
    await p.setInputFiles('#profile-file', photo);
    await p
      .getByText(/Couldn’t read this photo/)
      .first()
      .waitFor();
    assert.equal(
      await p.evaluate(() => {
        HTMLCanvasElement.prototype.toDataURL = canvasURL;
        return db.avatar;
      }),
      prev
    );
    await p.click('#remove-photo');
    await synced(p);
    assert.equal(await p.evaluate(() => db.avatar), null);
    await p.evaluate(() => visitSettings('maintenance', ''));
    await p.waitForSelector('.transfer');
    await synced(p);
    const messages = await p.evaluate(async () => {
      let result = [];
      const old = api,
        alert = () => document.querySelector('.transfer [role=alert]').textContent;
      await previewSettings('import', { files: [{ size: 16385 }] });
      result.push(alert());
      try {
        api = async () => ({ ...(await old('state')), revision: session.revision + 1 });
        await previewSettings('reset');
        result.push(alert());
      } finally {
        api = old;
      }
      const { openRecordingStore } = await import('/recording-store.js');
      const store = await openRecordingStore('sample', () => true);
      const open = indexedDB.open,
        index = IDBObjectStore.prototype.index;
      try {
        indexedDB.open = () => {
          const r = { error: Error('open failed') };
          queueMicrotask(() => r.onerror());
          return r;
        };
        await openRecordingStore('second', () => true).catch((e) => result.push(e.message));
        IDBObjectStore.prototype.index = () => {
          throw Error('missing index');
        };
        await store.list(1).catch((e) => result.push(e.message));
      } finally {
        indexedDB.open = open;
        IDBObjectStore.prototype.index = index;
      }
      result.push((await store.list(1)).length);
      return result;
    });
    assert.deepEqual(messages, [
      'Choose a settings file up to 16 KB.',
      'Preferences changed. Refresh Settings and try again.',
      'open failed',
      'missing index',
      0,
    ]);
    const buffer = Buffer.from(
      await p.evaluate(async () => {
        const { portable, openTransfer } = await import('/portable.js');
        const file = portable(db, 'other', [0], false);
        openTransfer();
        return JSON.stringify(file);
      })
    );
    await p.click('[aria-controls=transfer-in]');
    for (const status of [0, 409]) {
      await p.setInputFiles('#transfer-in input[type=file]', {
        name: 'work.json',
        mimeType: 'application/json',
        buffer,
      });
      await p.getByText('Import into new projects', { exact: true }).waitFor();
      await p.evaluate((status) => {
        window.apiOriginal = api;
        api = async () => {
          throw Object.assign(Error('Changed board'), { status });
        };
      }, status);
      await p.getByText('Import into new projects', { exact: true }).click();
      await p
        .getByText(status ? /Changed board/ : /Save unconfirmed/)
        .first()
        .waitFor();
      assert.equal(
        await p.evaluate(() => {
          api = window.apiOriginal;
          return db.projects.length;
        }),
        1
      );
    }
  });
