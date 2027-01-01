// Remove only the disposable Personal database, keeping its offline shell.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { start, synced } from '../../standalone/test/support.js';

const [binary, flag, ...extra] = process.argv.slice(2);
assert.ok(binary && isAbsolute(binary) && (!flag || flag === '--webkit') && !extra.length);
process.env.VERITAS_TEST_NATIVE = binary;
const engine = flag ? 'webkit' : 'chromium';
const playwright = createRequire(new URL('../../standalone/package.json', import.meta.url))('playwright');
const title = 'Fictional offline task';
const draft = 'Fictional unsent draft';
const changed = 'Fictional change after backup';
const button = (page, name) => page.getByRole('button', { name, exact: true });
async function ready(page) {
  await page.waitForSelector('header');
  await synced(page);
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
}
async function settings(page) {
  const navigation = page.locator('main header [data-a="menu"]').first();
  if (await navigation.isVisible()) await navigation.press('Enter');
  for (const name of ['Settings', 'Backups']) await button(page, name).press('Enter');
  await page.locator('vk-backup input').waitFor();
}
async function download(control) {
  const [file] = await Promise.all([control.page().waitForEvent('download'), control.press('Enter')]);
  return readFile(await file.path());
}
async function injectQuota(page) {
  await page.evaluate(() => {
    const original = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function(value, key) {
      const request = original.call(this, value, key);
      if (key === 'personal') {
        IDBObjectStore.prototype.put = original;
        const tx = this.transaction;
        request.addEventListener('success', () => {
          Object.defineProperty(tx, 'error', { value: new DOMException('Fixture limit', 'QuotaExceededError') });
          tx.abort();
        }, { once: true });
      }
      return request;
    };
  });
}
async function removeBoard(page) {
  await page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase('veritas-personal');
    request.onerror = () => reject(request.error);
    request.onsuccess = () => resolve();
  }));
}

async function check(browser, host, width) {
  const context = await browser.newContext({ viewport: { width, height: 860 },
    acceptDownloads: true, colorScheme: width === 390 ? 'dark' : 'light' });
  context.setDefaultTimeout(8000);
  const errors = [];
  const origin = new URL(host.url).origin;
  context.on('page', page => page.on('pageerror', () => errors.push('browser error')));
  context.on('request', request => {
    if (request.method() !== 'GET' || new URL(request.url()).origin !== origin)
      errors.push('unexpected transfer');
  });
  try {
    const page = await context.newPage();
    const address = origin + '/personal/';
    await page.goto(address);
    await ready(page);
    await context.setOffline(true);
    await page.reload();
    await ready(page);
    assert.equal(await page.locator('html').getAttribute('data-personal-offline'), '');
    const input = page.locator('.screen [name=title]');
    await page.keyboard.press('n');
    await input.fill(title);
    await synced(page);
    await button(page, 'Create task').press('Enter');
    await synced(page);
    await page.keyboard.press('n');
    await input.fill(draft);
    await synced(page);
    const other = await context.newPage();
    await other.goto(address);
    await ready(other);
    await settings(other);
    const bytes = await download(button(other, 'Download personal backup'));
    const { state } = JSON.parse(bytes);
    assert.equal(state.shared.taskDraft.title, draft);
    assert.deepEqual(state.shared.tasks.map(task => task.title), [title]);
    await other.close();
    await page.bringToFront();
    if (width === 1280) await injectQuota(page);
    else {
      await removeBoard(page);
      await page.locator('.workspace-notices [role=alert]').filter({ hasText: /Personal storage closed/ }).waitFor();
    }
    await input.fill(changed);
    const dialog = page.locator('dialog[data-save-failure]');
    await dialog.waitFor();
    if (width === 1280) {
      assert.match(await dialog.innerText(), /storage is full/);
      await button(dialog, 'Retry').focus();
      await removeBoard(page);
    }
    assert.equal(await dialog.getAttribute('aria-describedby'), 'personal-save-explanation');
    assert.equal(await dialog.getAttribute('aria-labelledby'), 'personal-save-heading');
    const copy = button(dialog, 'Download my copy');
    await dialog.getByText(/Personal storage closed/).waitFor();
    assert.equal(await button(dialog, 'Retry').count(), 0);
    assert.equal(await copy.evaluate(el => document.activeElement === el), true);
    assert.equal(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth + 1), true);
    const partial = JSON.parse(await download(copy));
    assert.equal(partial.manifest.restorable, false);
    assert.equal(partial.content.taskDraft.title, changed);
    await Promise.all([page.waitForEvent('load'), button(dialog, 'Reload').press('Enter')]);
    await ready(page);
    const fresh = await page.evaluate(() => api('state'));
    assert.notEqual(fresh.workspace, state.workspace);
    assert.equal(fresh.shared.tasks.length, 0);
    await settings(page);
    const file = page.locator('vk-backup input');
    await file.setInputFiles({ name: 'copy.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(partial)) });
    await page.locator('vk-backup [role=status]').filter({ hasText: /RESTORE-01/ }).waitFor();
    const restore = button(page, 'Restore on this fresh board');
    assert.equal(await restore.isVisible(), false);
    await file.setInputFiles({ name: 'backup.json', mimeType: 'application/json', buffer: bytes });
    await restore.waitFor();
    await Promise.all([page.waitForEvent('load'), restore.press('Enter')]);
    await ready(page);
    const recovered = await page.evaluate(() => browserBoard.backup(session));
    assert.notEqual(recovered.state.workspace, state.workspace);
    assert.notEqual(recovered.state.workspace, fresh.workspace);
    assert.deepEqual(recovered.state.shared.tasks, state.shared.tasks);
    assert.deepEqual(recovered.state.shared.taskDraft, state.shared.taskDraft);
    assert.deepEqual(recovered.state.journal, state.journal);
    assert.deepEqual(errors, []);
    console.log(engine, width, 'offline recovery passed');
  } finally {
    await context.close();
  }
}

const host = await start();
try {
  const browser = await playwright[engine].launch(engine === 'chromium'
    ? { channel: 'chrome', chromiumSandbox: true } : {});
  try {
    for (const width of [1280, 390]) await check(browser, host, width);
  } finally { await browser.close(); }
} finally { await host.close(); }
