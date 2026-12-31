import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { appendFile, mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';

assert.equal(process.platform, 'darwin', 'The executable adapter requires macOS isolation.');
const binary = resolve(process.argv[2] ?? fileURLToPath(new URL('../../../../../../target/debug/vk', import.meta.url)));
const source = fileURLToPath(new URL('./inert-peer.rs', import.meta.url));
const root = await mkdtemp(join(tmpdir(), 'vk-pi-executable-'));
const data = join(root, 'workspace');
const scratch = join(root, 'scratch');
const executable = join(root, 'inert-pi');
const canary = join(root, 'host-canary');
const children = new Set();
const identity = {};

async function start(pin, model = 'fixture-native-pi') {
  const child = spawn(binary, ['serve', '--task-preview', '--data', data, '--port', '0'], {
    env: {
      PATH: '/usr/bin:/bin',
      TMPDIR: scratch,
      VK_PI_AMBIENT_MARKER: 'This fictional marker must not reach the peer.',
      VERITAS_NATIVE_PI: '1',
      VERITAS_NATIVE_PI_EXECUTABLE: executable,
      VERITAS_NATIVE_PI_SHA256: pin,
      VERITAS_NATIVE_PI_MODEL: model,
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

try {
  await mkdir(scratch);
  await writeFile(canary, 'Disposable fixture marker only.');
  execFileSync(process.env.RUSTC ?? 'rustc', [
    '--edition', '2024', '-C', 'codegen-units=1', source, '-o', executable,
  ], { env: { ...process.env, VK_PI_FIXTURE_CANARY: canary }, timeout: 60000 });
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
  assert.equal((await server.call('state')).reply.shared.tasks[0].output, '');

  for (const [mode, expected] of [
    ['wrong-correlation', 'failed'], ['oversize-frame', 'failed'], ['missing-settle', 'interrupted'],
  ]) {
    const bad = await launch(server, await request(server, thread, mode));
    const result = await settle(server, bad, ({ status }) => status !== 'running');
    assert.equal(result.status, expected);
    assert.equal(result.reply, undefined);
  }

  const active = await launch(server, await request(server, thread, 'stall-for-stop'));
  const streaming = await settle(server, active, ({ progress }) => progress?.phase === 'streaming');
  assert.equal(streaming.attemptId, active.attemptId);
  assert.ok(!JSON.stringify(streaming).includes('Fictional partial Pi text'));
  const other = await server.call('login', owner, 200, {});
  await server.call('agent/status', active, 404, { cookie: other.cookie, actor: other.reply.actor });
  assert.equal((await server.call('agent/cancel', active)).reply.status, 'cancelled');
  for (let n = 0; n < 80 && (await readdir(scratch)).length; n++) await pause(25);
  assert.deepEqual(await readdir(scratch), []);
  assert.equal((await server.call('agent/status', active)).reply.reply, undefined);

  const payload = await request(server, thread, 'stall-for-stop');
  const interrupted = await launch(server, payload);
  await settle(server, interrupted, ({ progress }) => progress?.phase === 'streaming');
  await server.stop('SIGKILL');
  server = await start(pin);
  const stopped = (await server.call('agent/status', interrupted)).reply;
  assert.equal(stopped.status, 'interrupted');
  assert.equal(stopped.attemptId, interrupted.attemptId);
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
  console.log('Native Pi executable fixture passed probe, scoped review, bounded output, cancellation, restart fencing and pin drift.');
} finally {
  await Promise.all([...children].map((child) => new Promise((closed) => {
    child.once('close', closed);
    child.kill('SIGKILL');
  })));
  await rm(root, { recursive: true, force: true });
}
