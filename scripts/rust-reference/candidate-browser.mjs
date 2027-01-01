// The frozen Chromium/WebKit journeys, driven against the candidate's
// independently scoped Personal shell. No frozen observations are loaded.
// The localized backup clock alone is normalized; workspace IDs are compared.
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { captureLibrary } from './client-library.mjs';
import { workspaceFixture } from './identity-support.mjs';

const require = createRequire(new URL('../../standalone/package.json', import.meta.url));
const { chromium, webkit } = require('playwright');

async function settled(page) {
  await page.waitForFunction(() => typeof saving !== 'undefined' && !saving && !queued && !failed);
}

const action = (page, name) => page.locator(`[data-a="${name}"]:visible`).first();
const button = (page, name) => page.getByRole('button', { name, exact: true }).first();
const taskTitle = 'Inspect the offline fixture';
const referenceTitle = 'Offline reference';
const draftBody = 'Keep the unsent fixture text';

async function project(binary, work, surface) {
  const host = await workspaceFixture(work, "browser", binary);
  await host.start({ teamMode: false });
  const browser = surface === 'browser' ? chromium : webkit;
  const profile = join(work, 'primary-profile');
  const url = host.origin + '/personal/';
  const contexts = new Set();
  const external = [];
  const traces = [];
  function trace(issue, scenario, events) {
    traces.push({ source: 'issue:' + issue, surface, scenario: surface + '-' + scenario, events });
  }
  async function context(path, width, colorScheme) {
    const context = await browser.launchPersistentContext(path, {
      ...(surface === 'browser' ? { channel: 'chrome', args: ['--disable-background-networking', '--no-proxy-server'] } : {}),
      viewport: { width, height: 860 }, colorScheme, acceptDownloads: true,
    });
    contexts.add(context);
    // Block external navigation or fetch from the tested page. Never visit
    // the user's profile, a hosted workspace or an external provider.
    await context.route('**/*', (route) => {
      if (new URL(route.request().url()).origin === host.origin) return route.continue();
      external.push(new URL(route.request().url()).protocol);
      return route.abort();
    });
    return context;
  }
  async function open(context) {
    const page = context.pages()[0] ?? await context.newPage();
    page.setDefaultTimeout(8000);
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await page.locator('main header').waitFor();
    await settled(page);
    return page;
  }
  async function cached(page) {
    await page.waitForFunction(() => navigator.serviceWorker.controller !== null);
  }
  async function backups(page) {
    await page.evaluate(() => visitSettings('maintenance', ''));
    await page.locator('vk-backup input').waitFor();
  }
  async function shelf(page) {
    await page.evaluate(() => go('mine', 4));
  }
  async function createReference(page) {
    await page.evaluate(() => go('library', 4));
    await action(page, 'editReference').click();
    await page.locator('.screen [name=title]').fill(referenceTitle);
    await page.locator('.screen [name=summary]').fill('Local fixture only');
    await page.locator('.screen [name=body]').fill(draftBody);
    const saveStatus = page.locator('#save-status', { hasText: 'Draft saved' });
    await saveStatus.waitFor();
    return saveStatus.innerText();
  }
  try {
    let primary = await context(profile, 1440, 'light');
    let page = await open(primary);
    await cached(page);
    const initial = await page.evaluate(() => ({
      personal: session.personal, accounts: db.accounts.map(a => a.role),
      tasks: db.tasks.length, width: innerWidth, dark: document.body.classList.contains('dark'),
      workerControlsPage: !!navigator.serviceWorker.controller,
    }));
    assert.equal(initial.tasks, 0);
    assert.equal(initial.personal, true);
    await page.waitForFunction(async () => (await caches.match('/personal-core.wasm')) instanceof Response);
    const asset = await page.evaluate(async () => {
      const response = await caches.match('/personal-core.wasm');
      return WebAssembly.validate(await response.arrayBuffer());
    });
    assert.equal(asset, true, 'The native fixture must cache a valid WebAssembly module');

    await page.keyboard.press('n');
    const title = page.locator('.screen [name=title]');
    await title.waitFor();
    const blank = await title.evaluate(field => ({
      required: field.required, valueMissing: field.validity.valueMissing,
    }));
    await title.fill(taskTitle);
    await page.locator('.task-actions .primary').press('Enter');
    await settled(page);
    const saved = await page.evaluate(() => db.tasks.map(t => ({ title: t.title, checks: t.checks })));
    assert.deepEqual(saved, [{ title: taskTitle, checks: [] }]);
    trace(1885, 'account-free-title-only', [
      { status: 'opened', ...initial },
      { status: 'blank-title', ...blank },
      { status: 'saved', tasks: saved },
    ]);

    const draftStatus = await createReference(page);
    await page.locator('.screen [name=body]').evaluate(field => field.setSelectionRange(5, 11));
    const destination = await context(join(work, 'destination-profile'), 320, 'dark');
    const restorePage = await open(destination);
    await cached(restorePage);
    const isolated = await restorePage.evaluate(() => ({
      tasks: db.tasks.length, width: innerWidth, dark: document.body.classList.contains('dark'),
    }));
    assert.equal(isolated.tasks, 0);
    await primary.close();
    const stopped = await host.stop();
    assert.equal(stopped.code, 0, 'The fixture server must stop before cold reopen');
    primary = await context(profile, 1440, 'light');
    page = await open(primary);
    const reopened = await page.evaluate(() => ({
      cachedShell: document.documentElement.hasAttribute('data-personal-offline'),
      titles: db.tasks.map(t => t.title),
    }));
    assert.equal(reopened.cachedShell, true);
    await shelf(page);
    await button(page, 'Resume').click();
    const editor = await page.evaluate(() => ({
      title: document.querySelector('.screen [name=title]').value,
      body: document.querySelector('.screen [name=body]').value,
      focus: document.activeElement.name,
      selection: [document.activeElement.selectionStart, document.activeElement.selectionEnd],
    }));
    assert.equal(editor.body, draftBody);
    trace(1900, 'offline-reopen-and-profile-isolation', [
      { status: draftStatus },
      { status: 'isolated', ...isolated },
      { status: 'server-stopped-and-browser-restarted', ...reopened },
      { status: 'draft-resumed', ...editor },
    ]);

    await page.evaluate(() => {
      // Fault injection at the real IndexedDB write boundary. Reads and
      // draft storage keep running. The backend receives no replacement data.
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (value, key) {
        if (this.name === 'board' && key === 'personal') {
          IDBObjectStore.prototype.put = put;
          throw new DOMException('Reference fixture quota', 'QuotaExceededError');
        }
        return put.call(this, value, key);
      };
    });
    await page.locator('.screen button.primary').click();
    await button(page, 'Retry').waitFor();
    const failure = await page.evaluate(async () => ({
      status: document.querySelector('#save-status').textContent,
      drafts: draftShelf.records().length,
      savedReferences: ((await browserBoard.api('state')).shared.resources ?? []).map(item => item.name),
    }));
    await button(page, 'Retry').click();
    await settled(page);
    const retried = await page.evaluate(async () => ({
      status: document.querySelector('#save-status').textContent,
      drafts: draftShelf.records().length,
      savedReferences: (await browserBoard.api('state')).shared.resources.map(item => item.name),
    }));
    assert.equal(failure.drafts, 1);
    assert.deepEqual(failure.savedReferences, []);
    assert.deepEqual(retried.savedReferences, [referenceTitle]);
    trace(1889, 'indexeddb-quota-failure-and-visible-retry', [failure, retried]);

    await backups(page);
    const download = page.waitForEvent('download');
    await button(page, 'Download personal backup').click();
    const buffer = await readFile(await (await download).path());
    const file = { name: 'offline-reference.json', mimeType: 'application/json', buffer };
    const { format, version, created, state } = JSON.parse(buffer.toString());
    await page.locator('vk-backup input').setInputFiles(file);
    const occupied = page.locator('vk-backup [role=status]', { hasText: 'Use a new browser' });
    await occupied.waitFor();
    const displayedClock = await page.evaluate(time => new Date(time).toLocaleString(), created);
    const rawOccupied = await occupied.innerText();
    assert.ok(rawOccupied.includes(' · ' + displayedClock + ' · '));
    const occupiedMessage = rawOccupied.replace(' · ' + displayedClock + ' · ', ' · [backup creation time] · ');
    await backups(restorePage);
    const changed = JSON.parse(buffer.toString());
    changed.state.shared.tasks[0].title = 'Modified after download';
    await restorePage.locator('vk-backup input').setInputFiles({
      ...file, buffer: Buffer.from(JSON.stringify(changed)),
    });
    const invalid = restorePage.locator('vk-backup [role=status]', { hasText: 'Invalid personal' });
    await invalid.waitFor();
    const denial = await invalid.innerText();
    await restorePage.locator('vk-backup input').setInputFiles(file);
    const restore = restorePage.locator('vk-backup button.primary:visible');
    await restore.waitFor();
    const preview = await restore.innerText();
    await Promise.all([restorePage.waitForEvent('load'), restore.click()]);
    await restorePage.locator('main header').waitFor();
    await settled(restorePage);
    const restored = await restorePage.evaluate(async () => {
      const { state: copy } = await browserBoard.backup(session);
      return {
        workspace: copy.workspace,
        tasks: copy.shared.tasks.map(t => t.title),
        references: copy.shared.resources.map(item => item.name),
        history: copy.journal.map(({ seq, revision, created, delta }) => ({ seq, revision, created, delta })),
      };
    });
    assert.deepEqual(restored.tasks, [taskTitle]);
    assert.deepEqual(restored.references, [referenceTitle]);
    trace(2566, 'offline-backup-denial-and-recovery', [
      { status: 'downloaded', format, version, tasks: state.shared.tasks.length, historyEntries: state.journal.length },
      { status: 'occupied-profile', message: occupiedMessage },
      { status: 'modified-copy-rejected', message: denial },
      { status: preview },
      { status: 'restored', tasks: restored.tasks, references: restored.references,
        history: restored.history, newWorkspaceIdentity: restored.workspace !== state.workspace },
    ]);
    const library = await captureLibrary(restorePage, settled, referenceTitle);
    trace(2570, 'offline-library-and-reference-recovery', library.skills);
    trace(2571, 'offline-workflow-editions', library.workflows);
    assert.deepEqual(external, []);
    return traces;
  } finally {
    try {
      await Promise.all([...contexts].map((context) => context.close()));
    } finally {
      await host.stop();
    }
  }
}


export async function captureBrowser(binary, surfaces = ['browser', 'webkit']) {
  assert.ok(binary && isAbsolute(binary), 'Choose the absolute path to the candidate binary');
  assert.ok(surfaces.length && new Set(surfaces).size === surfaces.length &&
    surfaces.every(surface => surface === 'browser' || surface === 'webkit'), 'Unknown browser surface');
  const root = await mkdtemp(join(tmpdir(), 'vk-candidate-browser-'));
  try {
    const traces = [];
    for (const surface of surfaces) {
      const work = join(root, surface);
      await mkdir(work, { mode: 0o700 });
      try {
        traces.push(...await project(binary, work, surface));
      } catch (cause) {
        throw new Error(surface + ' native browser projection failed', { cause });
      }
    }
    return traces;
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
