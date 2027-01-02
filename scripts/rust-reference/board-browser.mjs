import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { workspaceFixture } from './identity-support.mjs';

const require = createRequire(new URL('../../standalone/package.json', import.meta.url));
const { chromium } = require('playwright');
const timeout = 12_000;
const original = 'Review the launch note';
const other = 'Confirm the release date';
const draft = 'Review the revised launch note offline';
const savedView = 'Unassigned launch work';
const privateTitle = 'Fictional unpublished owner draft';
const roomBody = 'Fictional conversation excluded from a partial copy';
const viewerCredentials = {
  username: 'fixture-viewer', name: 'Fictional viewer', password: 'Fictional viewer password 42',
};

const control = (page, name) => page.locator(`[data-a="${name}"]:visible`).first();
const button = (page, name) => page.getByRole('button', { name, exact: true }).first();
const idle = page => page.waitForFunction(() => typeof saving !== 'undefined' && !saving && !queued && !failed);

async function call(context, origin, path, input, headers = {}, expected = 200) {
  const response = await context.request.fetch(origin + '/api/' + path, {
    method: input === undefined ? 'GET' : 'POST',
    headers: { ...(input === undefined ? {} : { origin }), ...headers },
    ...(input === undefined ? {} : { data: input }),
  });
  assert.equal(response.status(), expected, path + ' HTTP status');
  return response.json();
}

const task = (id, title, owner) => ({
  id, title, owner, reviewer: -1, p: 0, desc: '', s: 0, type: 0, minutes: 0,
  date: '', bin: '', priority: 2, checks: [], events: [],
});

async function openBoard(context, origin, errors) {
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.name));
  await page.goto(origin);
  await page.locator('main header').waitFor();
  await idle(page);
  return page;
}

async function project(page) {
  await page.evaluate(() => go('project', 0));
  await page.getByText(original, { exact: true }).first().waitFor();
}

async function visibleTasks(page, titles) {
  return page.locator('main').evaluate((main, candidates) => candidates.filter(title => {
    return [...main.querySelectorAll('button')].some(button =>
      button.textContent.includes(title) && button.getClientRects().length);
  }), titles);
}

async function main(browser, nativeBinary) {
  const root = await mkdtemp(join(tmpdir(), 'veritas-board-browser-'));
  const contexts = [];
  const errors = [];
  let host;
  try {
    host = await workspaceFixture(root, 'browser-board', nativeBinary);
    await host.start({ teamMode: false });
    const newContext = async width => {
      const context = await browser.newContext({ viewport: { width, height: 850 }, acceptDownloads: true });
      contexts.push(context);
      context.setDefaultTimeout(timeout);
      await context.route('**/*', route => {
        if (new URL(route.request().url()).origin === host.origin) return route.continue();
        return route.abort();
      });
      return context;
    };
    const owner = await newContext(1440);
    const setup = await call(owner, host.origin, 'setup', host.login);
    const actor = setup.actor;
    const initial = await call(owner, host.origin, 'state');
    const workspace = initial.workspace;
    const actorHeaders = { 'x-veritas-user': actor, 'x-veritas-workspace': workspace };
    const titles = [original, other];
    const seed = {
      ...initial.prefs,
      projects: ['Launch checks'], types: ['Work'], messages: [], templates: [],
      tasks: [task(1, original, -1), task(2, other, 0)],
    };
    async function read(context = owner) {
      const result = await call(context, host.origin, 'state');
      assert.equal(result.workspace, workspace);
      return result;
    }
    const writeBoard = async (base, data) => call(owner, host.origin, 'save', {
      workspace, revision: base.revision, version: base.version,
      mutation: randomUUID(), name: host.login.name, data,
    }, actorHeaders);
    await writeBoard(initial, seed);

    let page = await openBoard(owner, host.origin, errors);
    await project(page);
    assert.deepEqual(await visibleTasks(page, titles), titles);
    await control(page, 'options').click();
    await page.locator('[data-change=taskFilter]').selectOption({ label: 'Unassigned' });
    await idle(page);
    assert.deepEqual(await visibleTasks(page, titles), [original]);
    // The options panel can close when the selected filter saves and rerenders.
    if (!(await control(page, 'saveview').isVisible())) await control(page, 'options').click();
    await control(page, 'saveview').click();
    await page.locator('[data-form=saveview] [name=title]').fill(savedView);
    await page.locator('[data-form=saveview] .primary').click();
    await idle(page);
    await control(page, 'clearTasks').click();
    await idle(page);
    assert.deepEqual(await visibleTasks(page, titles), titles);
    await control(page, 'apply:0').click();
    await idle(page);
    assert.deepEqual(await visibleTasks(page, titles), [original]);
    const view = (await read()).prefs.views.find(view => view.title === savedView);
    assert.equal(view.tasks, 3);
    assert.equal(view.p, 0);

    await control(page, 'open:1').click();
    await control(page, 'edit').click();
    const input = page.locator('#actions [name=title]');
    await input.waitFor();
    const beforeOffline = await read();
    const submitted = [];
    page.on('request', request => {
      if (request.method() === 'POST' && new URL(request.url()).pathname === '/api/save') submitted.push(1);
    });
    await owner.setOffline(true);
    await input.fill(draft);
    await page.waitForFunction(text => Object.values(localStorage).some(value => value.includes(text)), draft);
    assert.equal(await input.inputValue(), draft);
    assert.equal(submitted.length, 0, 'Typing the offline draft must not attempt a save');
    await page.close();
    const stopped = await host.stop('SIGKILL');
    assert.equal(stopped.signal, 'SIGKILL');

    await host.start({ teamMode: false });
    await owner.setOffline(false);
    page = await openBoard(owner, host.origin, errors);
    const afterRestart = await read();
    assert.deepEqual(afterRestart.shared.tasks.map(task => task.title), titles);
    assert.equal(afterRestart.revision, beforeOffline.revision);
    assert.equal(afterRestart.version, beforeOffline.version);
    assert.deepEqual(afterRestart.prefs.views.find(item => item.title === savedView), view);
    await control(page, 'go:mine').click();
    await control(page, 'tab:4').click();
    await page.locator('.draft-row').first().waitFor();
    await button(page, 'Resume').click();
    await page.locator('#actions [name=title]').waitFor();
    assert.equal(await page.locator('#actions [name=title]').inputValue(), draft);
    assert.equal((await read()).shared.tasks[0].title, original, 'Resuming the draft must not commit it');
    await page.locator('#actions .primary:visible').first().click();
    await idle(page);
    const saved = await read();
    assert.deepEqual(saved.shared.tasks.map(t => t.title), [draft, other]);
    assert.equal(saved.revision, beforeOffline.revision + 1);
    const rows = await call(owner, host.origin, 'history', { task: 1 }, actorHeaders);
    assert.deepEqual(rows.rows[0].delta.title, [original, draft]);

    const ownerOnly = { ...saved.shared, ...saved.prefs, taskDraft: { title: privateTitle } };
    await writeBoard(saved, ownerOnly);
    assert.equal((await read()).prefs.taskDraft.title, privateTitle);
    await call(owner, host.origin, 'room', {
      workspace, action: 'send', project: 0, task: 1, request: randomUUID(), body: roomBody,
    }, actorHeaders);

    const viewer = await newContext(390);
    const invitation = await call(owner, host.origin, 'invite', { label: viewerCredentials.name }, actorHeaders);
    const joined = await call(viewer, host.origin, 'join', { ...viewerCredentials, code: invitation.code });
    await call(owner, host.origin, 'role', { id: joined.actor, previous: 'member', role: 'viewer' }, actorHeaders);
    const reader = await openBoard(viewer, host.origin, errors);
    const readOnly = await read(viewer);
    assert.equal(readOnly.accounts[readOnly.slot].role, 'viewer');
    assert.equal(await reader.locator('header [data-a=new]:visible').first().isDisabled(), true);
    assert.equal(await reader.locator('[data-form^="create:"]:visible').count(), 0);
    assert.equal(readOnly.prefs.views.length, 0);
    assert.ok(!readOnly.prefs.taskDraft);
    await call(viewer, host.origin, 'save', {
      workspace, revision: readOnly.revision, version: readOnly.version,
      name: viewerCredentials.name, mutation: randomUUID(), data: {
        ...readOnly.shared, ...readOnly.prefs,
        tasks: [{ ...readOnly.shared.tasks[0], title: 'Denied title' }, readOnly.shared.tasks[1]],
      },
    }, { 'x-veritas-user': joined.actor, 'x-veritas-workspace': workspace }, 403);

    // Use the stock Settings page's export action. The file stays inside the
    // disposable browser fixture and only its safe fields appear in evidence.
    await reader.evaluate(() => go('settings', 4));
    const download = reader.waitForEvent('download');
    await button(reader, 'Download my copy').press('Enter');
    const copy = JSON.parse(await readFile(await (await download).path(), 'utf8'));
    const copyText = JSON.stringify(copy);
    assert.equal(copy.manifest.format, 'veritas-personal-copy');
    assert.equal(copy.manifest.complete, false);
    assert.equal(copy.manifest.restorable, false);
    assert.deepEqual(copy.content.tasks.map(row => row.title), [draft, other]);
    assert.deepEqual(copy.content.views, []);
    for (const omitted of [privateTitle, roomBody, savedView]) {
      assert.ok(!copyText.includes(omitted), 'Partial copy exposed another account’s private data');
    }
    assert.ok(!Object.hasOwn(copy.content, 'taskDraft'));
    assert.equal(await reader.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
    assert.deepEqual(errors, [], 'No uncaught page errors in the tested workflows');
    return {
      savedView: { title: view.title, project: view.p, filter: view.tasks, visibleTasks: [original] },
      offline: { draft, attemptedWrites: submitted.length, unchangedAcrossRestart: true, committedOnSubmit: true, history: rows.rows[0].delta.title },
      viewer: { role: 'viewer', composeDeniedByUi: true, writeDenied: true, copyFormat: copy.manifest.format, restorable: false,
        taskTitles: copy.content.tasks.map(row => row.title), ownerDataExcluded: true, phoneOverflow: false },
    };
  } finally {
    await Promise.allSettled(contexts.map(context => context.close()));
    try {
      await host?.stop();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }
}

const [native] = process.argv.slice(2);
if (native && !isAbsolute(native)) throw Error('Supply the native vk executable by absolute path.');
const browser = await chromium.launch({ channel: 'chrome', args: ['--disable-gpu', '--no-proxy-server'] });
try {
  const reference = await main(browser, null);
  if (native) {
    const observed = await main(browser, native);
    assert.deepEqual(observed, reference, 'Native Chrome observations must match the Node reference');
  }
  console.log(JSON.stringify({ matched: Boolean(native), observations: reference }, null, 2));
} finally {
  await browser.close();
}
