// Native Chat review fixtures. All work uses isolated boards and inert peers.
import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, X509Certificate } from 'node:crypto';
import { once } from 'node:events';
import { createServer as httpServer, request } from 'node:http';
import { createServer as httpsServer } from 'node:https';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { chromium } from '../../standalone/node_modules/playwright/index.mjs';
import { credentials, launch, readPrivateFixture, signup, start, synced } from '../../standalone/test/support.js';
import { fixture as codingFixture } from '../../mac/runner/fixture.mjs';
import { execute as macExecute } from '../../mac/runner/run.mjs';

process.env.VERITAS_TEST_NATIVE ??= fileURLToPath(new URL('../../target/debug/vk', import.meta.url));

test('linked task Chat previews and runs only its approved local Library action', async (t) => {
  const host = await start();
  t.after(() => host.close());
  const browser = await launch();
  t.after(() => browser.close());
  const context = await browser.newContext();
  const page = await context.newPage();
  await signup(page, host.url);
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  const sent = [];
  page.on('request', (request) => {
    if (!request.url().endsWith('/api/connections/owner') || request.method() !== 'POST') return;
    const data = request.postDataJSON();
    if (['previewWorker', 'runWorker'].includes(data.command)) sent.push(data);
  });
  const snapshot = await page.evaluate(() => {
    db.projects.push('Other project');
    const localTask = {
      id: 1, p: 0, s: 1, owner: 0, reviewer: -1, type: 0, bin: '', checks: [],
      events: [], date: '', minutes: 0, output: '', title: 'Release checklist task',
      desc: 'Private task context must stay on the board.',
    };
    db.tasks.push(localTask);
    const catalog = toolsCatalog();
    db.actions = [...catalog, {
      name: 'Check release list', usage: 'Find unchecked steps', effect: 'Read only',
      approval: 'Ask before each use', runner: 'checklist.open', inputs: 'Pasted checklist',
      output: 'Open items', limits: 'Read pasted text only', failure: 'Ask for confirmation',
    }];
    commit();
    return { project: db.projects[0], other: db.projects[1], slot: db.actions.length - 1 };
  });
  await synced(page);
  const grants = await page.evaluate(async ({ project, other, slot }) => {
    const call = (command, values = {}) => api('connections/owner', { version: 1, workspace: session.workspace, command, ...values });
    const add = async (project, label, match) => {
      const { grantId } = await call('addWorker', { worker: 'Open items', project, label,
        ...(match ? { libraryAction: slot } : {}),
      });
      await call('resume', { grantId });
      return grantId;
    };
    return [
      await add(0, project, true), await add(1, other, true), await add(0, project, false),
    ];
  }, snapshot);

  const actionButton = page.getByRole('button', { name: 'Run Library action', exact: true });
  const pick = page.getByRole('button', { name: 'Check release list · Open items', exact: true });
  const call = (command, input) => page.evaluate(
    ({ command, input }) => api('connections/owner', { version: 1, workspace: session.workspace, command, ...input }),
    { command, input },
  );
  const receipts = () => call('requests', { grantId: grants[0] });
  const openChatWork = async () => {
    await page.evaluate(() => { closeChat(); openTask(1); openChat(); });
    await actionButton.click();
    await pick.waitFor();
    assert.equal(await pick.count(), 1, 'Different projects and unbound grants stay out of the picker');
    await pick.click();
    await page.getByLabel('Checklist', { exact: true }).waitFor();
  };
  await page.locator('.chat-launch').click();
  assert.equal(await actionButton.count(), 0, 'An unlinked conversation has no task action');
  await openChatWork();
  const checklist = page.getByLabel('Checklist', { exact: true });
  await checklist.fill('- [ ] Cancel this preview');
  await page.getByRole('button', { name: 'Preview checklist', exact: true }).click();
  await page.getByRole('button', { name: 'Edit checklist', exact: true }).click();
  assert.equal(sent.filter((request) => request.command === 'runWorker').length, 0);
  assert.equal((await receipts()).rows?.length ?? (await receipts()).entries?.length, 0);

  const work = '- [x] Finish setup\n- [ ] Check logs';
  await checklist.fill(work);
  await page.getByRole('button', { name: 'Preview checklist', exact: true }).click();
  await page.getByText('Check release list · Open items · Version 1', { exact: false }).waitFor();
  const finished = page.waitForResponse((response) => response.url().endsWith('/api/connections/owner')
    && response.request().postDataJSON()?.command === 'runWorker');
  await page.getByRole('button', { name: 'Run checklist', exact: true }).click();
  const result = await (await finished).json();
  assert.equal(result.job.status, 'succeeded');
  assert.equal(result.output, '- [ ] Check logs');
  await page.getByText('Receipt ' + result.job.id + ' · succeeded', { exact: true }).waitFor();
  const run = sent.filter((request) => request.command === 'runWorker');
  assert.equal(run.length, 1);
  assert.deepEqual(run[0].input, { action: 'checklist.open', text: work });
  assert.equal(run[0].grantId, grants[0]);
  assert.doesNotMatch(JSON.stringify(sent), /Private task context|Release checklist task/);
  assert.equal(await page.evaluate(() => task().output), '');
  const replay = await call('runWorker', { grantId: run[0].grantId, id: run[0].id, input: run[0].input });
  assert.deepEqual(replay, { job: result.job });

  await page.reload();
  await page.waitForSelector('header');
  await synced(page);
  const saved = await receipts();
  assert.match(JSON.stringify(saved), new RegExp(result.job.id));
  assert.doesNotMatch(JSON.stringify(saved), /Check logs|Finish setup/);
  for (const grantId of grants.slice(1)) {
    const rows = await call('requests', { grantId });
    assert.deepEqual(rows.rows ?? rows.entries, []);
  }
  await openChatWork();
  await checklist.fill('- [ ] Proposed after first receipt');
  await page.getByRole('button', { name: 'Preview checklist', exact: true }).click();
  const runButton = page.getByRole('button', { name: 'Run checklist', exact: true });
  await runButton.waitFor();

  const other = await context.newPage();
  await other.goto(host.url);
  await other.waitForSelector('header');
  await other.evaluate((slot) => {
    db.removedActions = [...(db.removedActions || []), slot];
    commit();
  }, snapshot.slot);
  await synced(other);
  const before = sent.filter((request) => request.command === 'runWorker').length;
  await runButton.click();
  await page.getByText('The task or Library action changed. Reopen the current task to continue.', { exact: true }).waitFor();
  assert.equal(sent.filter((request) => request.command === 'runWorker').length, before);

  assert.deepEqual(errors, []);
});

test('a competing title edit blocks Chat confirmation', async (t) => {
  const host = await start();
  t.after(() => host.close());
  const browser = await launch();
  t.after(() => browser.close());
  const scope = await browser.newContext();
  const page = await scope.newPage();
  await signup(page, host.url);
  await page.evaluate(() => {
    db.tasks.push({
      id: 1, p: 0, s: 1, owner: 0, reviewer: -1, type: 0, bin: '', checks: [],
      events: [], date: '', minutes: 0, output: '', title: 'Original title', desc: '',
    });
    commit();
    openTask(1);
  });
  await synced(page);
  await page.locator('.chat-launch').click();
  await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Rename this task to Proposed Chat title');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await synced(page);
  await page.getByRole('button', { name: 'Review title change', exact: true }).click();
  const other = await scope.newPage();
  await other.goto(host.url);
  await other.waitForSelector('header');
  await synced(other);
  await other.evaluate(() => {
    db.tasks[0].title = 'Competing title';
    commit();
  });
  await synced(other);
  await page.getByRole('button', { name: 'Apply title change', exact: true }).click();
  await page.getByText('The task title changed. Ask again.', { exact: true }).waitFor();
  await other.reload();
  await other.waitForFunction(() => typeof db !== 'undefined' && db.tasks[0]?.title === 'Competing title');
});

async function startManagedHost(t, data, settings) {
  const child = spawn(process.env.VERITAS_TEST_NATIVE, ['serve', '--task-preview', '--port', '0', '--data', data], {
    env: { PATH: '', ...settings }, stdio: ['ignore', 'pipe', 'inherit'],
  });
  const closed = once(child, 'close');
  closed.catch(() => {});
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await closed;
  });
  const lines = createInterface({ input: child.stdout });
  try {
    const [line] = await once(lines, 'line', { signal: AbortSignal.timeout(5000) });
    const listener = /^VERITAS listening at (http:\/\/127\.0\.0\.1:[1-9][0-9]*)$/.exec(line);
    assert.ok(listener, 'Expected native loopback startup');
    return { url: listener[1] };
  } finally {
    lines.close();
    child.stdout.resume();
  }
}

async function privateChrome(t, dir, domain, upstream) {
  const key = join(dir, 'fixture.key');
  const cert = join(dir, 'fixture.pem');
  execFileSync('/usr/bin/openssl', [
    'req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', key, '-out', cert,
    '-days', '1', '-subj', '/CN=' + domain,
  ], { stdio: 'pipe', timeout: 10_000 });
  const tls = { key: await readFile(key), cert: await readFile(cert) };
  const pin = createHash('sha256').update(new X509Certificate(tls.cert).publicKey.export({
    type: 'spki', format: 'der',
  })).digest('base64');
  const forward = (req, onError) => request(upstream + req.url, {
    method: req.method, headers: { ...req.headers, 'x-forwarded-proto': 'https' },
  }).on('error', onError);
  const proxy = httpsServer(tls, (req, res) => {
    const exchange = forward(req, () => res.destroy());
    exchange.on('response', (reply) => {
      res.writeHead(reply.statusCode, reply.headers);
      reply.pipe(res);
    });
    req.pipe(exchange);
  });
  const sockets = new Set();
  proxy.on('connection', (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });
  proxy.on('upgrade', (req, incoming, head) => {
    const exchange = forward(req, () => incoming.destroy());
    exchange.on('upgrade', (reply, outgoing, data) => {
      incoming.write('HTTP/1.1 101 Switching Protocols\r\n' +
        Object.entries(reply.headers).map(([key, value]) => key + ': ' + value + '\r\n').join('') + '\r\n');
      incoming.write(data);
      outgoing.write(head);
      incoming.on('error', () => outgoing.destroy()).pipe(outgoing);
      outgoing.on('error', () => incoming.destroy()).pipe(incoming);
    });
    exchange.on('response', (reply) => { reply.resume(); incoming.destroy(); });
    exchange.end();
  });
  proxy.listen(0, '127.0.0.1');
  await once(proxy, 'listening');
  t.after(() => {
    for (const socket of sockets) socket.destroy();
    proxy.close();
  });
  const browser = await chromium.launch({
    channel: process.env.TEST_BROWSER || 'chrome',
    args: [
      '--disable-gpu', '--no-proxy-server', '--ignore-certificate-errors-spki-list=' + pin,
      '--host-resolver-rules=MAP ' + domain + ' 127.0.0.1:' + proxy.address().port + ', MAP * ~NOTFOUND',
    ],
  });
  t.after(() => browser.close());
  return browser;
}

test('managed model Chat preserves separate review, failed work and cancellation', async (t) => {
  const directory = await mkdtemp(join(tmpdir(), 'vk-chat-team-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const data = join(directory, 'board');
  const domain = 'chat-work.fixture.ts.net';
  const url = 'https://' + domain;
  const invitee = { username: 'fixture-member', name: 'Fixture Member', password: 'Fictional workspace phrase 27' };
  const received = [];
  let closed = false;
  const model = httpServer(async (req, res) => {
    let input = '';
    for await (const chunk of req) input += chunk;
    const body = JSON.parse(input);
    const expected = body.messages.at(-1).content;
    received.push(body);
    if (expected === 'Pause this fictional run') {
      res.on('close', () => { closed = true; });
      return;
    }
    if (expected === 'Fail this fictional run') {
      res.writeHead(502).end();
      return;
    }
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ choices: [{ message: { content: 'Verified fictional venue checklist.' } }] }));
  }).listen(0, '127.0.0.1');
  await once(model, 'listening');
  t.after(() => { model.closeAllConnections(); model.close(); });
  const operator = (command, args) => JSON.parse(execFileSync(process.env.VERITAS_TEST_NATIVE, [command, ...args], {
    env: { PATH: '' }, encoding: 'utf8', timeout: 10_000,
  }));
  const inputs = [data, domain, 'Fixture workspace', credentials.username];
  const planned = operator('plan-team', inputs);
  const enrollment = operator('enroll-team', [...inputs, planned.workspace]);
  const host = await startManagedHost(t, data, {
    VERITAS_TEAM_HOST: domain, VERITAS_NATIVE_LOOPBACK_CHAT: '1',
    VERITAS_TEAM_MODEL_URL: 'http://127.0.0.1:' + model.address().port + '/chat',
    VERITAS_TEAM_MODEL_NAME: 'fixture-primary', VERITAS_TEAM_MODEL_EXTRA_MODELS: 'fixture-review',
    VERITAS_TEAM_MODEL_MONTHLY_REQUESTS: '4',
  });
  const browser = await privateChrome(t, directory, domain, host.url);
  const owner = await browser.newPage({ viewport: { width: 1440, height: 850 } });
  const member = await browser.newPage({ viewport: { width: 320, height: 850 }, colorScheme: 'dark' });
  const unauthenticated = async (page, action, data) => page.evaluate(async ({ action, data }) => {
    const r = await fetch('/api/' + action, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data),
    });
    return r.status;
  }, { action, data });
  for (const page of [owner, member]) {
    page.setDefaultTimeout(8000);
    await page.goto(url);
  }
  const activation = readPrivateFixture(enrollment.keyFile).trim();
  assert.equal(await unauthenticated(owner, 'recover', { ...credentials, code: activation }), 200);
  await owner.reload();
  await owner.waitForSelector('header');
  await synced(owner);
  const invitation = await owner.evaluate((invitee) => api('invite', {
    label: invitee.name, username: invitee.username, role: 'member', verified: true,
  }), invitee);
  assert.equal(await unauthenticated(member, 'join', { ...invitee, code: invitation.code }), 200);
  assert.equal(await unauthenticated(member, 'login', invitee), 200);
  await member.reload();
  await member.waitForSelector('header');
  await synced(member);
  const memberId = await member.evaluate(() => db.accounts[me].id);
  await owner.reload();
  await owner.waitForSelector('header');
  await owner.evaluate((actor) => {
    db.tasks.push({
      id: 1, p: 0, s: 1, type: 0, bin: '', title: 'Review venue plan',
      desc: 'Private task path /Users/sample/private', checks: [], events: [], date: '', minutes: 0,
      output: '', owner: db.accounts.findIndex((account) => account.id === actor), reviewer: me,
    });
    commit();
  }, memberId);
  await synced(owner);

  const call = (page, body) => page.evaluate((body) => api('chat/workspace-models', body), body);
  const settings = await owner.evaluate(() => session.workspaceChatSettings);
  const approval = { revision: settings.revision, models: ['fixture-review'] };
  const denied = await member.evaluate(async (body) => {
    try {
      await api('chat/workspace-models', body);
      return null;
    } catch (error) {
      return { status: error.status, message: error.message };
    }
  }, approval);
  assert.deepEqual(denied, { status: 403, message: 'Workspace administrator required.' });
  assert.deepEqual(await owner.evaluate(async () => (await api('state')).workspaceChatSettings), settings);
  await call(owner, approval);
  await member.reload();
  await member.waitForSelector('header');
  await member.evaluate(() => openTask(1));
  await member.locator('.chat-launch').click();
  assert.equal(await member.getByRole('button', { name: 'Run Library action', exact: true }).count(), 0);
  assert.equal(await member.getByRole('button', { name: 'Assign coding work', exact: true }).count(), 0);
  const picker = member.getByRole('combobox', { name: 'Agent', exact: true });
  assert.deepEqual(await picker.locator('option').evaluateAll((items) => items.map((item) => item.value)),
    ['', 'Workspace model:fixture-review']);
  await picker.selectOption('Workspace model:fixture-review');

  const send = async (text) => {
    const message = member.getByRole('textbox', { name: 'Message', exact: true });
    await message.fill(text);
    const preview = member.locator('.cloud-preview');
    if ((await preview.getAttribute('open')) === null) await preview.locator('summary').click();
    await preview.locator('pre').filter({ hasText: text }).waitFor();
    assert.match(await preview.innerText(), /workspace account/i);
    assert.doesNotMatch(await preview.innerText(), /\/Users\/sample\/private/);
    await message.press('Enter');
  };
  assert.equal(received.length, 0);
  await send('Fail this fictional run');
  await member.locator('.turn-status').filter({ hasText: /unavailable|request failed/i }).waitFor();
  assert.equal(await member.getByRole('button', { name: 'Review as work product', exact: true }).count(), 0);
  await send('Pause this fictional run');
  const cancel = member.locator('[data-a="cancelTurn"]');
  await cancel.waitFor();
  const wait = async () => {
    for (let i = 0; i < 100 && received.length < 2; i++) await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(received.length, 2);
  };
  await wait();
  await cancel.click();
  await member.getByText('Request cancelled.', { exact: true }).waitFor();
  for (let i = 0; i < 100 && !closed; i++) await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(closed, true);
  await send('Check this fictional plan');
  const review = member.getByRole('button', { name: 'Review as work product', exact: true });
  await review.click();
  const output = member.locator('form[data-form="output"]');
  assert.match(await output.locator('textarea').inputValue(), /Verified fictional venue checklist\.[\s\S]*Chat attempt /);
  assert.equal(await member.evaluate(() => task().output), '');
  assert.equal(received.length, 3);
  assert.ok(received.every((body) => body.model === 'fixture-review'));
  await output.getByRole('button', { name: 'Save', exact: true }).click();
  await synced(member);
  await member.getByRole('button', { name: 'Results', exact: true }).click();
  await member.getByRole('button', { name: 'Send to review', exact: true }).click();
  await synced(member);
  assert.equal(await member.getByRole('button', { name: 'Approve and complete', exact: true }).count(), 0);
  await owner.reload();
  await owner.waitForSelector('header');
  await owner.evaluate(() => openTask(1));
  await owner.getByRole('button', { name: 'Results', exact: true }).click();
  await owner.getByRole('button', { name: 'Approve and complete', exact: true }).click();
  await owner.locator('form[data-form="approve"]').getByRole('button', { name: 'Approve', exact: true }).click();
  await synced(owner);
  await member.reload();
  await member.waitForFunction(() => typeof db !== 'undefined' && db.tasks[0]?.decision === 'Approved');
  assert.match(await member.evaluate(() => db.tasks[0].output), /Verified fictional venue checklist\./);
});

test('personal Chat hands off a confirmed assignment to the inert Mac runner and Rust verifier', async (t) => {
  const fixture = codingFixture();
  t.after(() => rm(fixture.repository, { recursive: true, force: true }));
  const git = (...args) => execFileSync('/usr/bin/git', args, {
    cwd: fixture.repository, env: { PATH: '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    encoding: 'utf8', timeout: 10_000,
  }).trim();
  const revision = git('rev-parse', 'HEAD');
  const host = await start();
  t.after(() => host.close());
  const browser = await launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const scratch = join(host.dir, 'coding-fixture');
  let identity;
  let count = 0;
  let evidence;
  await page.exposeFunction('fixtureCodingAction', async (input) => {
    assert.equal(++count, 1);
    assert.equal(input.action, 'run');
    assert.equal(input.profile, 'codex-sdk');
    assert.equal(input.title, fixture.title);
    assert.equal(input.description, fixture.description);
    const assignment = {
      ...identity, attempt: input.attempt, profile: input.profile, verification: 'diff-check',
      title: input.title, description: input.description, expectedRevision: revision,
      repository: fixture.repository, allowedPaths: ['price.cjs'],
    };
    const run = (args, data) => JSON.parse(execFileSync(process.env.VERITAS_TEST_NATIVE, ['worker', 'coding', ...args], {
      input: JSON.stringify(data), env: { PATH: '' }, timeout: 15_000, encoding: 'utf8',
    }));
    const review = run(['preflight'], assignment);
    run(['authorize', scratch], { assignment, review });
    const result = await macExecute({
      ...fixture, attempt: input.attempt, profile: input.profile, expectedRevision: revision,
    }, () => {}, AbortSignal.timeout(10_000), async ({ cwd }) => {
      assert.notEqual(cwd, fixture.repository);
      await writeFile(join(cwd, 'price.cjs'), 'module.exports = (price, quantity) => price * quantity;\n');
    });
    evidence = run(['run-mac', scratch, input.attempt], { result });
    assert.equal(evidence.outcome, 'verified');
    assert.equal(evidence.macCheck.exit, 0);
    assert.equal(git('status', '--porcelain'), '');
    return result;
  });
  await page.addInitScript(() => {
    window.webkit = { messageHandlers: { codingTask: {
      async postMessage(input) {
        if (input.action !== 'run' || !beginCodingReview(input.attempt)) throw Error('Review unavailable.');
        const accepted = await new Promise((resolve) =>
          document.addEventListener('fixture-coding-review', (event) => resolve(event.detail), { once: true }));
        if (!accepted || !finishCodingReview(input.attempt)) throw Error('Assignment was cancelled.');
        return window.fixtureCodingAction(input);
      },
    } } };
  });
  await page.goto(host.url + '/?personal');
  await page.waitForSelector('header');
  await synced(page);
  identity = await page.evaluate(({ title, description }) => {
    db.tasks.push({
      id: 1, p: 0, title, desc: description, s: 1, owner: 0, reviewer: -1, type: 0, bin: '',
      checks: [], events: [], date: '', minutes: 0, output: '',
    });
    commit();
    openTask(1);
    return { workspace: session.workspace, actor: db.accounts[me].id, task: 1 };
  }, fixture);
  await synced(page);
  await page.locator('.chat-launch').click();
  await page.getByRole('button', { name: 'Assign coding work', exact: true }).click();
  await page.locator('#coding-provider').selectOption('codex-sdk');
  await page.getByRole('button', { name: 'Choose repository…', exact: true }).click();
  await page.waitForFunction(() => codingJob?.reviewing);
  assert.equal(count, 0, 'Coding requires a separate confirmation before dispatch');
  assert.equal(await page.evaluate(() => db.tasks[0].output), '');
  await page.evaluate(() => document.dispatchEvent(new CustomEvent('fixture-coding-review', { detail: true })));
  await page.waitForFunction(() => db.tasks[0].sources?.some((file) => file.name.endsWith('.patch')));
  await synced(page);
  await page.reload();
  await page.waitForFunction(() => typeof db !== 'undefined' && db.tasks[0]?.sources?.length === 2);
  const result = await page.evaluate(() => db.tasks[0]);
  const patch = result.sources.find(({ name }) => name.endsWith('.patch'));
  assert.equal(Buffer.from(patch.bytes, 'base64').toString(), evidence.diff);
  assert.match(result.output, /node --test · exit 0/);
  assert.match(evidence.macCheck.log, /multiple units/);
  await page.evaluate(() => openTask(1));
  await page.getByRole('button', { name: 'Results', exact: true }).click();
  await page.getByRole('button', { name: 'Send to review', exact: true }).click();
  await synced(page);
  await page.getByRole('button', { name: 'Approve and complete', exact: true }).click();
  const reviewForm = page.locator('form[data-form="approve"]');
  await reviewForm.locator('textarea').fill('Reviewed the isolated patch and original test results.');
  await reviewForm.getByRole('button', { name: 'Approve', exact: true }).click();
  await synced(page);
  await page.reload();
  await page.waitForFunction(() => typeof db !== 'undefined' && db.tasks[0]?.decision === 'Approved');
  assert.equal(await page.evaluate(() => db.tasks[0].events.findLast((event) => event[3] === 'decision')[4].output), result.output);
  assert.equal(git('rev-parse', 'HEAD'), revision);
  assert.equal(git('status', '--porcelain'), '');
});

test('native local Chat reviews a task before saving and sends once', async (t) => {
  const calls = [];
  const peer = httpServer(async (req, res) => {
    const data = [];
    for await (const chunk of req) data.push(chunk);
    calls.push(JSON.parse(Buffer.concat(data)).messages.at(-1).content);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: 'Local reviewed reply' } }] }));
  }).listen(0, '127.0.0.1');
  await once(peer, 'listening');
  t.after(() => peer.close());
  const browser = await launch();
  t.after(() => browser.close());
  for (const width of [1280, 390]) {
    const host = await start({
      VERITAS_NATIVE_LOOPBACK_CHAT: '1',
      VERITAS_HARNESS_URL: 'http://127.0.0.1:' + peer.address().port + '/v1/chat/completions',
    });
    t.after(() => host.close());
    const page = await browser.newPage({ viewport: { width, height: 850 } });
    page.setDefaultTimeout(8000);
    await signup(page, host.url);
    await page.evaluate(() => {
      db.tasks.push({ id: 1, p: 0, s: 1, owner: 0, reviewer: -1, type: 0, bin: '', checks: [],
        events: [], date: '', minutes: 0, output: '', title: 'Task for local review' });
      commit();
    });
    await synced(page);
    await page.evaluate(() => { openTask(1); openChat(); });
    await page.locator('.agent-choice').selectOption('My harness');
    const input = page.getByRole('textbox', { name: 'Message', exact: true });
    const sent = calls.length;
    const message = 'Review task at ' + width;
    await input.fill(message);
    await input.press('Enter');
    await page.locator('.cloud-preview[open] pre').filter({ hasText: message }).waitFor();
    assert.equal(calls.length, sent);
    assert.equal(await page.evaluate(() => db.chats.some((chat) => chat.pending)), false);
    assert.equal(await input.inputValue(), message);
    assert.equal(await input.evaluate((field) => field === document.activeElement), true);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await input.press('Enter');
    await page.locator('.chat-log').filter({ hasText: 'Local reviewed reply' }).waitFor();
    assert.equal(calls.length, sent + 1);
    assert.equal(calls.at(-1), message);
    await page.close();
  }
});
