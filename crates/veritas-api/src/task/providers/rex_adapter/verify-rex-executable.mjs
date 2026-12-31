import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';

assert.equal(process.platform, 'darwin', 'Native Rex is a Mac host integration.');
const binary = await realpath(resolve(process.argv[2] ?? fileURLToPath(new URL('../../../../../../target/debug/vk', import.meta.url))));
const root = await mkdtemp(join(await realpath(tmpdir()), 'vk-rex-'));
const shortRoot = await mkdtemp('/private/tmp/vk-rex-');
const terminal = createServer((socket) => socket.destroy());
const tty = join(shortRoot, 'terminal.sock');
const relay = join(shortRoot, 'relay.sock');
const worktree = join(root, 'review');
const repository = join(root, 'repo');
const executable = join(root, 'fixture-rex');
const opened = join(root, 'opened');
const changed = join(root, 'changed');
const session = 'session:10000000-0000-4000-8000-000000000001';
const window = 'window:20000000-0000-4000-8000-000000000001';
const block = 'block:30000000-0000-4000-8000-000000000001';
const credentials = { username: 'fixture', name: 'Fixture Owner', password: 'Fictional relay phrase 42' };
const identity = {};
const safeEnv = { PATH: '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
const processes = new Map();

function run(file, args, options = {}) {
  return execFileSync(file, args, { env: safeEnv, timeout: 10_000, encoding: 'utf8', ...options });
}

function child(args, environment) {
  const subprocess = spawn(binary, args, { env: { ...safeEnv, ...environment }, stdio: ['ignore', 'pipe', 'pipe'] });
  const output = { stdout: '', stderr: '' };
  subprocess.stdout.on('data', (chunk) => { output.stdout += chunk; });
  subprocess.stderr.on('data', (chunk) => { output.stderr += chunk; });
  const close = new Promise((done) => subprocess.on('close', (code) => {
    processes.delete(subprocess);
    done(code);
  }));
  processes.set(subprocess, close);
  return {
    output, close, subprocess,
    async stop(signal = 'SIGKILL') {
      subprocess.kill(signal);
      await close;
    },
  };
}

async function until(read, explanation) {
  for (let count = 0; count < 140; count++) {
    const result = await read();
    if (result) return result;
    await pause(50);
  }
  assert.fail(explanation);
}

try {
  await new Promise((done) => terminal.listen(tty, done));
  await mkdir(repository);
  const git = (args, cwd = repository) => run('/usr/bin/git', args, { cwd });
  git(['init', '-q']);
  await writeFile(join(repository, 'fixture.txt'), 'fixture\n');
  git(['add', 'fixture.txt']);
  git(['-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'Fixture commit']);
  const revision = git(['rev-parse', 'HEAD']).trim();
  git(['worktree', 'add', '-q', '--detach', worktree, revision]);
  // This pinned executable only accepts the fixture's exact, shell-free CLI.
  const node = await realpath(process.execPath);
  assert.doesNotMatch(node, /\s/);
  await writeFile(executable, `#!${node}
const fs = require('node:fs');
const args = process.argv.slice(2);
const session = ${JSON.stringify(session)};
const window = ${JSON.stringify(window)};
const block = ${JSON.stringify(block)};
const terminal = ${JSON.stringify(tty)};
const relay = ${JSON.stringify(relay)};
const viewer = ${JSON.stringify(binary)};
const worktree = ${JSON.stringify(worktree)};
const opened = ${JSON.stringify(opened)};
const changed = ${JSON.stringify(changed)};
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
if (equal(args, ['window','new','--help'])) {
  console.log('--shell --cwd --json --session --focus');
  process.exit(0);
}
if (!equal(args.splice(0,3), ['-S','unix://' + terminal,'--autostart=false'])) process.exit(9);
if (equal(args, ['session','inspect',session,'--json'])) {
  console.log(JSON.stringify({session_id:session, windows:fs.existsSync(opened) ? [
    {window_id:window,focused_block_id:fs.existsSync(changed) ? 'block:30000000-0000-4000-8000-000000000002' : block}
  ] : []}));
  process.exit(0);
}
const attempt = args.at(-1);
if (!/^[a-f0-9-]{36}$/.test(attempt) || !equal(args, [
   'window','new','-s',session,'--focus=false','--shell=none','--json','--cwd',worktree,
   'VERITAS','--',viewer,'rex-viewer',relay,attempt
])) process.exit(9);
fs.appendFileSync(opened, attempt + '\\n', {mode:0o600});
setTimeout(() => console.log(JSON.stringify({window_id:window,block_ids:[block]})), 350);
`, { mode: 0o700 });
  const pin = createHash('sha256').update(await readFile(executable)).digest('hex');
  const settings = {
    VERITAS_NATIVE_REX: '1', VERITAS_NATIVE_REX_EXECUTABLE: executable, VERITAS_NATIVE_REX_SHA256: pin,
    VERITAS_NATIVE_REX_SOCKET: tty, VERITAS_NATIVE_REX_RELAY: relay,
    VERITAS_NATIVE_REX_WORKTREE: worktree, VERITAS_NATIVE_REX_REVISION: revision,
    VERITAS_SYNTHETIC_CHAT: '1', VERITAS_SYNTHETIC_CHAT_MODE: 'slow',
  };
  const data = join(root, 'data');

  async function start(environment = settings) {
    const host = child(['serve', '--task-preview', '--data', data, '--port', '0'], environment);
    const url = await until(() => {
      assert.equal(host.subprocess.exitCode, null, host.output.stderr);
      return /VERITAS listening at (http:\/\/127\.0\.0\.1:\d+)/.exec(host.output.stdout)?.[1];
    }, 'Server startup');
    async function call(route, body, expected = 200, caller = identity) {
      const headers = { ...(body ? { origin: url, 'content-type': 'application/json' } : {}),
        ...(caller.cookie ? {cookie: caller.cookie, 'x-veritas-user': caller.actor} : {}),
        ...(caller.workspace ? {'x-veritas-workspace': caller.workspace} : {}) };
      const response = await fetch(url + '/api/' + route, {
        method: body ? 'POST' : 'GET', headers, signal: AbortSignal.timeout(12_000),
        body: body ? JSON.stringify(body) : undefined,
      });
      const reply = await response.json();
      assert.equal(response.status, expected, route + ': ' + JSON.stringify(reply));
      return { reply, cookie: response.headers.get('set-cookie')?.split(';', 1)[0] };
    }
    return { host, url, call };
  }

  let server = await start({ ...settings, VERITAS_NATIVE_REX_SHA256: 'a'.repeat(64) });
  const setup = await server.call('setup', credentials);
  Object.assign(identity, { cookie: setup.cookie, actor: setup.reply.actor });
  const state = (await server.call('state')).reply;
  identity.workspace = state.workspace;
  const thread = randomUUID();
  await server.call('save', {
    name: credentials.name, mutation: randomUUID(), revision: state.revision, version: state.version,
    data: {
      ...state.shared, ...state.prefs, projects: ['Fixture project'], types: ['Work'], templates: [], messages: [],
      tasks: [{ id: 7, p: 0, s: 0, type: 0, bin: '', title: 'Fixture task', desc: '', date: '',
        priority: 2, owner: -1, reviewer: -1, events: [], checks: [], minutes: 0, output: '' }],
      chats: [{ id: thread, task: 7, project: 0, title: 'Fixture chat', messages: [] }],
    },
  });
  async function launch() {
    const approval = (await server.call('agent/controls', { action: 'preview', engine: 'Veritas' })).reply;
    return (await server.call('agent/launch', {
      task: 7, requestId: randomUUID(), threadId: thread, mode: 'start', engine: 'Veritas',
      previewRevision: approval.revision, providerRevision: approval.providerRevision,
      messages: [{role:'user',content:'Inert Rex fixture'}],
    })).reply;
  }
  const attempt = await launch();
  const ref = createHash('sha256').update(attempt.attemptId).digest('hex');
  const selection = { task: 7, ref, session };
  await server.call('agent/monitor', selection, 403);
  await server.host.stop();

  // Start another attempt after the first process was interrupted.
  server = await start();
  await until(async () => (await stat(relay).catch(() => null))?.isSocket(), 'Private relay startup');
  assert.equal((await stat(relay)).mode & 0o777, 0o600);
  const fresh = await launch();
  selection.ref = createHash('sha256').update(fresh.attemptId).digest('hex');
  const alternate = await server.call('login', {username:credentials.username,password:credentials.password}, 200, {});
  await server.call('agent/monitor', selection, 409, { ...identity, cookie: alternate.cookie });
  await server.call('agent/monitor', { ...selection, session: 'session:' + randomUUID() }, 409);
  await server.call('agent/monitor', { ...selection, ref }, 409);
  const opening = server.call('agent/monitor', selection);
  await until(async () => (await readFile(opened, 'utf8').catch(() => '')).includes(fresh.attemptId), 'Expected fixture pane reservation');
  const early = child(['rex-viewer', relay, fresh.attemptId], { REX_BLOCK: block });
  const open = await opening;
  await link(early);
  await early.stop();
  await pause(150);
  assert.deepEqual([open.reply.window, open.reply.block], [window, block]);
  await server.call('agent/monitor', selection);
  assert.equal(await readFile(opened, 'utf8'), fresh.attemptId + '\n');
  await server.call('agent/monitor', { ...selection, action: 'resume', window, block: 'block:' + randomUUID() }, 409);

  const viewer = (pane = block) => child(['rex-viewer', relay, fresh.attemptId], { REX_BLOCK: pane });
  const wrong = viewer('block:' + randomUUID());
  assert.equal(await wrong.close, 1);
  assert.equal(wrong.output.stdout, '');
  function link(view) {
    return until(() => view.output.stdout.includes(server.url + '/#task/VK-7'), 'Viewer received only the bound task link');
  }
  const first = viewer();
  await link(first);
  const duplicate = viewer();
  assert.equal(await duplicate.close, 1);
  await first.stop();
  await pause(100);
  const resumed = viewer();
  await link(resumed);
  await server.host.stop();
  await resumed.close;

  server = await start();
  await until(async () => {
    try {
      return (await server.call('agent/monitor', { ...selection, window, block, action: 'resume' })).reply.status === 'failed';
    } catch { return false; }
  }, 'Host restart preserved the viewer binding and interrupted attempt');
  const archive = join(root, 'fixture.vknative');
  const restored = join(root, 'restored');
  run(binary, ['backup', archive], { env: { ...safeEnv, VERITAS_DATA: data } });
  const portable = await readFile(archive, 'utf8');
  assert.doesNotMatch(portable, /native_rex_views|native_provider_monitors/);
  assert.ok(!portable.includes(fresh.attemptId) && !portable.includes(block));
  run(binary, ['restore', archive, restored], { env: { ...safeEnv, VERITAS_DATA: join(root, 'absent') } });
  const rows = run('/usr/bin/sqlite3', [
    '-readonly', join(restored, 'veritas-rust.sqlite'),
    'SELECT count(*) FROM native_rex_views; SELECT count(*) FROM native_provider_attempts;',
  ]);
  assert.equal(rows, '0\n0\n', 'Restored database contains no terminal bindings or private attempts');

  const restarted = viewer();
  await link(restarted);
  await writeFile(changed, '');
  assert.equal(await restarted.close, 0, 'Changed pane closes the attached viewer');
  await rm(changed);
  const restoredPane = viewer();
  await link(restoredPane);
  await server.call('logout', {});
  assert.equal(await restoredPane.close, 0, 'Revoked browser closes the attached viewer');
  assert.equal(await viewer().close, 1, 'Revoked browser cannot reconnect');
  assert.equal(await readFile(opened, 'utf8'), fresh.attemptId + '\n');
  console.log('Verified pinned local Rex capability, explicit shell-free viewer, session fences, disconnect, exact reconnect, host restart, backup and restore exclusion, pane drift, and revocation.');
} finally {
  for (const [process, closed] of processes) {
    process.kill('SIGKILL');
    await closed;
  }
  await new Promise((done) => terminal.close(done));
  await rm(root, { recursive: true, force: true });
  await rm(shortRoot, { recursive: true, force: true });
}
