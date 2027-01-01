// Exercise a real Rust WASM module with an incompatible ABI in the offline shell.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { start, synced } from '../../standalone/test/support.js';

const [binary, option] = process.argv.slice(2);
assert.ok(binary && isAbsolute(binary) && [undefined, '--webkit'].includes(option) && process.argv.length <= 4,
  'Choose the absolute path to a WASM-enabled vk and optionally --webkit.');
const webKit = option === '--webkit';
process.env.VERITAS_TEST_NATIVE = binary;
const require = createRequire(new URL('../../standalone/package.json', import.meta.url));
const browserType = require('playwright')[webKit ? 'webkit' : 'chromium'];
const root = await mkdtemp(join(tmpdir(), 'vk-personal-abi-'));
const title = 'Saved offline example';
const draft = 'Unsubmitted offline example';
const changed = 'Edited after offline recovery';
const sibling = 'Keep the sibling tab edit';
const errors = [];
const transfers = [];
const contexts = new Set();
let host;

function unsignedLeb(bytes, position) {
  let value = 0;
  for (let shift = 0; shift < 35; shift += 7) {
    const byte = bytes[position.index++];
    assert.notEqual(byte, undefined, 'Unexpected end of the compiled module.');
    value += (byte & 127) * 2 ** shift;
    if ((byte & 128) === 0) return value;
  }
  throw Error('Invalid unsigned length in the compiled module.');
}

function incompatible(original) {
  const bytes = Buffer.from(original);
  const module = new WebAssembly.Module(bytes);
  assert.deepEqual(WebAssembly.Module.imports(module), []);
  assert.equal(new WebAssembly.Instance(module).exports.abi_version(), 1);
  const sections = new Map();
  const current = { index: 8 };
  while (current.index < bytes.length) {
    const id = bytes[current.index++];
    const size = unsignedLeb(bytes, current);
    if (id === 7 || id === 10) sections.set(id, current.index);
    current.index += size;
  }
  assert.equal(current.index, bytes.length);
  assert.ok(sections.has(7) && sections.has(10), 'The fixture needs compiled function exports and bodies.');

  const entries = { index: sections.get(7) };
  const count = unsignedLeb(bytes, entries);
  let target;
  for (let i = 0; i < count; i++) {
    const size = unsignedLeb(bytes, entries);
    const name = bytes.subarray(entries.index, entries.index + size).toString();
    entries.index += size;
    const kind = bytes[entries.index++];
    const index = unsignedLeb(bytes, entries);
    if (kind === 0 && name === 'abi_version') target = index;
  }
  assert.notEqual(target, undefined);
  const code = { index: sections.get(10) };
  const length = unsignedLeb(bytes, code);
  assert.ok(target < length);
  for (let i = 0; i <= target; i++) {
    const size = unsignedLeb(bytes, code);
    if (i === target) {
      assert.deepEqual(bytes.subarray(code.index, code.index + size), Buffer.of(0, 0x41, 1, 0x0b),
        'The ABI probe must remain the compiled constant function.');
      bytes[code.index + 2] = 2;
    }
    code.index += size;
  }
  assert.equal(new WebAssembly.Instance(new WebAssembly.Module(bytes)).exports.abi_version(), 2);
  return bytes;
}

const desktop = { viewport: { width: 1280, height: 900 }, colorScheme: 'light' };
const phone = { viewport: { width: 390, height: 820 }, colorScheme: 'dark', isMobile: true };

async function profile(name, display, offline = false) {
  const chromiumOptions = webKit ? {} : { channel: 'chrome', args: ['--disable-background-networking'] };
  const context = await browserType.launchPersistentContext(join(root, name), {
    ...chromiumOptions, headless: true, ...display,
  });
  contexts.add(context);
  await context.setOffline(offline);
  context.on('request', request => transfers.push({
    origin: new URL(request.url()).origin,
    body: request.postData(),
  }));
  return { context, page: context.pages()[0] ?? await context.newPage() };
}

async function open(page, navigate = true) {
  page.setDefaultTimeout(7500);
  if (navigate) {
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(host.url + '/personal/', { waitUntil: 'domcontentloaded' });
  }
  await page.waitForSelector('header');
  await synced(page);
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
}

async function cacheWasm(page, bytes) {
  await page.evaluate(async data => {
    const choices = (await caches.keys()).filter(name => name.startsWith('veritas-personal-path-shell-'));
    if (choices.length !== 1) throw Error('Expected a single Personal shell cache.');
    const cache = await caches.open(choices[0]);
    if (!(await cache.match('/personal-core.wasm'))) throw Error('The compiled module is absent.');
    await cache.put('/personal-core.wasm', new Response(Uint8Array.from(data), {
      headers: { 'content-type': 'application/wasm' },
    }));
  }, [...bytes]);
}

function core(page) {
  return page.evaluate(async () => {
    const response = await fetch('/personal-core.wasm', { cache: 'no-store' });
    const { instance } = await WebAssembly.instantiate(await response.arrayBuffer());
    const { loadPersonalCore } = await import('/personal-core.js');
    const send = await loadPersonalCore();
    return { abi: instance.exports.abi_version(), reply: send && await send({ action: 'ping' }) };
  });
}

function board(page) {
  return page.evaluate(async () => {
    const current = await api('state');
    return {
      workspace: current.workspace, revision: current.revision,
      tasks: current.shared.tasks.map(({ id, title }) => ({ id, title })),
      draft: current.shared.taskDraft?.title ?? null, journal: current.journal,
    };
  });
}

async function addTask(page, text, preserveDraft = false) {
  await page.keyboard.press('n');
  const input = page.locator('.screen [name=title]');
  await input.waitFor();
  assert.equal(await input.evaluate(el => el === document.activeElement), true);
  await input.fill(text);
  if (!preserveDraft) await page.getByRole('button', { name: 'Create task', exact: true }).click();
  await synced(page);
}

async function backups(page) {
  await page.evaluate(() => visitSettings('maintenance', ''));
  await page.waitForSelector('vk-backup input');
}

try {
  host = await start();
  const original = Buffer.from(await (await fetch(host.url + '/personal-core.wasm')).arrayBuffer());
  const wrong = incompatible(original);
  const source = await profile('source', desktop);
  await open(source.page);
  assert.deepEqual(await core(source.page), { abi: 1, reply: { version: 1, ok: true, result: null } });
  await addTask(source.page, title);
  await addTask(source.page, draft, true);
  const sourceBoard = await board(source.page);
  assert.equal(sourceBoard.draft, draft);
  assert.deepEqual(sourceBoard.tasks.map(task => task.title), [title]);
  const backupPage = await source.context.newPage();
  await open(backupPage);
  await backups(backupPage);
  const download = backupPage.waitForEvent('download');
  await backupPage.getByRole('button', { name: 'Download personal backup', exact: true }).click();
  const bytes = await readFile(await (await download).path());
  const backup = JSON.parse(bytes);
  assert.equal(backup.state.shared.taskDraft.title, draft);
  await source.context.close();
  contexts.delete(source.context);

  let destination = await profile('restore', phone);
  const racing = await profile('race', desktop);
  for (const current of [destination, racing]) {
    await open(current.page);
    await cacheWasm(current.page, wrong);
    await current.context.setOffline(true);
  }
  await host.stop();
  const disconnected = await fetch(host.url + '/health').then(() => false, () => true);
  assert.equal(disconnected, true);
  for (const current of [destination, racing]) {
    await current.page.reload({ waitUntil: 'domcontentloaded' });
    await open(current.page, false);
    assert.deepEqual(await core(current.page), { abi: 2, reply: null });
    assert.equal(await current.page.locator('html').getAttribute('data-personal-offline'), '');
  }

  const existing = await board(racing.page);
  await racing.page.evaluate(async data => {
    window.restorePreview = await browserBoard.preview(new Blob([data]), session);
  }, bytes.toString());
  const second = await racing.context.newPage();
  await open(second);
  await addTask(second, sibling);
  const savedSibling = await board(second);
  assert.equal(savedSibling.workspace, existing.workspace);
  assert.deepEqual(savedSibling.tasks.map(task => task.title), [sibling]);
  await assert.rejects(racing.page.evaluate(() => window.restorePreview.restore()), /board changed/i);
  assert.deepEqual(await board(racing.page), savedSibling);
  await racing.context.close();
  contexts.delete(racing.context);

  const empty = await board(destination.page);
  await destination.context.close();
  contexts.delete(destination.context);
  destination = await profile('restore', phone, true);
  await open(destination.page);
  await destination.page.waitForSelector('body.dark');
  assert.deepEqual(await core(destination.page), { abi: 2, reply: null });
  await backups(destination.page);
  const damaged = structuredClone(backup);
  damaged.state.shared.tasks[0].title = 'Damaged backup';
  const file = buffer => ({ name: 'offline-backup.json', mimeType: 'application/json', buffer });
  const input = destination.page.locator('vk-backup input');
  const restore = destination.page.locator('vk-backup button.primary');
  await input.setInputFiles(file(Buffer.from(JSON.stringify(damaged))));
  await destination.page.waitForSelector("vk-backup [role=status]:has-text('Invalid personal backup')");
  assert.equal(await restore.isVisible(), false);
  assert.deepEqual(await board(destination.page), empty);
  await input.setInputFiles(file(bytes));
  await restore.waitFor();
  await Promise.all([destination.page.waitForEvent('load'), restore.click()]);
  await open(destination.page, false);
  const restored = await board(destination.page);
  assert.notEqual(restored.workspace, empty.workspace);
  assert.notEqual(restored.workspace, sourceBoard.workspace);
  assert.deepEqual(restored.tasks, sourceBoard.tasks);
  assert.deepEqual(restored.journal, sourceBoard.journal);
  assert.equal(restored.draft, draft);

  await destination.page.evaluate(id => openTask(id), restored.tasks[0].id);
  const edit = destination.page.locator('button.edit[data-a=edit]');
  await edit.press('F2');
  const field = destination.page.locator('article .task-editor form input');
  await field.waitFor();
  assert.equal(await field.evaluate(el => document.activeElement === el), true);
  await field.fill(changed);
  await field.press('Enter');
  await synced(destination.page);

  const rules = await destination.page.evaluate(async () => {
    const start = await api('state');
    const data = structuredClone(start.shared);
    data.tasks[0].links = [{ v: 1, kind: 'dependsOn', target: 999 }];
    let invalid;
    try {
      await api('save', { ...start, mutation: crypto.randomUUID(), name: 'You', data });
    } catch (error) {
      invalid = error.message;
    }
    const unchanged = await api('state');
    const owner = unchanged.accounts[0];
    const update = await api('transfer-settings', {
      actor: owner.id, role: owner.role, confirmed: true, operation: 'import',
      revision: unchanged.revision, version: unchanged.version,
      file: settingsTransfer.snapshot({ highlight: 3 }),
    });
    return { invalid, before: start.revision, afterInvalid: unchanged.revision, highlight: update.settings.highlight };
  });
  assert.equal(rules.invalid, 'Choose another task in this workspace.');
  assert.equal(rules.before, rules.afterInvalid);
  assert.equal(rules.highlight, 3);
  const edited = await board(destination.page);
  assert.deepEqual(edited.tasks.map(task => task.title), [changed]);
  assert.equal(edited.draft, draft);
  await cacheWasm(destination.page, original);
  await destination.page.reload({ waitUntil: 'domcontentloaded' });
  await open(destination.page, false);
  assert.deepEqual(await core(destination.page), { abi: 1, reply: { version: 1, ok: true, result: null } });
  assert.deepEqual(await board(destination.page), edited);
  assert.equal(await destination.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.deepEqual(errors, []);
  assert.ok(transfers.every(request => request.origin === host.url));
  assert.ok(transfers.every(request => [title, draft, changed, sibling].every(text => !request.body?.includes(text))));
  console.log(JSON.stringify({
    engine: webKit ? 'Playwright WebKit' : 'Chrome',
    compiledModuleSha256: createHash('sha256').update(original).digest('hex'),
    offlineIncompatibleAbi: 2, fallbackReloadedCold: true, staleRestoreRejected: true,
    damagedBackupRejectedWithoutMutation: true, freshRestorePreservedDraftAndHistory: true,
    keyboardTitleEditPersisted: true, invalidGraphRejectedWithoutMutation: true,
    offlineSettingsImport: rules.highlight, originalAbiRecoveredOffline: 1, profileTransfers: 0,
  }, null, 2));
} finally {
  try {
    await Promise.all([...contexts].map(context => context.close()));
  } finally {
    await host?.close();
    await rm(root, { recursive: true, force: true });
  }
}
