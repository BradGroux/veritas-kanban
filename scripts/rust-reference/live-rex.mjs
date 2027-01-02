// Check the native status viewer against an installed Rex. It runs a separate Rex server with its
// own socket and state, so open Rex sessions stay untouched.
// Usage: node scripts/rust-reference/live-rex.mjs /absolute/path/to/vk /absolute/path/to/rex
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

const vk = await realpath(process.argv[2]);
const rex = await realpath(process.argv[3]);
const root = await mkdtemp(join(await realpath(tmpdir()), 'vk-live-rex-'));
const short = await mkdtemp('/private/tmp/vk-live-rex-');
const socket = join(short, 'rex.sock');
const relay = join(short, 'relay.sock');
const env = { PATH: '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
const children = new Set();
const results = [];
const passed = (name) => { results.push(name); console.log('passed', name); };

function start(file, args, environment) {
  const child = spawn(file, args, { env: { ...env, ...environment }, stdio: ['ignore', 'pipe', 'pipe'] });
  child.text = '';
  for (const stream of [child.stdout, child.stderr]) stream.on('data', (part) => { child.text += part; });
  children.add(child);
  child.on('close', () => children.delete(child));
  return child;
}
async function stop(child, signal = 'SIGTERM') {
  if (!children.has(child)) return;
  const closed = once(child, 'close');
  child.kill(signal);
  await closed;
}
async function until(read, message, seconds = 15) {
  const end = Date.now() + seconds * 1000;
  let last;
  while (Date.now() < end) {
    last = await Promise.resolve().then(read).catch((error) => { last = error; });
    if (last) return last;
    await pause(150);
  }
  assert.fail(message);
}
const command = (...args) => execFileSync(rex, ['-S', 'unix://' + socket, '--autostart=false', ...args],
  { env: { ...env, HOME: root }, encoding: 'utf8', timeout: 10000, stdio: ['ignore', 'pipe', 'pipe'] });
const rexServer = async () => {
  const child = start(rex, ['server', 'run', '--listen', 'unix://' + socket, '--state-dir', join(root, 'rex-state'),
    '--config', join(root, 'init.lua')],
    { HOME: root, SHELL: '/bin/sh', TERM: 'xterm-256color' });
  await until(() => command('ls', '--json'), 'Rex server startup: ' + child.text);
  return child;
};

// The task's provider turn stays open until this test answers it.
let answer;
const model = createServer((request, response) => {
  request.resume();
  answer = () => response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
    choices: [{ message: { role: 'assistant', content: 'Checked.' }, finish_reason: 'stop' }] }));
}).listen(0, '127.0.0.1');
await once(model, 'listening');

try {
  const repository = join(root, 'repository');
  const worktree = join(root, 'review');
  await mkdir(repository);
  const git = (...args) => execFileSync('/usr/bin/git', args, { cwd: repository, env, encoding: 'utf8' }).trim();
  git('init', '-q');
  await writeFile(join(repository, 'note.txt'), 'Fictional inventory note\n');
  git('add', '.');
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'Fixture');
  const revision = git('rev-parse', 'HEAD');
  git('worktree', 'add', '-q', '--detach', worktree, revision);

  // Rex only restarts programs its owner trusts. This is the rule from the provider guide.
  await writeFile(join(root, 'init.lua'), 'rex.set("resume.trust.veritas", { command = { '
    + [vk, 'rex-viewer', relay].map((part) => JSON.stringify(part)).join(', ') + ', { match = "uuid" } } })\n');
  let terminal = await rexServer();
  const session = JSON.parse(command('new', 'veritas-check', '--shell=none', '--json', '--', '/bin/cat')).session_id;
  const data = join(root, 'data');
  const settings = {
    VERITAS_NATIVE_REX: '1', VERITAS_NATIVE_REX_EXECUTABLE: rex,
    VERITAS_NATIVE_REX_SHA256: createHash('sha256').update(await readFile(rex)).digest('hex'),
    VERITAS_NATIVE_REX_SOCKET: socket, VERITAS_NATIVE_REX_RELAY: relay,
    VERITAS_NATIVE_REX_WORKTREE: worktree, VERITAS_NATIVE_REX_REVISION: revision,
    VERITAS_NATIVE_LOOPBACK_CHAT: '1', VERITAS_HARNESS_NAME: 'check',
    VERITAS_HARNESS_URL: `http://127.0.0.1:${model.address().port}/v1/chat/completions`,
  };
  const identity = {};
  let url;
  const serve = async () => {
    const child = start(vk, ['serve', '--data', data, '--port', '0'], settings);
    url = await until(() => /listening at (http:\/\/127\.0\.0\.1:\d+)/.exec(child.text)?.[1], 'VERITAS startup');
    await until(async () => (await stat(relay)).isSocket(), 'Status relay startup');
    return child;
  };
  async function call(route, body, expected = 200) {
    const response = await fetch(url + '/api/' + route, {
      method: body ? 'POST' : 'GET', body: body && JSON.stringify(body), signal: AbortSignal.timeout(12000),
      headers: { ...(body && { origin: url, 'content-type': 'application/json' }),
        ...(identity.cookie && { cookie: identity.cookie, 'x-veritas-user': identity.actor }),
        ...(identity.workspace && { 'x-veritas-workspace': identity.workspace }) },
    });
    const reply = await response.json();
    assert.equal(response.status, expected, route + ' ' + JSON.stringify(reply));
    return { reply, cookie: response.headers.get('set-cookie')?.split(';', 1)[0] };
  }
  const host = await serve();
  const owner = { username: 'fixture', name: 'Fixture Owner', password: 'Fictional relay phrase 42' };
  const setup = await call('setup', owner);
  Object.assign(identity, { cookie: setup.cookie, actor: setup.reply.actor });
  const state = (await call('state')).reply;
  identity.workspace = state.workspace;
  const thread = randomUUID();
  await call('save', { name: owner.name, mutation: randomUUID(), revision: state.revision, version: state.version,
    data: { ...state.shared, ...state.prefs, projects: ['Fixture project'], types: ['Work'], templates: [], messages: [],
      tasks: [{ id: 7, p: 0, s: 0, type: 0, bin: '', title: 'Fixture task', desc: '', date: '', priority: 2,
        owner: -1, reviewer: -1, events: [], checks: [], minutes: 0, output: '' }],
      chats: [{ id: thread, task: 7, project: 0, title: 'Fixture chat', messages: [] }] } });
  const preview = (await call('agent/controls', { action: 'preview', engine: 'My harness' })).reply;
  const attempt = (await call('agent/launch', { task: 7, requestId: randomUUID(), threadId: thread, mode: 'start',
    engine: 'My harness', previewRevision: preview.revision, providerRevision: preview.providerRevision,
    messages: [{ role: 'user', content: 'Check the note' }] })).reply;
  await until(() => answer, 'The provider turn did not start');

  const view = { task: 7, session, ref: createHash('sha256').update(attempt.attemptId).digest('hex') };
  const opened = (await call('agent/monitor', view)).reply;
  const screen = () => command('capture', '--block', opened.block, '--trim');
  const shows = (label, message) => until(() => screen().trimEnd().split('\n').at(-1) === label, message);
  await shows('Working', 'The pane did not show the running request');
  assert.ok(screen().includes(`${url}/#task/VK-7`));
  passed('status and task link shown in a real Rex pane');

  const panes = () => JSON.parse(command('session', 'inspect', session, '--json')).windows.length;
  const count = panes();
  const again = (await call('agent/monitor', view)).reply;
  assert.deepEqual([again.window, again.block, panes()], [opened.window, opened.block, count]);
  passed('opening again returns the same pane');

  const before = (await call('state')).reply.revision;
  command('send', '--submit', '-b', opened.block, 'approve cancel run');
  await pause(1500);
  assert.equal((await call('state')).reply.revision, before);
  assert.equal((await call('agent/monitor', { ...view, window: opened.window, block: opened.block, action: 'resume' })).reply.status, 'working');
  passed('typing in the pane changes nothing');

  await stop(terminal);
  await call('agent/monitor', { ...view, window: opened.window, block: opened.block, action: 'resume' }, 409);
  terminal = await rexServer();
  const resumed = (await until(() => call('agent/monitor',
    { ...view, window: opened.window, block: opened.block, action: 'resume' }), 'The pane did not come back')).reply;
  assert.equal(resumed.status, 'working');
  await shows('Working', 'The restored pane did not reconnect');
  assert.equal(panes(), count);
  passed('pane reconnects after Rex restarts');

  answer();
  await shows('Finished', 'The pane did not show completion');
  passed('completion shown');

  await call('logout', {});
  await until(() => !command('ls', '--json').includes(opened.window) || /Monitor unavailable/.test(screen()),
    'The pane stayed connected after sign-out');
  passed('sign-out closes the view');
  await stop(host);
  console.log(JSON.stringify({ rex: execFileSync(rex, ['version'], { encoding: 'utf8' }).split('\n')[0],
    veritas: execFileSync(vk, ['--version'], { encoding: 'utf8' }).trim(), passed: results.length }));
} finally {
  for (const child of [...children]) await stop(child, 'SIGTERM');
  model.closeAllConnections();
  model.close();
  await rm(root, { recursive: true, force: true });
  await rm(short, { recursive: true, force: true });
}
