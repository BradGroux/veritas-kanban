// Personal browser rules across offline cold starts, cache upgrades and separate profiles.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { createRequire } from 'node:module';
import { createInterface } from 'node:readline';
import { setTimeout as pause } from 'node:timers/promises';
import { synced } from '../../standalone/test/support.js';

const require = createRequire(new URL('../../standalone/package.json', import.meta.url));
const { chromium } = require('playwright');
const [binary, baseline] = process.argv.slice(2);
assert.ok(binary && isAbsolute(binary) && (!baseline || isAbsolute(baseline)));
const root = await mkdtemp(join(tmpdir(), 'vk-personal-core-'));
let child, exited, port = 0;
let desktop, mobile;
const home = join(root, 'home');
await mkdir(home, { mode: 0o700 });
const evidence = {};

async function host(program) {
  child = spawn(program, ['serve', '--task-preview', '--data', join(root, 'data'), '--port', String(port)], {
    cwd: root, env: { HOME: home, PATH: '' }, stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stderr.resume();
  exited = new Promise(resolve => {
    child.once('exit', (code, signal) => resolve({ code, signal }));
    child.once('error', () => resolve({ code: -1 }));
  });
  const lines = createInterface({ input: child.stdout });
  let timer;
  try {
    const ready = new Promise(resolve => {
      lines.on('line', line => {
        const match = /^VERITAS listening at http:\/\/127\.0\.0\.1:(\d+)$/.exec(line);
        if (match) resolve(Number(match[1]));
      });
    });
    const bound = await Promise.race([
      ready,
      exited.then(() => { throw Error('The local host exited before listening.'); }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(Error('Local host startup timed out.')), 10_000); }),
    ]);
    assert.ok(!port || port === bound);
    port = bound;
  } finally {
    clearTimeout(timer);
    lines.close();
    child.stdout.resume();
  }
}

async function stop() {
  if (!child || child.signalCode || child.exitCode !== null) return;
  child.kill();
  const kill = setTimeout(() => child.kill('SIGKILL'), 4000);
  try { await exited; } finally { clearTimeout(kill); }
}

const origin = () => 'http://127.0.0.1:' + port;
const personal = () => origin() + '/personal/';
const taskTitle = 'Keep this offline title';
const unfinished = 'Private unfinished title';
const offlineTitle = 'Keep the changed title offline';
const requests = [];

async function profile(name, projection, offline = false, noWasm = false) {
  const context = await chromium.launchPersistentContext(join(root, name), {
    channel: 'chrome', headless: true, args: ['--disable-background-networking'],
    ...projection,
  });
  await context.setOffline(offline);
  context.on('request', request => requests.push({ origin: new URL(request.url()).origin, body: request.postData() }));
  if (noWasm) await context.addInitScript(() => {
    Object.defineProperty(window, 'WebAssembly', { value: undefined, configurable: true });
  });
  const page = context.pages()[0] ?? await context.newPage();
  page.setDefaultTimeout(7000);
  return { context, page };
}

async function ready(page, navigate = true) {
  if (navigate) await page.goto(personal(), { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('header');
  await synced(page);
  await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
}

async function eventually(observe, ready, description) {
  const deadline = Date.now() + 12_000;
  do {
    const value = await observe();
    if (ready(value)) return value;
    await pause(50);
  } while (Date.now() < deadline);
  assert.fail(description);
}

const shell = page => page.evaluate(async () => {
  const prefix = location.pathname === '/personal/' ? 'veritas-personal-path-shell-' : 'veritas-personal-shell-';
  const names = (await caches.keys()).filter(name => name.startsWith(prefix));
  const files = [];
  for (const path of ['/personal-core.js','/personal-core.wasm']) {
    if ((await Promise.all(names.map(cacheName => caches.match(path, { cacheName })))).some(Boolean))
      files.push(path);
  }
  return { names, files };
});
const state = page => page.evaluate(async () => {
  const saved = await api('state');
  return {
    workspace: saved.workspace,
    revision: saved.revision,
    profile: saved.accounts[0].id,
    titles: saved.shared.tasks.map(t => t.title),
    draft: saved.shared.taskDraft?.title ?? null,
    prefs: { ...saved.shared, ...saved.prefs }.highlight ?? 0,
  };
});

async function wasm(page) {
  return page.evaluate(async () => {
    const { loadPersonalCore } = await import('/personal-core.js');
    const bridge = await loadPersonalCore();
    return bridge ? bridge({ action: 'ping' }) : null;
  });
}

async function addTask(page, title, draft = false) {
  await page.keyboard.press('n');
  const input = page.locator('.screen [name=title]');
  await input.waitFor();
  assert.equal(await input.evaluate(element => document.activeElement === element), true);
  await input.fill(title);
  if (!draft) await page.getByRole('button', { name: 'Create task', exact: true }).click();
  await synced(page);
}

try {
  await host(baseline ?? binary);
  const lightDesktop = { viewport: { width: 1280, height: 900 }, colorScheme: 'light' };
  const darkMobile = { viewport: { width: 390, height: 820 }, colorScheme: 'dark', isMobile: true };
  desktop = await profile('desktop', lightDesktop);
  if (baseline) await desktop.page.goto(origin() + '/?personal', { waitUntil: 'domcontentloaded' });
  await ready(desktop.page, !baseline);
  await desktop.page.waitForSelector('body:not(.dark)');
  await addTask(desktop.page, taskTitle);
  const old = await shell(desktop.page);
  if (baseline) {
    const prior = await state(desktop.page);
    assert.ok(!old.files.includes('/personal-core.wasm'));
    const wasmAsset = await fetch(origin() + '/personal-core.wasm');
    assert.equal(wasmAsset.status, 404);
    const fallbackPath = desktop.page.url();
    await desktop.context.close();
    await stop();
    desktop = await profile('desktop', lightDesktop, true);
    await desktop.page.goto(fallbackPath, { waitUntil: 'domcontentloaded' });
    await ready(desktop.page, false);
    assert.deepEqual(await state(desktop.page), prior);
    evidence.defaultShellBootedCold = true;
    await host(binary);
    await desktop.context.setOffline(false);
    await ready(desktop.page);
    await eventually(() => shell(desktop.page),
      current => current.names.some(name => !old.names.includes(name))
        && old.names.every(name => !current.names.includes(name)),
      'The upgraded worker did not replace the previous active cache.');
    assert.deepEqual(await state(desktop.page), prior);
    evidence.cacheUpgrade = true;
  }
  const active = await eventually(() => shell(desktop.page),
    current => current.names.length === 1 && current.files.includes('/personal-core.wasm'),
    'The complete WebAssembly shell did not become active.');
  assert.equal(active.names.length, 1);
  for (const path of ['/personal-core.wasm', '/personal-core.js']) assert.ok(active.files.includes(path));
  assert.deepEqual(await wasm(desktop.page), { version: 1, ok: true, result: null });

  const enabled = await fetch(personal());
  assert.match(enabled.headers.get('content-security-policy'), /wasm-unsafe-eval/);
  const ordinary = await fetch(origin());
  assert.doesNotMatch(ordinary.headers.get('content-security-policy'), /wasm-unsafe-eval/);
  const content = await fetch(origin() + '/personal-core.wasm');
  assert.equal(content.headers.get('content-type'), 'application/wasm');
  assert.deepEqual(WebAssembly.Module.imports(new WebAssembly.Module(await content.arrayBuffer())), []);

  const change = await desktop.page.evaluate(async () => {
    const start = await api('state');
    const actor = start.accounts[0];
    const file = settingsTransfer.snapshot({ highlight: 3 });
    return api('transfer-settings', {
      actor: actor.id, role: actor.role, confirmed: true, operation: 'import',
      revision: start.revision, version: start.version, file,
    });
  });
  assert.equal(change.settings.highlight, 3);
  const invalid = await desktop.page.evaluate(async () => {
    const before = await api('state');
    const data = structuredClone(before.shared);
    data.tasks[0].links = [{ v: 1, kind: 'dependsOn', target: 300 }];
    try {
      await api('save', { ...before, mutation: crypto.randomUUID(), name: 'You', data });
      return 'accepted';
    } catch (error) { return error.message; }
  });
  assert.equal(invalid, 'Choose another task in this workspace.');
  await desktop.page.reload();
  await ready(desktop.page, false);
  await addTask(desktop.page, unfinished, true);
  await eventually(() => state(desktop.page), current => current.draft === unfinished,
    'The unfinished draft was not saved.');
  const before = await state(desktop.page);
  const quota = await desktop.page.evaluate(async () => {
    const saved = await api('state');
    const data = structuredClone(saved.shared);
    data.tasks[0].title = 'Synthetic quota failure title';
    const put = IDBObjectStore.prototype.put;
    try {
      IDBObjectStore.prototype.put = function(value, key) {
        if (key === 'personal') {
          this.transaction.abort();
          throw new DOMException('Synthetic quota exhaustion', 'QuotaExceededError');
        }
        return put.call(this, value, key);
      };
      try {
        await api('save', { revision: saved.revision, version: 0, mutation: crypto.randomUUID(), name: 'You', data });
        return false;
      } catch {
        return true;
      }
    } finally { IDBObjectStore.prototype.put = put; }
  });
  assert.equal(quota, true);
  assert.deepEqual(await state(desktop.page), before);
  evidence.quotaFailurePreservedWork = true;
  assert.deepEqual(before.titles, [taskTitle]);
  assert.equal(before.draft, unfinished);

  mobile = await profile('mobile', darkMobile, false, true);
  await ready(mobile.page);
  await mobile.page.waitForSelector('body.dark');
  assert.equal(await wasm(mobile.page), null);
  const empty = await state(mobile.page);
  assert.deepEqual(empty.titles, []);
  assert.notEqual(empty.workspace, before.workspace);
  assert.notEqual(empty.profile, before.profile);
  assert.equal(await mobile.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  assert.equal(await desktop.page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);

  await desktop.context.setOffline(true);
  await mobile.context.setOffline(true);
  await stop();
  await desktop.page.reload();
  await ready(desktop.page, false);
  assert.deepEqual(await state(desktop.page), before);
  await desktop.page.evaluate(async (title) => {
    const saved = await api('state');
    const data = { ...saved.shared, ...saved.prefs };
    data.tasks[0].title = title;
    await api('save', { revision:saved.revision,version:0,mutation:crypto.randomUUID(),name:'You',data });
  }, offlineTitle);
  const edited = await state(desktop.page);
  assert.deepEqual(edited.titles, [offlineTitle]);
  assert.equal(edited.draft, unfinished);
  await desktop.context.close();
  desktop = await profile('desktop', lightDesktop, true);
  await ready(desktop.page);
  assert.equal(await desktop.page.locator('html').getAttribute('data-personal-offline'), '');
  assert.deepEqual(await state(desktop.page), edited);
  assert.equal((await wasm(desktop.page)).ok, true);
  const backup = await desktop.page.evaluate(() => browserBoard.backup(session));
  assert.equal(backup.state.shared.taskDraft.title, unfinished);
  assert.deepEqual(backup.state.shared.tasks.map(task => task.title), [offlineTitle]);

  await mobile.page.reload();
  await ready(mobile.page, false);
  assert.deepEqual(await state(mobile.page), empty);
  await mobile.page.evaluate(async (source) => {
    const plan = await browserBoard.preview(new Blob([JSON.stringify(source)]), session);
    await plan.restore();
  }, backup);
  await mobile.page.reload();
  await ready(mobile.page, false);
  const restored = await state(mobile.page);
  assert.deepEqual(restored.titles, [offlineTitle]);
  assert.equal(restored.draft, unfinished);
  assert.notEqual(restored.workspace, before.workspace);
  assert.notEqual(restored.workspace, empty.workspace);

  await desktop.page.evaluate(async () => {
    for (const name of await caches.keys()) {
      if (name.startsWith('veritas-personal-path-shell-'))
        await (await caches.open(name)).delete('/personal-core.wasm');
    }
  });
  await desktop.page.reload();
  await ready(desktop.page, false);
  assert.equal(await wasm(desktop.page), null);
  assert.deepEqual(await state(desktop.page), edited);
  evidence.moduleEvictionKeptBoard = true;
  assert.ok(requests.every(request => request.origin === origin()));
  assert.ok(requests.every(request => !request.body?.includes(taskTitle) && !request.body?.includes(unfinished) && !request.body?.includes(offlineTitle)));
  evidence.settings = change.settings.highlight;
  evidence.offlineWasm = true;
  evidence.offlineFallback = true;
  evidence.rejectedGraph = invalid;
  evidence.separateProfiles = true;
  evidence.restoredDraft = true;
  evidence.profileTransferRequests = 0;
  console.log(JSON.stringify(evidence, null, 2));
} finally {
  await desktop?.context.close();
  await mobile?.context.close();
  await stop();
  await rm(root, { recursive: true, force: true });
}
