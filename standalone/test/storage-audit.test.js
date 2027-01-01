import test from 'node:test';
import assert from 'node:assert/strict';
import { start, launch, synced } from './support.js';
for (const dark of [false, true])
  test('Personal storage recovery, dark=' + dark, async (t) => {
    const s = await start();
    t.after(() => s.close());
    const b = await launch();
    t.after(() => b.close());
    const p = await b.newPage({ colorScheme: dark ? 'dark' : 'light' });
    p.setDefaultTimeout(8000);
    await p.goto(s.url + '/?personal');
    await p.waitForSelector('header');
    await synced(p);
    await p.waitForSelector(dark ? 'body.dark' : 'body:not(.dark)');
    const result = await p.evaluate(async () => {
      const { openPersonal } = await import('/personal.js');
      const out = [];
      const check = async (f) => {
        try {
          await f();
          out.push('accepted');
        } catch (e) {
          out.push(e.message);
        }
      };
      const { api, launchPreferences } = browserBoard;
      const { workspace, revision } = await api('state');
      for (const [path, args] of [
        ['migration-receipt', { mutation: 'missing', workspace: 'unknown' }],
        ['recurring', { action: 'unknown' }],
        ['restore-field', { task: 987, seq: 22, field: 'unknown' }],
        ['transfer-settings', { operation: 'unknown' }],
      ]) {
        await check(() => api(path, { workspace, revision, ...args }));
      }
      const open = indexedDB.open,
        get = IDBObjectStore.prototype.get;
      function fail() {
        const r = { error: Error('storage read failed') };
        queueMicrotask(() => r.onerror());
        return r;
      }
      try {
        indexedDB.open = fail;
        await check(openPersonal);
        IDBObjectStore.prototype.get = function (k) {
          return Array.isArray(k) ? get.call(this, k) : fail();
        };
        await check(() => api('migration-receipt', { workspace, mutation: 'missing' }));
        await check(() => launchPreferences(['appearance']));
      } finally {
        indexedDB.open = open;
        IDBObjectStore.prototype.get = get;
      }
      out.push((await api('state')).revision === revision);
      Object.defineProperty(navigator.storage, 'estimate', {
        value: () => Promise.reject(Error('no estimate')),
      });
      const read = Storage.prototype.getItem;
      Storage.prototype.getItem = function (key) {
        if (key.startsWith('vk.checkedBackup.')) throw Error('unavailable');
        return read.call(this, key);
      };
      visitSettings('maintenance', '');
      return out;
    });
    assert.match(result[0], /original workspace/);
    assert.match(result[1], /no longer exists/);
    assert.match(result[2], /cannot be restored/);
    assert.notEqual(result[3], 'accepted');
    assert.deepEqual(result.slice(4), [
      'storage read failed',
      'storage read failed',
      'storage read failed',
      true,
    ]);
    await p.getByText('Browser storage estimate unavailable.', { exact: false }).first().waitFor();
    await p.getByText('No checked backup recorded', { exact: false }).first().waitFor();
    const input = p.locator('vk-backup input'),
      btn = p.locator('vk-backup .primary');
    await input.setInputFiles({
      name: 'invalid.json',
      mimeType: 'application/json',
      buffer: Buffer.from('{'),
    });
    await p.locator('vk-backup [role=status]').filter({ hasText: 'RESTORE-01' }).waitFor();
    assert.equal(await btn.isVisible(), false);
    const buffer = Buffer.from(
      JSON.stringify(await p.evaluate(() => browserBoard.backup(session)))
    );
    await input.setInputFiles({ name: 'backup.json', mimeType: 'application/json', buffer });
    await btn.waitFor();
    await btn.click();
    await p.waitForFunction(() => session?.restoredAt);
  });
