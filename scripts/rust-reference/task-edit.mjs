import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const standalone = fileURLToPath(new URL('../../standalone/', import.meta.url));
const require = createRequire(join(standalone, 'package.json'));
const { chromium } = require('playwright');
const ps = promisify(execFile);
const limit = 10_000;
const savePath = '**/api/save';
const credentials = {
  username: 'task-preview-owner', name: 'Task preview owner', password: 'Fictional task fixture phrase 42',
};
const titles = {
  created: 'Review the launch note',
  edited: 'Review the revised launch note',
  left: 'Confirm the launch title',
  right: 'Confirm the launch subtitle',
};
const milliseconds = start => Math.round((performance.now() - start) * 10) / 10;
const listening = /^VERITAS listening at (http:\/\/127\.0\.0\.1:([1-9]\d{0,4}))$/;

async function until(test, description) {
  const until = performance.now() + limit;
  do {
    const result = await test();
    if (result) return result;
    await pause(20);
  } while (performance.now() < until);
  throw Error('Timed out waiting for ' + description);
}

async function processFixture(work, binary) {
  const data = join(work, 'data');
  const home = join(work, 'home');
  const cwd = join(work, 'cwd');
  await Promise.all([mkdir(home), mkdir(cwd)]);
  const metrics = { startupMs: [], rssKiB: [], requestsMs: {} };
  let child, exited, origin, port = '0';
  async function stop(signal = 'SIGTERM') {
    if (!child) return;
    if (child.exitCode === null && child.signalCode === null) child.kill(signal);
    return exited;
  }
  async function start() {
    const started = performance.now();
    const args = binary
      ? ['serve', '--port', port, '--data', data]
      : ['server.js'];
    const next = spawn(binary ?? process.execPath, args, {
      cwd: binary ? cwd : standalone,
      env: {
        HOME: home, PATH: binary ? '' : process.env.PATH, LC_ALL: 'C',
        ...(!binary ? { VERITAS_DATA: data, PORT: port } : {}),
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    child = next;
    let spawnError;
    exited = new Promise(resolve => {
      child.once('exit', (code, signal) => resolve({ code, signal }));
      child.once('error', error => { spawnError = error.code; resolve({ code: error.code }); });
    });
    child.stderr.resume();
    const lines = createInterface({ input: next.stdout });
    let timer;
    try {
      const match = await Promise.race([
        new Promise((resolve, reject) => {
          timer = setTimeout(() => reject(Error('Task fixture startup timed out')), limit);
          lines.on('line', line => {
            const match = listening.exec(line);
            if (match) resolve(match);
          });
        }),
        exited.then(result => { throw Error('Task service failed to start (' + (spawnError ?? result.code ?? result.signal) + ')'); }),
      ]);
      assert.ok(port === '0' || port === match[2], 'The service must restart on the same origin');
      [, origin, port] = match;
      metrics.startupMs.push(milliseconds(started));
    } catch (error) {
      await stop('SIGKILL');
      throw error;
    } finally {
      clearTimeout(timer);
      lines.close();
      next.stdout.resume();
    }
  }
  return {
    get origin() { return origin; },
    start, stop, metrics,
    async sample(stage) {
      const { stdout } = await ps('ps', ['-o', 'rss=', '-p', String(child.pid)], { timeout: limit });
      const kib = Number(stdout.trim());
      assert.ok(Number.isSafeInteger(kib) && kib > 0, 'Expected an RSS sample in KiB');
      metrics.rssKiB.push({ stage, kib });
    },
  };
}

function observe(page, routes) {
  const frames = [];
  let sockets = 0;
  page.on('request', request => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith('/api/')) routes.add(request.method() + ' ' + pathname);
  });
  page.on('websocket', socket => {
    if (!new URL(socket.url()).pathname.startsWith('/live/')) return;
    // Chrome reports attempted WebSockets before a handshake. An attempt
    // during SIGKILL downtime cannot provide a revision or count as a resume.
    let connection;
    socket.on('framereceived', ({ payload }) => {
      const frame = JSON.parse(payload.toString());
      if (Number.isSafeInteger(frame.revision)) {
        connection ??= ++sockets;
        frames.push({ connection, frame });
      }
    });
  });
  return {
    frames,
    async revision(revision, connection = 1) {
      return until(() => frames.find(row => row.frame.revision === revision && row.connection === connection)?.frame,
        'Chrome live revision ' + revision + ' on connection ' + connection);
    },
  };
}

async function saveResponse(page, action, filter) {
  const started = performance.now();
  const response = page.waitForResponse(reply => {
    const request = reply.request();
    return new URL(reply.url()).pathname === '/api/save' && request.method() === 'POST' &&
      filter(request.postDataJSON());
  });
  await action();
  const reply = await response;
  return { status: reply.status(), body: await reply.json(), ms: milliseconds(started) };
}

async function settled(page) {
  await page.waitForFunction(() => !saving && !queued && !failed);
}
const editTitle = async (page, value) => {
  await page.locator('article h1').click();
  await page.locator('#actions [name=title]').fill(value);
};
const submitTitle = page => page.locator('#actions .primary').click();
const visibleTitle = page => page.locator('article h1').innerText();
const titleOf = request => request.data.tasks[0]?.title;
const editingEvent = [0, 'Edited task', '[client event clock]', 'activity'];

function taskFields(task) {
  return {
    ...task,
    events: task.events.map(([person, text, clock, kind, ...rest]) => {
      assert.match(clock, /^[A-Z][a-z]{2} [0-9]{1,2}, [0-9]{1,2}:[0-9]{2} [AP]M$/);
      return [person, text, '[client event clock]', kind, ...rest];
    }),
  };
}

function historyFields(history, actor) {
  return {
    ...history,
    rows: history.rows.map(({ at, actor: writer, ...row }) => {
      assert.equal(writer, actor);
      assert.ok(Number.isSafeInteger(at) && at > 0, 'Expected a real history timestamp');
      return { ...row, actor: 'fixture-owner' };
    }),
  };
}

function raceCandidates(first, second) {
  const release = Promise.withResolvers();
  const candidates = [first, second].map(page => {
    const ready = Promise.withResolvers();
    const forwarded = Promise.withResolvers();
    const respond = Promise.withResolvers();
    const completed = Promise.withResolvers();
    return {
      page, route: async route => {
        const request = route.request();
        ready.resolve({ raw: request.postData(), headers: request.headers() });
        try {
          await release.promise;
          const started = performance.now();
          const reply = await route.fetch({ timeout: limit });
          forwarded.resolve({ status: reply.status(), body: await reply.json(), ms: milliseconds(started) });
          if (await respond.promise) await route.fulfill({ response: reply });
          else await route.abort('failed');
          completed.resolve();
        } catch (error) {
          forwarded.reject(error);
          completed.resolve();
        }
      },
      ready: ready.promise,
      forwarded: forwarded.promise,
      respond: respond.resolve,
      completed: completed.promise,
    };
  });
  return { candidates, release: release.resolve };
}

function withDeadline(promise, description) {
  let timer;
  return Promise.race([promise, new Promise((_, reject) => {
    timer = setTimeout(() => reject(Error('Timed out waiting for ' + description)), limit);
  })]).finally(() => clearTimeout(timer));
}

async function capture(browser, root, binary) {
  const fixture = await processFixture(root, binary);
  const routes = new Set();
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  context.setDefaultTimeout(limit);
  let race;
  const started = performance.now();
  try {
    await fixture.start();
    await fixture.sample('startup');
    await context.route('**/*', route => {
      if (new URL(route.request().url()).origin === fixture.origin) return route.continue();
      return route.abort();
    });
    const first = await context.newPage();
    const initialSocket = observe(first, routes);
    async function api(path, { data, headers = {} } = {}) {
      const result = await context.request.fetch(fixture.origin + '/api/' + path, {
        method: data === undefined ? 'GET' : 'POST',
        headers: { ...(data === undefined ? {} : { origin: fixture.origin }), ...headers },
        ...(data === undefined ? {} : { data }),
      });
      return { status: result.status(), body: await result.json() };
    }
    const setup = await api('setup', { data: credentials });
    assert.equal(setup.status, 200, 'POST /api/setup');
    const actor = setup.body.actor;
    assert.match(actor, /^[a-f0-9-]{36}$/i);
    assert.match(setup.body.recovery, /^[A-Za-z0-9_-]{43}$/, 'Setup issues a recovery value');
    const initial = await api('state');
    assert.equal(initial.status, 200);
    const workspace = initial.body.workspace;
    assert.match(workspace, /^[a-f0-9-]{36}$/i);
    assert.equal(initial.body.shared, null, 'Fresh shared storage has no starter board yet');
    const history = async task => {
      const result = await api('history', {
        data: { task }, headers: { 'X-Veritas-User': actor, 'X-Veritas-Workspace': workspace },
      });
      assert.equal(result.status, 200, 'POST /api/history');
      return historyFields(result.body, actor);
    };
    const read = async () => {
      const result = await api('state');
      assert.equal(result.status, 200, 'GET /api/state');
      assert.equal(result.body.workspace, workspace, 'Workspace identity must survive restart');
      const { revision, version, shared } = result.body;
      return { revision, version, tasks: shared.tasks.map(taskFields) };
    };

    // The unchanged app saves its starter board as soon as it loads. Let
    // the live connection observe the truly empty board before forwarding it.
    const firstRevision = initialSocket.revision(initial.body.revision);
    await first.route(savePath, async route => {
      await firstRevision;
      await route.continue();
    }, { times: 1 });
    const starter = await saveResponse(first, () => first.goto(fixture.origin),
      request => !request.data.tasks.length && !request.data.taskDraft);
    await first.locator('main header').waitFor();
    assert.equal(starter.status, 200);
    const connection = await firstRevision;
    const starterLive = await initialSocket.revision(starter.body.revision);
    await first.locator('header [data-a=new]').click();
    const draft = await saveResponse(first,
      () => first.locator('.screen [name=title]').fill(titles.created),
      request => request.data.taskDraft?.title === titles.created && !request.data.tasks.length);
    assert.equal(draft.status, 200);
    await settled(first);
    const draftState = await api('state');
    assert.equal(draftState.status, 200, 'GET /api/state while the title is a draft');
    assert.equal(draftState.body.prefs.taskDraft?.title, titles.created, 'Saved title is in owner preferences');
    assert.equal(Object.hasOwn(draftState.body.shared, 'taskDraft'), false, 'The draft must stay outside shared data');
    assert.deepEqual(draftState.body.shared.tasks, []);
    const created = await saveResponse(first, () => first.locator('.screen .primary').click(),
      request => titleOf(request) === titles.created);
    assert.equal(created.status, 200);
    await settled(first);
    const createdTitle = await visibleTitle(first);
    assert.equal(createdTitle, titles.created);
    const savedState = await api('state');
    assert.equal(savedState.status, 200);
    assert.equal(Object.hasOwn(savedState.body.prefs, 'taskDraft'), false, 'Acknowledged creation clears the owner draft');
    const createdState = await read();
    const [task] = createdState.tasks;
    assert.equal(task.title, titles.created);
    assert.equal(created.body.revision, draft.body.revision + 1);
    const createLive = await initialSocket.revision(created.body.revision);
    const createHistory = await history(task.id);
    assert.equal(createHistory.rows.length, 1);
    assert.equal(createHistory.rows[0].created, true);

    await editTitle(first, titles.edited);
    const edited = await saveResponse(first, () => submitTitle(first), request => titleOf(request) === titles.edited);
    assert.equal(edited.status, 200);
    await settled(first);
    assert.equal(await visibleTitle(first), titles.edited);
    const editedState = await read();
    assert.equal(editedState.revision, createdState.revision + 1);
    assert.deepEqual(editedState.tasks, [{ ...task, title: titles.edited, events: [editingEvent] }]);
    const editLive = await initialSocket.revision(edited.body.revision);
    const editHistory = await history(task.id);
    assert.deepEqual(editHistory.rows[0].delta, { title: [titles.created, titles.edited], events: [null, null] });
    await fixture.sample('edited');

    const second = await context.newPage();
    const secondSocket = observe(second, routes);
    await second.goto(fixture.origin);
    await second.locator(`[data-a="open:${task.id}"]:visible`).first().click();
    await secondSocket.revision(editedState.revision);
    await Promise.all([editTitle(first, titles.left), editTitle(second, titles.right)]);
    race = raceCandidates(first, second);
    await Promise.all(race.candidates.map(candidate => candidate.page.route(savePath, candidate.route, { times: 1 })));
    await Promise.all([submitTitle(first), submitTitle(second)]);
    const originals = await withDeadline(Promise.all(race.candidates.map(candidate => candidate.ready)), 'two competing saves');
    const parsed = originals.map(request => JSON.parse(request.raw));
    for (const { headers } of originals) {
      assert.equal(headers['x-veritas-user'] === actor, true, 'Browser sends the active actor');
      assert.equal(headers['x-veritas-workspace'] === workspace, true, 'Browser sends the active workspace');
    }
    assert.deepEqual(parsed.map(item => item.revision), [editedState.revision, editedState.revision]);
    assert.deepEqual(parsed.map(titleOf), [titles.left, titles.right]);
    assert.notEqual(parsed[0].mutation, parsed[1].mutation);
    race.release();

    const results = await withDeadline(Promise.all(race.candidates.map(candidate => candidate.forwarded)), 'competing save results');
    assert.deepEqual(results.map(result => result.status).sort(), [200, 409]);
    const accepted = results.findIndex(result => result.status === 200);
    const rejected = 1 - accepted;
    const winner = race.candidates[accepted];
    const loser = race.candidates[rejected];
    const winningTitle = titleOf(parsed[accepted]);
    const losingTitle = titleOf(parsed[rejected]);
    loser.respond(true);
    const comparison = loser.page.locator('dialog .field-value');
    await comparison.first().waitFor();
    const losingDialog = loser.page.locator('dialog[data-save-failure]');
    const observedDraft = await losingDialog.innerText();
    assert.ok(observedDraft.includes(winningTitle) && observedDraft.includes(losingTitle), 'Conflict must show the saved value and unsent draft');
    assert.equal(await losingDialog.getByLabel('Use my title').isVisible(), true);
    const exported = loser.page.waitForEvent('download');
    await losingDialog.getByRole('button', { name: 'Download my copy', exact: true }).click();
    const copy = JSON.parse(await readFile(await (await exported).path(), 'utf8'));
    assert.equal(copy.manifest.format, 'veritas-personal-copy');
    assert.equal(copy.manifest.complete, false);
    assert.deepEqual(copy.content.tasks.map(item => item.title), [losingTitle]);
    const acceptedRevision = results[accepted].body.revision;
    assert.equal(acceptedRevision, editedState.revision + 1);
    const committed = await read();
    assert.deepEqual(committed.tasks, [{ ...task, title: winningTitle, events: [editingEvent, editingEvent] }]);
    const commitLive = await initialSocket.revision(acceptedRevision);
    await fixture.sample('committed');
    const stopped = await fixture.stop('SIGKILL');
    assert.equal(stopped?.signal, 'SIGKILL');
    winner.respond(false);
    await Promise.all(race.candidates.map(candidate => candidate.completed));
    const retry = winner.page.getByRole('button', { name: 'Retry', exact: true });
    await retry.waitFor();
    await fixture.start();
    await fixture.sample('restarted');
    const afterRestart = await read();
    assert.deepEqual(afterRestart, committed);
    const winningSocket = accepted === 0 ? initialSocket : secondSocket;
    const reconnect = await winningSocket.revision(acceptedRevision, 2);
    const historyBeforeReplay = await history(task.id);
    const matched = winner.page.waitForRequest(request => {
      return new URL(request.url()).pathname === '/api/save' && request.method() === 'POST';
    });
    const replay = await saveResponse(winner.page, () => retry.click(), request => titleOf(request) === winningTitle);
    const retryRequest = await matched;
    assert.ok(retryRequest.postData() === originals[accepted].raw, 'Retry sent changed request bytes');
    const retryHeaders = retryRequest.headers();
    assert.equal(retryHeaders['x-veritas-user'] === actor, true, 'Retry preserves the actor');
    assert.equal(retryHeaders['x-veritas-workspace'] === workspace, true, 'Retry preserves the workspace');
    assert.equal(replay.status, 200);
    assert.deepEqual(replay.body, results[accepted].body);
    await settled(winner.page);
    const finalState = await read();
    const finalHistory = await history(task.id);
    assert.deepEqual(finalState, committed);
    assert.deepEqual(finalHistory, historyBeforeReplay);
    assert.equal(finalHistory.rows.length, 3);
    assert.deepEqual(finalHistory.rows[0].delta, { title: [titles.edited, winningTitle], events: [null, null] });
    assert.equal(await losingDialog.getByLabel('Use my title').isVisible(), true);
    assert.ok((await losingDialog.innerText()).includes(losingTitle), 'Unsent draft must survive reconnect');
    await fixture.sample('replayed');
    const reconnectFrames = winningSocket.frames.filter(row => row.connection >= 2);
    assert.deepEqual(reconnectFrames.map(row => row.frame), [reconnect]);
    fixture.metrics.requestsMs = {
      starter: starter.ms, draft: draft.ms, create: created.ms, edit: edited.ms,
      raceWinner: results[accepted].ms, raceLoser: results[rejected].ms, replay: replay.ms,
    };

    // Let another client change an independent field between submission and
    // commit. The unchanged browser must fetch the new base and merge once.
    const page = winner.page;
    const mergedTitle = 'Approve the revised note';
    const due = '2030-06-04';
    const outcomes = [];
    page.on('response', response => {
      if (new URL(response.url()).pathname === '/api/save') outcomes.push(response.status());
    });
    const prior = (await api('state')).body;
    await page.route(savePath, async route => {
      const change = route.request().postDataJSON();
      change.mutation = crypto.randomUUID();
      change.data.tasks = structuredClone(prior.shared.tasks);
      change.data.tasks[0].date = due;
      const other = await api('save', { data: change, headers: {
        'X-Veritas-User': actor, 'X-Veritas-Workspace': workspace,
      } });
      assert.equal(other.status, 200);
      await route.continue();
    }, { times: 1 });
    await editTitle(page, mergedTitle);
    const merged = await saveResponse(page, () => submitTitle(page),
      request => titleOf(request) === mergedTitle && request.data.tasks[0].date === due);
    assert.equal(merged.status, 200);
    await settled(page);
    assert.deepEqual(outcomes, [409, 200]);
    const combined = await read();
    assert.equal(combined.tasks[0].date, due);
    assert.equal(combined.tasks[0].title, mergedTitle);
    assert.equal(combined.revision, committed.revision + 2);

    const panel = page.locator('[data-field-history]');
    async function compare() {
      await page.locator('[data-a=fieldHistory]').click();
      await panel.getByText('Compare title', { exact: true }).first().click();
      await panel.getByText('Restore field', { exact: true }).waitFor();
      const preview = await panel.innerText();
      assert.ok(preview.includes(mergedTitle) && preview.includes(winningTitle));
      assert.ok(await panel.getByText('Cancel', { exact: true }).evaluate(button => button === document.activeElement));
    }
    await compare();
    await page.keyboard.press('Enter');
    await panel.waitFor({ state: 'detached' });
    assert.deepEqual(await read(), combined);
    await compare();
    const restored = page.waitForResponse(reply => new URL(reply.url()).pathname === '/api/restore-field');
    await panel.getByText('Restore field', { exact: true }).click();
    assert.equal((await restored).status(), 200);
    await panel.waitFor({ state: 'detached' });
    const restoredState = await read();
    assert.equal(restoredState.revision, combined.revision + 1);
    assert.equal(restoredState.tasks[0].title, winningTitle);
    assert.equal(restoredState.tasks[0].date, due);
    const restoredHistory = await history(task.id);
    assert.equal(restoredHistory.rows.length, 6);
    assert.deepEqual(restoredHistory.rows[0].delta, { title: [mergedTitle, winningTitle] });

    const receipt = ({ status, body }) => ({ status, body });
    // Either concurrent request can win. Compare both exact title candidates by
    // their observed roles. The raw winner and loser remain in the report.
    const branch = title => title === winningTitle ? 'winning contender' :
      title === losingTitle ? 'losing contender' : title;
    const normalizedState = state => ({ ...state, tasks: state.tasks.map(row => ({ ...row, title: branch(row.title) })) });
    const normalizedHistory = value => ({
      ...value, rows: value.rows.map(row => ({
        ...row, delta: row.delta.title ? { ...row.delta, title: row.delta.title.map(branch) } : row.delta,
      })),
    });
    return {
      contracts: {
        independent: { outcomes, merged: receipt(merged), combined: normalizedState(combined),
          cancelledWithoutChange: true, restored: normalizedState(restoredState), history: normalizedHistory(restoredHistory) },
        setup: { status: setup.status, issuedActor: true },
        initial: { status: initial.status, revision: initial.body.revision, version: initial.body.version,
          shared: initial.body.shared, live: connection },
        starter: { ...receipt(starter), live: starterLive },
        draft: { ...receipt(draft), ownerTitle: draftState.body.prefs.taskDraft.title, sharedTasks: draftState.body.shared.tasks.length },
        created: { ...receipt(created), title: createdTitle, ownerDraftCleared: !Object.hasOwn(savedState.body.prefs, 'taskDraft'), state: createdState, live: createLive, history: createHistory },
        edited: { ...receipt(edited), title: titles.edited, state: editedState, live: editLive, history: editHistory },
        race: { accepted: receipt(results[accepted]), rejected: receipt(results[rejected]),
          commit: normalizedState(committed), live: commitLive,
          draftCopy: { format: copy.manifest.format, complete: copy.manifest.complete, title: branch(copy.content.tasks[0].title) } },
        restart: { signal: stopped.signal, state: normalizedState(afterRestart), live: reconnect },
        replay: { ...receipt(replay), exactBody: true, state: normalizedState(finalState), history: normalizedHistory(finalHistory),
          draftRecoverable: true, reconnectFrames: reconnectFrames.map(row => row.frame) },
      },
      setupRecoveryIssued: !!setup.body.recovery,
      observedTitles: { winner: winningTitle, loser: losingTitle },
      browserRoutes: [...routes].sort(),
      metrics: { ...fixture.metrics, elapsedMs: milliseconds(started) },
    };
  } finally {
    if (race) {
      race.release();
      for (const candidate of race.candidates) candidate.respond(false);
    }
    try {
      await context.close();
    } finally {
      await fixture.stop();
    }
  }
}

async function main() {
  const [output, binary, ...extra] = process.argv.slice(2);
  assert.ok(output && !extra.length && (!binary || isAbsolute(binary)),
    'Usage: node scripts/rust-reference/task-edit.mjs OUTPUT [ABSOLUTE_VK]');
  const root = await mkdtemp(join(tmpdir(), 'veritas-task-edit-'));
  let browser;
  try {
    browser = await chromium.launch({ channel: 'chrome', args: ['--disable-background-networking'] });
    const referencePath = join(root, 'reference');
    await mkdir(referencePath);
    const reference = await capture(browser, referencePath);
    let native;
    if (binary) {
      const nativePath = join(root, 'native');
      await mkdir(nativePath);
      native = await capture(browser, nativePath, binary);
    }
    await writeFile(output, JSON.stringify({ reference, ...(native ? { native } : {}) }, null, 2) + '\n', { flag: 'wx' });
    if (native) {
      // Rust refusals also carry a stable code and say whether a retry can help.
      const { code, retryable, ...body } = native.contracts.race.rejected.body;
      assert.deepEqual({ code, retryable }, { code: 'stale_revision', retryable: false });
      native.contracts.race.rejected.body = body;
    }
    if (native) assert.deepEqual(native.contracts, reference.contracts, 'Native task contract differs from the Node reference');
    console.log(binary ? 'RS02–03 Chrome task contracts matched' : 'RS02–03 Chrome reference captured');
  } finally {
    await browser?.close();
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  }
}

await main();
