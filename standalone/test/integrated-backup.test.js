import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { start, launch, synced } from './support.js';
test('Settings backs up one personal video, restores two links and rejects damaged footage', async (t) => {
  const server = await start();
  t.after(() => server.close());
  const browser = await launch();
  t.after(() => browser.close());
  async function fresh() {
    const p = await browser.newPage();
    p.setDefaultTimeout(8000);
    await p.goto(server.url + '/?personal');
    await p.waitForSelector('header');
    await synced(p);
    return p;
  }
  const p = await fresh();
  for (const name of ['Review', 'Publish']) {
    await p.keyboard.press('n');
    await p.fill('.screen [name=title]', name);
    await p.click('.screen button.primary');
    await synced(p);
  }
  const source = await p.evaluate(async () => {
    const { openRecordingStore } = await import('./recording-store.js');
    const store = await openRecordingStore(session.workspace, () => true);
    for (const task of db.tasks)
      await store.save(task.id, new Blob([new Uint8Array(320000)], { type: 'video/mp4' }));
    store.close();
    visitSettings('maintenance', '');
    return session.workspace;
  });
  const wait = p.waitForEvent('download');
  await p.click('vk-backup button.border');
  const download = await wait;
  assert.match(download.suggestedFilename(), /\.vkbackup$/);
  const buffer = await readFile(await download.path());
  assert.ok(buffer.length > 320000 && buffer.length < 640000);
  const q = await fresh();
  await q.evaluate(() => visitSettings('maintenance', ''));
  const check = async (bytes) =>
    q
      .locator('vk-backup input')
      .setInputFiles({
        name: 'backup.vkbackup',
        mimeType: 'application/octet-stream',
        buffer: bytes,
      });
  const bad = Buffer.from(buffer);
  bad[bad.length - 1] ^= 1;
  await check(bad);
  await q
    .getByText(/RESTORE-01/)
    .first()
    .waitFor();
  assert.equal(await q.evaluate(() => db.tasks.length), 0);
  await check(buffer);
  await Promise.all([q.waitForEvent('load'), q.click('vk-backup button.primary')]);
  await q.waitForSelector('header');
  await synced(q);
  await q.waitForFunction(
    () => window.session?.restoredAt || (typeof session !== 'undefined' && session?.restoredAt)
  );
  const result = await q.evaluate(async () => {
    const { openRecordingStore } = await import('./recording-store.js');
    const store = await openRecordingStore(session.workspace, () => true);
    const sizes = [];
    for (const task of db.tasks) {
      const [ref] = await store.list(task.id);
      sizes.push((await store.access(ref, 'play')).size);
      await store.access(ref, 'unlink');
    }
    store.close();
    return { sizes, id: session.workspace };
  });
  assert.notEqual(source, result.id);
  assert.deepEqual(result.sizes, [320000, 320000]);
});
