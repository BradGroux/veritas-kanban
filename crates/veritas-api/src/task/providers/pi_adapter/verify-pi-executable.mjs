import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { appendFile, mkdtemp, mkdir, readFile, readdir, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';

assert.equal(process.platform, 'darwin', 'The executable adapter requires macOS isolation.');
const binary = resolve(process.argv[2] ?? fileURLToPath(new URL('../../../../../../target/debug/vk', import.meta.url)));
const browserCheck = process.argv[3] === '--browser';
assert.ok(process.argv.length <= 4 && (process.argv[3] === undefined || browserCheck));
const source = fileURLToPath(new URL('./inert-peer.rs', import.meta.url));
const root = await realpath(await mkdtemp(join(tmpdir(), 'vk-pi-executable-')));
const data = join(root, 'workspace');
const scratch = join(root, 'scratch');
const executable = join(root, 'inert-pi');
const canary = join(root, 'host-canary');
const children = new Set();
const identity = {};

async function start(pin, model = 'fixture-native-pi', runtime = executable, worktree = null) {
  const child = spawn(binary, ['serve', '--task-preview', '--data', data, '--port', '0'], {
    env: {
      PATH: '/usr/bin:/bin',
      TMPDIR: scratch,
      VK_PI_AMBIENT_MARKER: 'This fictional marker must not reach the peer.',
      VERITAS_NATIVE_PI: '1',
      VERITAS_NATIVE_PI_EXECUTABLE: runtime,
      VERITAS_NATIVE_PI_SHA256: pin,
      VERITAS_NATIVE_PI_MODEL: model,
      ...(worktree ? {
        VERITAS_NATIVE_PI_WORKTREE: worktree.path,
        VERITAS_NATIVE_PI_REVISION: worktree.revision,
      } : {}),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.add(child);
  let out = '';
  let errors = '';
  child.stdout.on('data', (chunk) => { out += chunk; });
  child.stderr.on('data', (chunk) => { errors += chunk; });
  const closed = new Promise((done) => child.once('close', () => {
    children.delete(child);
    done();
  }));
  let url;
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline && !(url = /VERITAS listening at (http:\/\/127\.0\.0\.1:\d+)/.exec(out)?.[1])) {
    assert.equal(child.exitCode, null, errors);
    await pause(20);
  }
  assert.ok(url, 'Expected an isolated local listener');
  return {
    url,
    async call(action, body, expected = 200, who = identity) {
      const response = await fetch(url + '/api/' + action, {
        method: body ? 'POST' : 'GET',
        signal: AbortSignal.timeout(8000),
        headers: {
          ...(body ? { origin: url, 'content-type': 'application/json' } : {}),
          ...(who.cookie ? { cookie: who.cookie, 'x-veritas-user': who.actor } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      const reply = await response.json();
      assert.equal(response.status, expected, action + ': ' + (reply.error ?? ''));
      return { reply, cookie: response.headers.get('set-cookie')?.split(';', 1)[0] };
    },
    async stop(signal = 'SIGTERM') {
      child.kill(signal);
      await closed;
    },
  };
}

async function workingDirectories() {
  const root = join(data, '.pi-runtime');
  const owners = (await readdir(root, { withFileTypes: true })).filter(
    entry => entry.isDirectory() && entry.name.startsWith('host-'));
  return (await Promise.all(owners.map(owner => readdir(join(root, owner.name)))))
    .flat().filter(name => name.startsWith('vk-pi-'));
}

async function settle(server, reference, allow) {
  for (let n = 0; n < 160; n++) {
    const { reply } = await server.call('agent/status', reference);
    if (allow(reply)) return reply;
    await pause(25);
  }
  assert.fail('Expected a bounded transition');
}

async function request(server, thread, mode) {
  const { reply } = await server.call('agent/controls', { action: 'preview', engine: 'Pi' });
  assert.equal(reply.synthetic, false);
  return {
    task: 7,
    threadId: thread,
    requestId: randomUUID(),
    engine: 'Pi',
    mode: 'start',
    messages: [{ role: 'user', content: 'Fictional reviewed Pi prompt ' + mode }],
    previewRevision: reply.revision,
    providerRevision: reply.providerRevision,
  };
}

async function launch(server, payload) {
  const { reply } = await server.call('agent/launch', payload);
  assert.equal(reply.synthetic, false);
  assert.equal(reply.task, 7);
  return {
    requestId: payload.requestId,
    threadId: payload.threadId,
    queueId: reply.queueId,
    attemptId: reply.attemptId,
  };
}

async function checkBrowser(server) {
  const { chromium } = createRequire(new URL('../../../../../../standalone/package.json', import.meta.url))('playwright');
  const browser = await chromium.launch({ channel: 'chrome', args: ['--disable-background-networking'] });
  try {
    for (const [width, colorScheme] of [[390, 'dark'], [1280, 'light']]) {
      const context = await browser.newContext({ viewport: { width, height: 850 }, colorScheme });
      const split = identity.cookie.indexOf('=');
      await context.addCookies([{ name: identity.cookie.slice(0, split), value: identity.cookie.slice(split + 1), url: server.url }]);
      const outside = [];
      await context.route('**/*', route => {
        const url = new URL(route.request().url());
        if (url.origin === server.url && url.pathname !== '/api/agent/launch') return route.continue();
        outside.push(url.pathname);
        return route.abort();
      });
      const page = await context.newPage();
      page.setDefaultTimeout(5000);
      await page.goto(server.url);
      await page.waitForSelector('header');
      await page.evaluate(dark => { if (isDark(db) !== dark) action('theme'); }, colorScheme === 'dark');
      await page.waitForFunction(() => !saving && !queued && !failed);
      await page.locator(colorScheme === 'dark' ? 'body.dark' : 'body:not(.dark)').waitFor();
      const before = await page.evaluate(() => db.defaultAgent ?? null);
      await page.evaluate(() => { go('settings'); action('directory:agents'); });
      const probe = page.getByRole('button', { name: 'Check Pi', exact: true });
      await probe.press('Enter');
      const panel = page.locator('vk-pi');
      await panel.getByText('Read-only review', { exact: true }).waitFor();
      await panel.getByText('local / fixture-native-pi', { exact: true }).waitFor();
      assert.equal(await page.evaluate(() => db.defaultAgent ?? null), before);
      assert.ok(await panel.evaluate(element => element.scrollWidth <= element.clientWidth + 2));
      await page.evaluate(() => { openTask(7); switchSection('Run'); });
      await page.getByText(/Tools and checkout access are disabled/).waitFor();
      await page.getByRole('button', { name: 'Ask in chat', exact: true }).press('Enter');
      await page.getByRole('combobox', { name: 'Agent', exact: true }).selectOption('Pi');
      await page.getByRole('textbox', { name: 'Message', exact: true }).fill('Fictional preview only');
      await page.getByRole('button', { name: 'Send', exact: true }).press('Enter');
      await page.locator('.cloud-preview pre').filter({ hasText: 'Fictional preview only' }).waitFor();
      assert.deepEqual(outside, []);
      await context.close();
    }
  } finally {
    await browser.close();
  }
}

function compile(path, version = '1.12.0') {
  execFileSync(process.env.RUSTC ?? 'rustc', [
    '--edition', '2024', '-C', 'codegen-units=1', source, '-o', path,
  ], { env: { ...process.env, VK_PI_FIXTURE_CANARY: canary, VK_PI_FIXTURE_VERSION: version }, timeout: 60000 });
}

function git(path, ...args) {
  return execFileSync('/usr/bin/git', [
    '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'core.hooksPath=/dev/null', '-C', path, ...args,
  ], {
    env: { PATH: '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
    encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
}

async function checkWorktree(pin, thread) {
  const main = join(root, 'main-checkout');
  const path = join(root, 'review-checkout');
  await mkdir(main);
  git(main, 'init', '--quiet');
  const context = 'Fictional checked-out result';
  await writeFile(join(main, 'approved-context'), context);
  await symlink(canary, join(main, 'outside-link'));
  await writeFile(join(main, '.gitignore'), '.agents/\n');
  git(main, 'add', '.');
  git(main, 'commit', '--quiet', '--no-gpg-sign', '-m', 'Fixture');
  const revision = git(main, 'rev-parse', 'HEAD');
  git(main, 'worktree', 'add', '--quiet', '--detach', path, revision);
  await mkdir(join(path, '.agents', 'skills'), { recursive: true });
  const startReviewHost = () => start(pin, 'fixture-native-pi', executable, { path, revision });
  let server = await startReviewHost();
  try {
    assert.equal((await server.call('pi/check', {})).reply.enabled, true);
    const consent = (await server.call('agent/controls', { action: 'preview', engine: 'Pi' })).reply;
    assert.match(consent.instructions, /read the host-approved worktree/);
    assert.match(consent.instructions, /Checkout writes and tools are disabled/);
    assert.ok(!JSON.stringify(consent).includes(path));
    assert.ok(!JSON.stringify(consent).includes(revision));
    const reviewed = await launch(server, await request(server, thread, 'worktree-read-only'));
    const result = await settle(server, reviewed, ({ status }) => status !== 'running');
    assert.equal(result.status, 'completed');
    assert.equal(result.reply, 'Inert Pi review reply.');
    assert.equal(await readFile(join(path, 'approved-context'), 'utf8'), context);
    assert.equal(await readFile(canary, 'utf8'), 'Disposable fixture marker only.');
    assert.doesNotMatch(JSON.stringify(result), /review-checkout|Fictional checked-out result/);
    const stale = await request(server, thread, 'worktree-read-only stale');
    await writeFile(join(path, 'approved-context'), 'Changed fixture data');
    const denied = await launch(server, stale);
    const receipt = await settle(server, denied, ({ status }) => status !== 'running');
    assert.equal(receipt.status, 'failed');
    assert.equal(receipt.reply, undefined);
    assert.equal((receipt.progress?.events ?? []).some(event => event.event === 'accepted'), false);
    assert.equal((await server.call('pi/check', {})).reply.policy, 'changed');
    await writeFile(join(path, 'approved-context'), context);
    assert.equal((await server.call('pi/check', {})).reply.enabled, true);
    const waiting = await launch(server, await request(server, thread, 'worktree-read-only hold-review'));
    await settle(server, waiting, ({ progress }) => progress?.phase === 'streaming');
    const release = join(path, 'release-review');
    await writeFile(release, 'The checkout changed during this review.');
    const interrupted = await settle(server, waiting, ({ status }) => status !== 'running');
    assert.equal(interrupted.status, 'failed');
    assert.equal(interrupted.reply, undefined);
    assert.ok(interrupted.progress.events.some(event => event.event === 'accepted'));
    assert.equal((await server.call('pi/check', {})).reply.enabled, false);
    await rm(release);
    git(path, 'switch', '-c', 'fixture-attached');
    assert.equal((await server.call('pi/check', {})).reply.enabled, false);
    git(path, 'switch', '--detach', revision);
    assert.equal((await server.call('pi/check', {})).reply.enabled, true);
    const prepare = async () => {
      const attempt = await launch(server, await request(server, thread, 'worktree-read-only export'));
      const receipt = await settle(server, attempt, ({ status, piReviewExport }) =>
        (status === 'completed' && piReviewExport === true) || !['running', 'completed'].includes(status));
      assert.equal(receipt.piReviewExport, true);
      const target = { task: 7, threadId: thread, attemptId: attempt.attemptId };
      const preview = (await server.call('agent/controls', { action: 'previewPiReview', ...target })).reply;
      assert.equal(preview.reply, receipt.reply);
      assert.equal(preview.filename, 'VERITAS-review.txt');
      assert.ok(preview.expires > Date.now());
      assert.ok(!JSON.stringify(preview).includes(path));
      assert.ok(!JSON.stringify(preview).includes(revision));
      return { action: 'savePiReview', ...target, consent: preview.consent };
    };
    const filename = join(path, 'VERITAS-review.txt');
    const staleExport = await prepare();
    const other = await server.call('login', {
      username: 'fixture-pi-owner', password: 'Fictional Pi owner phrase 19',
    }, 200, {});
    await server.call('agent/controls', staleExport, 409, { actor: other.reply.actor, cookie: other.cookie });
    await server.call('agent/controls', { ...staleExport, attemptId: randomUUID() }, 409);
    await server.call('agent/controls', { ...staleExport, path: canary }, 400);
    await server.call('agent/controls', { ...staleExport, reply: 'An edited reply' }, 400);
    await assert.rejects(stat(filename), { code: 'ENOENT' });
    await writeFile(filename, 'Existing file');
    await server.call('agent/controls', staleExport, 409);
    assert.equal(await readFile(filename, 'utf8'), 'Existing file');
    await rm(filename);
    await server.call('agent/controls', staleExport, 409);

    const exportRequest = await prepare();
    assert.deepEqual((await server.call('agent/controls', exportRequest)).reply,
      { filename: 'VERITAS-review.txt', saved: true });
    assert.equal(await readFile(filename, 'utf8'), 'Inert Pi review reply.');
    assert.equal((await stat(filename)).mode & 0o777, 0o600);
    await server.call('agent/controls', exportRequest, 409);
    await rm(filename);
    const interruptedExport = await prepare();
    await server.stop();
    server = await startReviewHost();
    assert.equal((await server.call('pi/check', {})).reply.enabled, true);
    const recoveredState = (await server.call('state')).reply;
    assert.deepEqual(recoveredState.piReviewExports, []);
    await server.call('agent/controls', interruptedExport, 409);
    await assert.rejects(stat(filename), { code: 'ENOENT' });
  } finally {
    await server.stop();
  }
}

try {
  await mkdir(scratch);
  await writeFile(canary, 'Disposable fixture marker only.');
  compile(executable);
  const pin = createHash('sha256').update(await readFile(executable)).digest('hex');
  let server = await start(pin);
  const owner = { username: 'fixture-pi-owner', name: 'Fixture Pi Owner', password: 'Fictional Pi owner phrase 19' };
  const setup = await server.call('setup', owner);
  Object.assign(identity, { cookie: setup.cookie, actor: setup.reply.actor });
  assert.equal((await server.call('state')).reply.piReview, undefined);
  const ready = (await server.call('pi/check', {})).reply;
  assert.equal(ready.enabled, true, JSON.stringify(ready));
  assert.equal(ready.version, '1.12.0');
  assert.equal(ready.policy, 'read-only');
  assert.equal(ready.synthetic, false);
  assert.equal(ready.qualification, 'rpc-only');
  assert.deepEqual(ready.selection, ['local', 'fixture-native-pi']);
  const scratchConsent = (await server.call('agent/controls', { action: 'preview', engine: 'Pi' })).reply;
  assert.doesNotMatch(scratchConsent.instructions, /worktree/);
  const { reply: state } = await server.call('state');
  assert.equal(state.piReview, 'fixture-native-pi');
  assert.deepEqual(state.engines, []);
  const thread = randomUUID();
  await server.call('save', {
    name: owner.name, mutation: randomUUID(), revision: state.revision, version: state.version,
    data: {
      ...(state.shared ?? {}), ...state.prefs, projects: ['Fixture project'], types: ['Work'], templates: [], messages: [],
      tasks: [{ id: 7, p: 0, s: 0, type: 0, bin: '', title: 'Fixture task', desc: '', date: '', priority: 2,
        owner: -1, reviewer: -1, events: [], checks: [], minutes: 0, output: '' }],
      chats: [{ id: thread, task: 7, project: 0, title: 'Fixture chat', messages: [] }],
    },
  });

  const completed = await launch(server, await request(server, thread, 'completed'));
  const reply = await settle(server, completed, ({ status }) => status !== 'running');
  assert.equal(reply.status, 'completed');
  assert.equal(reply.reply, 'Inert Pi review reply.');
  assert.deepEqual(reply.progress.usage, { input: 10, output: 5 });
  assert.equal(reply.progress.phase, 'review');
  assert.deepEqual(reply.progress.events.map(e => e.event), [
    'accepted', 'agent_start', 'streaming', 'assistant', 'agent_end', 'settled',
  ]);
  assert.deepEqual(reply.progress.events.map(e => e.sequence), [1, 2, 3, 4, 5, 6]);
  assert.doesNotMatch(JSON.stringify(reply.progress), /review reply|partial Pi text|Fictional reviewed Pi prompt/);
  assert.equal((await server.call('state')).reply.shared.tasks[0].output, '');

  const retry = await launch(server, await request(server, thread, 'retry-and-compact'));
  const retried = await settle(server, retry, ({ status }) => status !== 'running');
  assert.equal(retried.status, 'completed');
  assert.equal(retried.reply, reply.reply);
  assert.deepEqual(retried.progress.usage, { input: 16, output: 8 });
  assert.deepEqual(retried.progress.events.map(e => e.event), [
    'accepted', 'agent_start', 'streaming', 'provider_error', 'auto_retry_start',
    'auto_retry_end', 'compaction_start', 'compaction_end', 'assistant', 'agent_end', 'settled',
  ]);
  assert.deepEqual(retried.progress.events[3].usage, { input: 4, output: 2 });
  assert.deepEqual(retried.progress.events[7].usage, { input: 6, output: 3 });

  for (const [mode, expected] of [
    ['wrong-correlation', 'failed'], ['oversize-frame', 'failed'], ['missing-settle', 'interrupted'],
    ['handled-without-run', 'failed'], ['provider-error', 'failed'],
    ['unexpected-tool', 'failed'], ['trailing-frame', 'failed'],
  ]) {
    const bad = await launch(server, await request(server, thread, mode));
    const result = await settle(server, bad, ({ status }) => status !== 'running');
    assert.equal(result.status, expected, mode);
    assert.equal(result.reply, undefined);
    assert.doesNotMatch(JSON.stringify(result), /fixture private/);
    if (mode === 'handled-without-run') assert.equal(result.progress.phase, 'handled');
    if (mode === 'trailing-frame') assert.equal(result.progress.phase, 'invalid');
    if (mode === 'provider-error') {
      assert.equal(result.progress.events.find(e => e.event === 'provider_error').usage.input, 2);
    }
    if (mode === 'unexpected-tool') {
      assert.equal(result.progress.events.at(-1).event, 'unexpected_tool');
    }
  }

  if (browserCheck) await checkBrowser(server);

  const activeRequest = await request(server, thread, 'stall-for-stop');
  const active = await launch(server, activeRequest);
  const streaming = await settle(server, active, ({ progress }) => progress?.phase === 'streaming');
  assert.equal(streaming.attemptId, active.attemptId);
  assert.ok(!JSON.stringify(streaming).includes('Fictional partial Pi text'));
  assert.deepEqual(await launch(server, activeRequest), active);
  await server.call('agent/launch', await request(server, thread, 'duplicate-work'), 409);
  for (const key of ['threadId', 'queueId', 'attemptId']) {
    await server.call('agent/status', { ...active, [key]: randomUUID() }, 404);
  }
  const other = await server.call('login', owner, 200, {});
  await server.call('agent/status', active, 404, { cookie: other.cookie, actor: other.reply.actor });
  assert.equal((await server.call('agent/cancel', active)).reply.status, 'cancelled');
  for (let n = 0; n < 80 && (await workingDirectories()).length; n++) await pause(25);
  assert.deepEqual(await workingDirectories(), []);
  assert.equal((await server.call('agent/status', active)).reply.reply, undefined);

  const payload = await request(server, thread, 'stall-for-stop');
  const interrupted = await launch(server, payload);
  const beforeKill = await settle(server, interrupted, ({ progress }) => progress?.phase === 'streaming');
  await server.stop('SIGKILL');
  server = await start(pin);
  const stopped = (await server.call('agent/status', interrupted)).reply;
  assert.equal(stopped.status, 'interrupted');
  assert.equal(stopped.attemptId, interrupted.attemptId);
  assert.equal(stopped.progress.phase, 'interrupted');
  assert.deepEqual(stopped.progress.events, beforeKill.progress.events);
  assert.deepEqual((await server.call('agent/status', completed)).reply.progress, reply.progress);
  await server.call('agent/status', interrupted, 404, { cookie: other.cookie, actor: other.reply.actor });
  assert.equal((await server.call('state')).reply.piReview, undefined);
  assert.equal((await server.call('agent/launch', payload)).reply.attemptId, interrupted.attemptId);
  await server.call('pi/check', {});
  execFileSync('/usr/bin/xattr', ['-w', 'com.apple.quarantine', '0081;00000000;fixture;', executable]);
  const quarantined = (await server.call('pi/check', {})).reply;
  assert.equal(quarantined.enabled, false);
  assert.equal(quarantined.executable, 'invalid');
  execFileSync('/usr/bin/xattr', ['-d', 'com.apple.quarantine', executable]);
  assert.equal((await server.call('pi/check', {})).reply.enabled, true);
  await server.stop();
  server = await start(pin, 'different-fixture-model');
  assert.equal((await server.call('pi/check', {})).reply.policy, 'changed');
  assert.equal((await server.call('state')).reply.piReview, undefined);
  await server.stop();
  server = await start(pin, 'fixture-missing-model');
  assert.equal((await server.call('pi/check', {})).reply.model, 'missing');
  await server.stop();
  server = await start(pin, 'fixture-native-pi', join(root, 'absent-executable'));
  assert.equal((await server.call('pi/check', {})).reply.executable, 'missing');
  await server.stop();
  await checkWorktree(pin, thread);
  server = await start(pin);
  await server.call('pi/check', {});
  const stale = await request(server, thread, 'changed');
  await appendFile(executable, 'Reviewed pin deliberately changed.');
  const refused = await launch(server, stale);
  const denied = await settle(server, refused, ({ status }) => status !== 'running');
  assert.equal(denied.status, 'failed');
  assert.equal(denied.reply, undefined);
  assert.equal((await server.call('pi/check', {})).reply.policy, 'changed');
  assert.equal((await server.call('state')).reply.piReview, undefined);
  assert.equal(await readFile(canary, 'utf8'), 'Disposable fixture marker only.');
  await server.stop();
  const legacy = join(root, 'inert-pi-legacy');
  compile(legacy, '1.8.0');
  server = await start(createHash('sha256').update(await readFile(legacy)).digest('hex'), 'fixture-native-pi', legacy);
  const discovery = (await server.call('pi/check', {})).reply;
  assert.equal(discovery.version, '1.8.0');
  assert.equal(discovery.enabled, false);
  assert.equal(discovery.policy, 'probe-only');
  assert.equal((await server.call('state')).reply.piReview, undefined);
  await server.stop();
  console.log('Native Pi executable fixture passed discovery, scoped review, protocol bounds, operator cancellation, duplicate and restart fencing, and capability drift.');
} finally {
  await Promise.all([...children].map((child) => new Promise((closed) => {
    child.once('close', closed);
    child.kill('SIGKILL');
  })));
  await rm(root, { recursive: true, force: true });
}
