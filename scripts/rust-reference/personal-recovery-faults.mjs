// Isolated browser recovery with a torn service-worker install and IDB rollback.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { start, synced } from '../../standalone/test/support.js';

const [binary, ...flags] = process.argv.slice(2);
const inPlace = flags.includes('--in-place');
const legacyOptions = flags.filter(flag => flag.startsWith('--legacy-vk='));
const legacyBinary = legacyOptions[0]?.slice('--legacy-vk='.length);
assert.ok(binary && isAbsolute(binary) && new Set(flags).size === flags.length &&
  legacyOptions.length <= 1 && (!legacyOptions.length || isAbsolute(legacyBinary)) &&
  flags.every(flag => ['--webkit', '--in-place', ...legacyOptions].includes(flag)),
'Choose the absolute path to a WASM-enabled vk, optionally --webkit, --in-place and --legacy-vk=/path/to/vk.');
process.env.VERITAS_TEST_NATIVE = binary;
const engine = flags.includes('--webkit') ? 'webkit' : 'chromium';
const browserType = createRequire(new URL('../../standalone/package.json', import.meta.url))('playwright')[engine];
const root = await mkdtemp(join(tmpdir(), 'vk-recovery-faults-'));
const contexts = new Set();
const requests = [];
const outbound = [];
const errors = [];
const title = 'Fictional saved task before interruption';
const edited = 'Fictional task after safe retry';
const draft = 'Fictional unsent draft to recover';
const payload = { originalRevision: null, changedRevision: null, tornBytes: 0, installRequests: 0 };
let served = 'original';
let available = true;
let host;
let legacyHost;
let legacySource = false;
let proxy;
let origin;
const boardPath = '/personal/';
const workerPath = '/personal/worker.js';
const address = () => origin + boardPath;

async function serve(req, res) {
  const path = req.url;
  const url = new URL(path, origin);
  const legacyLink = url.searchParams.has('personal') && ['/','/tasks/1'].includes(url.pathname);
  const privileged = Boolean(req.headers.cookie || req.headers.authorization) ||
    (path.startsWith('/api/') && path !== '/api/personal');
  requests.push({ method: req.method, path, served, available, privileged });
  if (!available || req.method !== 'GET' || privileged ||
      !(url.pathname === boardPath || path === workerPath || legacyLink ||
        path === '/api/personal' || /^\/[a-z0-9-]+\.(css|html|js|png|wasm)$/.test(path))) {
    if (!available) res.destroy();
    else res.writeHead(403).end();
    return;
  }
  const upstream = await fetch((legacySource ? legacyHost : host).url + path, { redirect: 'manual' });
  let body = Buffer.from(await upstream.arrayBuffer());
  if (path === workerPath) {
    const source = body.toString('utf8');
    const exact = /^const revision="([a-f0-9]+)",/.exec(source);
    assert.ok(exact, `Expected the native, content-versioned worker (HTTP ${upstream.status}, legacy=${legacySource}).`);
    payload.originalRevision = exact[1];
    payload.changedRevision = exact[1] + '-interrupted-fixture';
    if (served !== 'original') {
      body = Buffer.from(source.replace(exact[0], 'const revision="' + payload.changedRevision + '",'));
    }
    if (served === 'torn') payload.installRequests++;
  }
  const headers = Object.fromEntries(upstream.headers);
  for (const name of ['content-encoding', 'transfer-encoding', 'connection', 'keep-alive']) delete headers[name];
  headers['content-length'] = String(body.length);
  res.writeHead(upstream.status, headers);
  if (path === '/personal-core.wasm' && served === 'torn') {
    // The worker sees a real interrupted response, not a fulfilled stub.
    payload.tornBytes += 32;
    res.write(body.subarray(0, 32), () => res.destroy());
  } else {
    res.end(body);
  }
}

async function profile(name, phone, offline = false) {
  const browserFlags = engine === 'chromium' ? { channel: 'chrome', args: ['--disable-background-networking'] } : {};
  const context = await browserType.launchPersistentContext(join(root, name), {
    ...browserFlags, headless: true,
    viewport: phone ? { width: 390, height: 820 } : { width: 1280, height: 900 },
    colorScheme: phone ? 'dark' : 'light',
  });
  contexts.add(context);
  await context.addInitScript(() => {
    const count = { register: 0, update: 0 };
    window.fixtureWorkerCalls = count;
    const register = ServiceWorkerContainer.prototype.register;
    ServiceWorkerContainer.prototype.register = function (...args) {
      count.register++;
      return register.apply(this, args);
    };
    const update = ServiceWorkerRegistration.prototype.update;
    ServiceWorkerRegistration.prototype.update = function (...args) {
      count.update++;
      return update.apply(this, args);
    };
  });
  context.on('request', request => {
    if (new URL(request.url()).origin !== origin || request.postData()) outbound.push(request.method());
  });
  await context.setOffline(offline);
  return { context, page: context.pages()[0] ?? await context.newPage() };
}

async function close(profile) {
  await profile.context.close();
  contexts.delete(profile.context);
}

async function open(page, navigate = true) {
  page.setDefaultTimeout(10_000);
  if (navigate) {
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(address(), { waitUntil: 'domcontentloaded' });
  }
  await page.waitForSelector('header');
  await synced(page);
  await page.waitForFunction(() => navigator.serviceWorker.controller?.state === 'activated');
}

function snapshot(page) {
  return page.evaluate(async () => {
    const state = await api('state');
    const tasks = state.shared.tasks.map(({ id, title }) => ({ id, title }));
    const history = await Promise.all(tasks.map(async ({ id }) => (await api('history', { task: id })).rows));
    return {
      workspace: state.workspace, profile: state.accounts[0].id,
      revision: state.revision, draft: state.shared.taskDraft?.title ?? null, tasks, history,
    };
  });
}

function cacheState(page) {
  return page.evaluate(async () => {
    const result = {};
    for (const key of await caches.keys()) {
      if (!key.startsWith('veritas-personal-path-shell-')) continue;
      const module = await caches.match('/personal-core.wasm', { cacheName: key });
      const page = await caches.match('/personal/', { cacheName: key });
      result[key] = Boolean(module && page);
    }
    return result;
  });
}

async function until(check, message) {
  const deadline = Date.now() + 12_000;
  do {
    if (await check()) return;
    await pause(50);
  } while (Date.now() < deadline);
  assert.fail(message);
}

function nativeProbe(page) {
  return page.evaluate(async () => {
    const { loadPersonalCore } = await import('/personal-core.js');
    return (await loadPersonalCore())?.({ action: 'ping' }) ?? null;
  });
}

async function add(page, name, leaveDraft = false) {
  await page.keyboard.press('n');
  const input = page.locator('.screen [name=title]');
  await input.waitFor();
  await input.fill(name);
  if (!leaveDraft) await page.getByRole('button', { name: 'Create task', exact: true }).click();
  await synced(page);
}

async function updateWorker(page) {
  return page.evaluate(async () => {
    const worker = await navigator.serviceWorker.getRegistration();
    window.fixtureInstallStates = [];
    worker.addEventListener('updatefound', () => {
      const installing = worker.installing;
      window.fixtureInstallStates.push(installing.state);
      installing.addEventListener('statechange', () => window.fixtureInstallStates.push(installing.state));
    }, { once: true });
    await worker.update();
    const scope = new URL(worker.scope);
    return scope.pathname + scope.search;
  });
}

async function completeWorker(page, old, upgraded) {
  await until(async () => {
    const active = await cacheState(page);
    return active[upgraded] === true && !Object.hasOwn(active, old);
  }, 'The corrected full shell did not activate and retire the old cache.');
}

async function quotaAbort(page, options) {
  return page.evaluate(async ({ operation, title, data }) => {
    if (operation === 'edit') {
      const state = await api('state');
      const changed = { ...structuredClone(state.shared), ...structuredClone(state.prefs) };
      changed.tasks[0].title = title;
      window.fixtureMutation = {
        workspace: state.workspace, revision: state.revision, version: state.version,
        name: state.accounts[0].name, mutation: crypto.randomUUID(), data: changed,
      };
    }
    const transactions = new WeakSet();
    const original = IDBObjectStore.prototype.put;
    const descriptor = Object.getOwnPropertyDescriptor(IDBTransaction.prototype, 'error');
    if (!descriptor?.get || !descriptor.configurable) throw Error('Cannot instrument the disposable quota transaction.');
    let quota = 0;
    Object.defineProperty(IDBTransaction.prototype, 'error', {
      ...descriptor,
      get() {
        return transactions.has(this)
          ? new DOMException('Synthetic quota exhaustion', 'QuotaExceededError')
          : descriptor.get.call(this);
      },
    });
    IDBObjectStore.prototype.put = function put(value, key) {
      const request = original.call(this, value, key);
      if (key === 'personal' &&
          (operation === 'edit' ? value.shared?.tasks[0]?.title === title : value.restoredAt)) {
        const transaction = this.transaction;
        // Let IndexedDB accept the actual requests, then roll the whole transaction
        // back before commit. Model the browser's quota error only for that abort.
        request.addEventListener('success', () => {
          quota++;
          transactions.add(transaction);
          transaction.abort();
        }, { once: true });
      }
      return request;
    };
    let error;
    try {
      if (operation === 'edit') await api('save', window.fixtureMutation);
      else {
        const preview = await browserBoard.preview(new Blob([data]), session);
        await preview.restore();
      }
    } catch (failure) {
      error = { name: failure.name, message: failure.message };
    } finally {
      IDBObjectStore.prototype.put = original;
      Object.defineProperty(IDBTransaction.prototype, 'error', descriptor);
    }
    return { quota, error };
  }, options);
}

async function migrateLegacy() {
  process.env.VERITAS_TEST_NATIVE = legacyBinary;
  try {
    legacyHost = await start();
  } finally {
    process.env.VERITAS_TEST_NATIVE = binary;
  }
  available = true;
  legacySource = true;
  let legacy = await profile('legacy-bookmark', false);
  await legacy.page.goto(origin + '/?personal', { waitUntil: 'domcontentloaded' });
  await open(legacy.page, false);
  await add(legacy.page, title);
  await add(legacy.page, draft, true);
  const before = await snapshot(legacy.page);
  assert.equal(before.draft, draft);
  const oldCaches = await legacy.page.evaluate(async () =>
    (await caches.keys()).filter(name => name.startsWith('veritas-personal-shell-')));
  assert.equal(oldCaches.length, 1);
  await close(legacy);

  legacySource = false;
  const link = await fetch(origin + '/tasks/1?personal&tab=results&proof=sample', { redirect: 'manual' });
  assert.equal(link.status, 302);
  assert.equal(link.headers.get('location'), '/?personal#task/1?tab=results&proof=sample');

  legacy = await profile('legacy-bookmark', false);
  const bookmark = '/?personal&fixture=keep#reports';
  const canonical = '/personal/?personal&fixture=keep#reports';
  await legacy.page.goto(origin + bookmark, { waitUntil: 'domcontentloaded' });
  await legacy.page.waitForURL(origin + canonical);
  await open(legacy.page, false);
  assert.deepEqual(await snapshot(legacy.page), before);
  await legacy.page.waitForFunction(() => navigator.serviceWorker.controller?.scriptURL.endsWith('/personal/worker.js'));
  const scopes = await legacy.page.evaluate(async () => {
    const matching = await navigator.serviceWorker.getRegistration(location.href);
    return new URL(matching.scope).pathname;
  });
  assert.equal(scopes, boardPath);

  const cacheNames = await legacy.page.evaluate(() => caches.keys());
  assert.ok(oldCaches.every(key => cacheNames.includes(key)));
  assert.ok(cacheNames.some(key => key.startsWith('veritas-personal-path-shell-')));
  assert.deepEqual(await legacy.page.evaluate(async () => {
    const names = await caches.keys();
    return Promise.all(names.map(async name => ({
      root: Boolean(await caches.match('/', { cacheName: name })),
      state: Boolean(await caches.match('/api/state', { cacheName: name })),
    })));
  }), cacheNames.map(() => ({ root: false, state: false })));
  await close(legacy);

  available = false;
  legacy = await profile('legacy-bookmark', false, true);
  await legacy.page.goto(origin + canonical, { waitUntil: 'domcontentloaded' });
  await open(legacy.page, false);
  assert.equal(new URL(legacy.page.url()).search, '?personal&fixture=keep');
  // The existing deep-link handler consumes #reports after opening its view.
  await legacy.page.locator('vk-trends').waitFor();
  assert.deepEqual(await snapshot(legacy.page), before);
  assert.equal((await nativeProbe(legacy.page)).ok, true);
  await close(legacy);

  legacy = await profile('legacy-bookmark', false, true);
  await legacy.page.goto(origin + '/?personal', { waitUntil: 'domcontentloaded' });
  await open(legacy.page, false);
  assert.deepEqual(await snapshot(legacy.page), before);
  assert.equal(new URL(legacy.page.url()).pathname, '/');
  await close(legacy);
  return { oldBookmarkStillBootsOffline: true, sameProfileDraftAndHistory: true,
    onlineSearchAndHashPreserved: true, serverDocumentsAndApisUncached: true, workerScope: scopes };
}

try {
  host = await start();
  proxy = createServer((req, res) => serve(req, res).catch(error => {
    errors.push(error.message);
    res.destroy();
  }));
  await new Promise((resolve, reject) => proxy.once('error', reject).listen(0, '127.0.0.1', resolve));
  origin = 'http://127.0.0.1:' + proxy.address().port;
  let source = await profile('source', false);
  const destination = await profile('destination', true);
  for (const current of [source, destination]) await open(current.page);
  await source.page.waitForSelector('body:not(.dark)');
  await destination.page.waitForSelector('body.dark');
  await add(source.page, title);
  await add(source.page, draft, true);
  const saved = await snapshot(source.page);
  const empty = await snapshot(destination.page);
  assert.deepEqual(saved.tasks.map(task => task.title), [title]);
  assert.equal(saved.draft, draft);
  assert.deepEqual(empty.tasks, []);
  assert.notEqual(saved.workspace, empty.workspace);
  assert.notEqual(saved.profile, empty.profile);
  assert.equal((await nativeProbe(source.page)).ok, true);
  const old = 'veritas-personal-path-shell-' + payload.originalRevision;
  const upgraded = 'veritas-personal-path-shell-' + payload.changedRevision;
  assert.deepEqual(await cacheState(source.page), { [old]: true });

  served = 'torn';
  const originalScope = await updateWorker(source.page);
  await until(async () => payload.installRequests > 0 && payload.tornBytes >= 32 &&
    (await source.page.evaluate(() => window.fixtureInstallStates.includes('redundant'))),
  'The candidate worker did not reject the interrupted asset download.');
  const failed = await cacheState(source.page);
  assert.equal(failed[old], true);
  assert.notEqual(failed[upgraded], true);

  let registeredScope;
  if (inPlace) {
    // Exercise the shipped Settings action on its original document after the
    // failed install. The browser API calls verify one update and no register.
    assert.equal(originalScope, boardPath);
    const before = await source.page.evaluate(() => window.fixtureWorkerCalls);
    await source.page.keyboard.press('Escape');
    await source.page.getByRole('button', { name: 'Settings', exact: true }).click();
    await source.page.getByRole('button', { name: 'Access', exact: true }).click();
    const retry = source.page.getByRole('button', { name: 'Retry offline update', exact: true });
    try {
      await retry.waitFor();
    } catch (error) {
      console.error(JSON.stringify(await source.page.evaluate(() => ({
        hash: location.hash, status: document.getElementById('offline-status')?.textContent,
        button: document.querySelector('[data-offline-retry]')?.outerHTML,
      }))));
      throw error;
    }
    served = 'complete';
    await retry.click();
    await completeWorker(source.page, old, upgraded);
    assert.deepEqual(await source.page.evaluate(() => window.fixtureWorkerCalls),
      { register: before.register, update: before.update + 1 });
    assert.equal(await retry.isVisible(), false);
    registeredScope = originalScope;
    const effective = await source.page.evaluate(async () =>
      (await navigator.serviceWorker.getRegistrations()).map(({ scope }) => {
        const url = new URL(scope);
        return url.pathname + url.search;
      }));
    assert.deepEqual(effective, [originalScope]);
  }

  available = false;
  await destination.context.setOffline(true);
  await close(source);
  source = await profile('source', false, true);
  await open(source.page);
  assert.equal(await source.page.locator('html').getAttribute('data-personal-offline'), '');
  assert.deepEqual(await snapshot(source.page), saved);
  assert.equal((await nativeProbe(source.page)).ok, true);

  const aborted = await quotaAbort(source.page, { operation: 'edit', title: edited });
  assert.deepEqual(aborted, { quota: 1, error: { name: 'QuotaExceededError', message: 'Synthetic quota exhaustion' } });
  assert.deepEqual(await snapshot(source.page), saved);
  const retried = await source.page.evaluate(async () => {
    const request = window.fixtureMutation;
    const id = { workspace: request.workspace, mutation: request.mutation };
    const before = await api('migration-receipt', id);
    const accepted = await api('save', request);
    const repeated = await api('save', request);
    const after = await api('migration-receipt', id);
    return { before, accepted, repeated, after };
  });
  assert.equal(retried.before.receipt, null);
  assert.deepEqual(retried.accepted, retried.repeated);
  assert.equal(retried.after.receipt.revision, saved.revision + 1);
  const corrected = await snapshot(source.page);
  assert.deepEqual(corrected.tasks.map(task => task.title), [edited]);
  assert.equal(corrected.draft, draft);
  assert.equal(corrected.history[0].length, saved.history[0].length + 1);

  await source.page.reload();
  await open(source.page, false);
  const backup = await source.page.evaluate(() => browserBoard.backup(session));
  const bytes = JSON.stringify(backup);
  assert.equal(backup.state.shared.taskDraft.title, draft);
  assert.ok(backup.state.journal.length >= corrected.history[0].length);

  const denied = await quotaAbort(destination.page, { operation: 'restore', data: bytes });
  assert.equal(denied.quota, 1);
  assert.match(denied.error.message, /Recovery stopped/);
  assert.deepEqual(await snapshot(destination.page), empty);
  await destination.page.evaluate(async data => {
    const preview = await browserBoard.preview(new Blob([data]), session);
    await preview.restore();
  }, bytes);
  await destination.page.reload();
  await open(destination.page, false);
  const copy = await snapshot(destination.page);
  assert.notEqual(copy.workspace, empty.workspace);
  assert.notEqual(copy.workspace, corrected.workspace);
  assert.equal(copy.draft, draft);
  assert.deepEqual(copy.tasks, corrected.tasks);
  assert.deepEqual(copy.history, corrected.history);
  assert.deepEqual(await snapshot(source.page), corrected);

  served = 'complete';
  available = !inPlace;
  await close(source);
  source = await profile('source', false, inPlace);
  await open(source.page);
  registeredScope = await source.page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration(location.href);
    return new URL(registration.scope).pathname + new URL(registration.scope).search;
  });
  assert.equal(registeredScope, boardPath);
  await completeWorker(source.page, old, upgraded);
  available = false;
  await source.context.setOffline(true);
  await source.page.reload();
  await open(source.page, false);
  assert.deepEqual(await snapshot(source.page), corrected);
  assert.equal((await nativeProbe(source.page)).ok, true);
  // Close the upgraded profiles before switching the proxy to a version
  // that predates the new worker URL. Chrome schedules background updates.
  await close(source);
  await close(destination);
  const migrated = legacyBinary ? await migrateLegacy() : null;
  assert.deepEqual(outbound, []);
  assert.deepEqual(errors, []);
  assert.ok(requests.every(request => request.method === 'GET' && !request.privileged));
  console.log(JSON.stringify({
    engine, executableSha256: createHash('sha256').update(await readFile(binary)).digest('hex'),
    tornModuleResponseBytes: payload.tornBytes, oldShellBootedCold: true,
    correctedShellActivated: true, correctedShellProfile: 'existing', sameProfileRetry: 'activated',
    ...(inPlace ? { usedOriginalRegistrationThroughSettings: true, offlineColdRestarts: 2 } : {}),
    requestedScope: boardPath, registeredScope,
    ...(migrated ? { migrated } : {}),
    quotaErrorRolledBackBoardAndReceipt: true,
    retryCommittedExactlyOnce: true, quotaErrorRolledBackRestore: true,
    restoredIsolatedHistoryAndDraft: true, privilegedRequests: 0, outboundRequests: 0,
    faultModel: 'real interrupted HTTP response; deterministic IndexedDB abort with synthetic quota error, no OS-level disk exhaustion',
  }, null, 2));
} finally {
  try {
    await Promise.all([...contexts].map(context => context.close()));
  } finally {
    if (proxy) await new Promise(resolve => {
      proxy.close(resolve);
      proxy.closeAllConnections();
    });
    try { await Promise.all([host?.close(), legacyHost?.close()]); }
    finally { await rm(root, { recursive: true, force: true }); }
  }
}
