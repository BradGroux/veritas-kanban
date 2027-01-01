import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as pause } from 'node:timers/promises';

assert.equal(process.platform, 'darwin', 'Native Rex is a Mac host integration.');
const capture = process.argv[3] === '--trace';
const queued = process.argv[3] === '--queue';
assert.ok(process.argv.length <= 4 && (process.argv[3] === undefined || capture || queued));
const task = capture ? 1 : 7;
const checkoutText = capture ? 'Fictional inventory note\n' : 'fixture\n';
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
const openCommands = join(root, 'open-commands');
const changed = join(root, 'changed');
const suspendLaunch = join(root, 'suspend-launch');
const unknownOpen = join(root, 'unknown-open');
const session = 'session:10000000-0000-4000-8000-000000000001';
const window = 'window:20000000-0000-4000-8000-000000000001';
const block = 'block:30000000-0000-4000-8000-000000000001';
const credentials = { username: 'fixture', name: 'Fixture Owner', password: 'Fictional relay phrase 42' };
const identity = {};
const safeEnv = { PATH: '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
const processes = new Map();
let wireCalls = 0;
const endpoint = createHttpServer((_request, response) => {
  wireCalls++;
  response.writeHead(503).end();
});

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

async function reattach(view, ready, explanation) {
  let peer;
  return until(async () => {
    peer ??= view();
    if (!processes.has(peer.subprocess)) {
      // The old viewer may have exited before the relay released its lease.
      // Retry only the relay's unopened-connection response.
      assert.equal(await peer.close, 1);
      assert.equal(peer.output.stdout, '');
      peer = undefined;
      return;
    }
    if (ready(peer)) return peer;
  }, explanation);
}

async function projectReconnect(server, attempt, data) {
  const events = [];
  const ref = createHash('sha256').update(attempt.attemptId).digest('hex');
  const selection = { task, ref, session };
  await until(async () => (await stat(relay).catch(() => null))?.isSocket(), 'Private relay startup');
  assert.equal((await stat(relay)).mode & 0o777, 0o600);
  const open = await server.call('agent/monitor', selection);
  events.push({ operation: 'launch terminal monitor', status: 'opened',
    selectedPane: open.reply.window === window && open.reply.block === block });

  const view = (pane = block) => child(['rex-viewer', relay, attempt.attemptId], { REX_BLOCK: pane });
  const link = server.url + '/#task/VK-' + task;
  const output = (viewer) => {
    // The fixture allocates its own ephemeral HTTP port. Preserve the observed
    // route and task, comparing the actual loopback link before the projection.
    return viewer.output.stdout.trimEnd().split('\n').filter(Boolean).map(line =>
      line === link ? line.replace(server.url, 'http://127.0.0.1:7030') : line);
  };
  const reject = async (name, viewer) => {
    const status = await viewer.close;
    assert.ok(status !== null, 'Viewer denial must exit rather than time out');
    assert.ok(!viewer.output.stdout.includes(link), 'Denied pane must receive no task link');
    events.push({ operation: name, status, output: output(viewer) });
  };
  await reject('deny a different terminal block', view('block:' + randomUUID()));

  const first = view();
  await until(() => first.output.stdout.includes(link + '\nWorking\n'), 'Viewer did not read the running attempt');
  await first.stop('SIGTERM');
  events.push({ operation: 'disconnect selected terminal',
    status: first.subprocess.signalCode ?? first.subprocess.exitCode, output: output(first) });

  const current = await reattach(view,
    viewer => viewer.output.stdout.startsWith(link + '\n') && output(viewer).length >= 2,
    'Reattached viewer did not report the selected task and state');
  events.push({ operation: 'reconnect selected terminal', status: 'attached', output: output(current) });
  await server.call('logout', {});
  const ended = await current.close;
  assert.equal(ended, 0, 'Revocation must close the attached viewer cleanly');
  events.push({ operation: 'revoke access during a poll', status: ended, output: output(current) });
  await reject('deny retry after revocation', view());

  const counts = run('/usr/bin/sqlite3', ['-readonly', join(data, 'veritas-rust.sqlite'),
    'SELECT count(*) FROM native_rex_views; SELECT count(*) FROM native_provider_attempts;',
  ]).trim().split('\n').map(Number);
  const opens = (await readFile(openCommands, 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  assert.equal(await readFile(opened, 'utf8'), attempt.attemptId + '\n');
  assert.deepEqual(counts, [1, 1], 'Only the original pane assignment and run may exist');
  events.push({ operation: 'verify no new launch or command on reconnect', status: 'read',
    assignments: counts[0], opens, checkout: await readFile(join(worktree, 'fixture.txt'), 'utf8') });
  console.log(JSON.stringify({ source: 'issue:1920', surface: 'provider',
    scenario: 'rex-terminal-disconnect-and-reattach', events }));
}

async function projectQueue(server, launch) {
  const controls = 'agent/controls';
  const read = async () => (await server.call(controls, { action: 'read' })).reply;
  const old = await read();
  const configured = await server.call(controls, {
    action: 'configure', revision: old.revision, approve: true, hard: true, limit: 1, profiles: {},
  });
  assert.equal(configured.reply.approve, true);
  const attempt = await launch('My harness', 201);
  assert.equal(attempt.status, 'queued');
  const waiting = (await read()).waiting.find(row => row.attempt === attempt.attemptId);
  assert.equal(waiting.approved, false);
  assert.equal(waiting.task, task);
  const ref = createHash('sha256').update(attempt.attemptId).digest('hex');
  const selection = { task, ref, session };
  await until(async () => (await stat(relay).catch(() => null))?.isSocket(), 'Private relay startup');
  const open = await server.call('agent/monitor', selection);
  assert.deepEqual([open.reply.window, open.reply.block, open.reply.status], [window, block, 'permission']);
  const view = () => child(['rex-viewer', relay, attempt.attemptId], { REX_BLOCK: block });
  const viewer = view();
  const labels = peer => peer.output.stdout.split('\n').slice(0, -1);
  const label = (peer, text) => until(() => labels(peer).find(line => line === text),
    'Viewer did not report ' + text);
  const permission = await label(viewer, 'Permission needed in VERITAS');

  // Pause before approval, so the same queued receipt changes state without
  // releasing its reviewed payload to the loopback relay.
  const hold = await server.call(controls, { action: 'pause' });
  assert.equal(hold.reply.paused, true);
  const decision = await server.call(controls, { action: 'approve', attempt: attempt.attemptId });
  const approval = decision.reply.waiting.find(row => row.attempt === attempt.attemptId);
  assert.equal(approval.approved, true);
  const approved = await label(viewer, 'Blocked');
  await viewer.stop('SIGTERM');
  const resumed = await reattach(view, peer => labels(peer).includes('Blocked'),
    'Reattached viewer did not report the held task');
  const reopened = await label(resumed, 'Blocked');
  assert.ok(!labels(resumed).includes('Permission needed in VERITAS'));
  const poll = await server.call('agent/monitor', { ...selection, window, block, action: 'resume' });
  assert.equal(poll.reply.status, 'blocked');
  assert.equal(await readFile(opened, 'utf8'), attempt.attemptId + '\n');
  assert.equal(wireCalls, 0);
  await server.call('logout', {});
  const exit = await resumed.close;
  assert.equal(exit, 0);
  const revoked = resumed.output.stdout.trimEnd().split('\n').at(-1);
  assert.equal(revoked, 'Monitor unavailable');
  assert.equal(wireCalls, 0);
  console.log(JSON.stringify({
    source: 'issue:1920', surface: 'provider', scenario: 'rex-live-queue-approval-status',
    events: [
      { operation: 'open unapproved queued task', status: open.reply.status, viewer: permission, approved: waiting.approved },
      { operation: 'approve while held', status: approved, approved: approval.approved, paused: hold.reply.paused },
      { operation: 'reconnect selected pane', status: poll.reply.status, viewer: reopened,
        terminalOpens: (await readFile(opened, 'utf8')).trim().split('\n').length },
      { operation: 'revoke access without dispatch', status: exit, viewer: revoked, dispatches: wireCalls },
    ],
  }));
}

try {
  await new Promise((done) => terminal.listen(tty, done));
  await mkdir(repository);
  const git = (args, cwd = repository) => run('/usr/bin/git', args, { cwd });
  git(['init', '-q']);
  await writeFile(join(repository, 'fixture.txt'), checkoutText);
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
const openCommands = ${JSON.stringify(openCommands)};
const changed = ${JSON.stringify(changed)};
const suspendLaunch = ${JSON.stringify(suspendLaunch)};
const unknownOpen = ${JSON.stringify(unknownOpen)};
const equal = (a, b) => JSON.stringify(a) === JSON.stringify(b);
if (equal(args, ['window','new','--help'])) {
  console.log('--shell --cwd --json --session --focus');
  process.exit(0);
}
if (!equal(args.splice(0,3), ['-S','unix://' + terminal,'--autostart=false'])) process.exit(9);
if (equal(args, ['session','inspect',session,'--json'])) {
  if (fs.existsSync(suspendLaunch)) {
    fs.unlinkSync(suspendLaunch);
    fs.chmodSync(process.argv[1], 0o600);
  }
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
fs.appendFileSync(openCommands, JSON.stringify({
  shell: args[5], focus: args[4], command: args.at(-3),
}) + '\\n', {mode:0o600});
if (fs.existsSync(unknownOpen)) {
  fs.unlinkSync(unknownOpen);
  console.log('Unrecognized fixture response');
  process.exit(0);
}
setTimeout(() => console.log(JSON.stringify({window_id:window,block_ids:[block]})), 350);
`, { mode: 0o700 });
  const pin = createHash('sha256').update(await readFile(executable)).digest('hex');
  if (queued) await new Promise((done, reject) => {
    endpoint.once('error', reject);
    endpoint.listen(0, '127.0.0.1', done);
  });
  const settings = {
    VERITAS_NATIVE_REX: '1', VERITAS_NATIVE_REX_EXECUTABLE: executable, VERITAS_NATIVE_REX_SHA256: pin,
    VERITAS_NATIVE_REX_SOCKET: tty, VERITAS_NATIVE_REX_RELAY: relay,
    VERITAS_NATIVE_REX_WORKTREE: worktree, VERITAS_NATIVE_REX_REVISION: revision,
    ...(queued ? { VERITAS_NATIVE_LOOPBACK_CHAT: '1',
      VERITAS_HARNESS_URL: 'http://127.0.0.1:' + endpoint.address().port + '/v1/chat/completions' } :
      { VERITAS_SYNTHETIC_CHAT: '1', VERITAS_SYNTHETIC_CHAT_MODE: 'slow' }),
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

  let server = await start(capture || queued ? settings : { ...settings, VERITAS_NATIVE_REX_SHA256: 'a'.repeat(64) });
  const setup = await server.call('setup', credentials);
  Object.assign(identity, { cookie: setup.cookie, actor: setup.reply.actor });
  const state = (await server.call('state')).reply;
  identity.workspace = state.workspace;
  const thread = randomUUID();
  await server.call('save', {
    name: credentials.name, mutation: randomUUID(), revision: state.revision, version: state.version,
    data: {
      ...state.shared, ...state.prefs, projects: ['Fixture project'], types: ['Work'], templates: [], messages: [],
      tasks: [{ id: task, p: 0, s: 0, type: 0, bin: '', title: 'Fixture task', desc: '', date: '',
        priority: 2, owner: -1, reviewer: -1, events: [], checks: [], minutes: 0, output: '' }],
      chats: [{ id: thread, task, project: 0, title: 'Fixture chat', messages: [] }],
    },
  });
  async function launch(engine = 'Veritas', status = 200) {
    const approval = (await server.call('agent/controls', { action: 'preview', engine })).reply;
    return (await server.call('agent/launch', {
      task, requestId: randomUUID(), threadId: thread, mode: 'start', engine,
      previewRevision: approval.revision, providerRevision: approval.providerRevision,
      messages: [{role:'user',content:'Inert Rex fixture'}],
    }, status)).reply;
  }
  if (capture) await projectReconnect(server, await launch(), data);
  else if (queued) await projectQueue(server, launch);
  else await verify();

  async function verify() {
    const attempt = await launch();
    const ref = createHash('sha256').update(attempt.attemptId).digest('hex');
    const selection = { task, ref, session };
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
    const db = sql => run('/usr/bin/sqlite3', ['-readonly', join(data, 'veritas-rust.sqlite'), sql]);
    await writeFile(suspendLaunch, '');
    await server.call('agent/monitor', selection, 409);
    assert.equal((await stat(executable)).mode & 0o777, 0o600);
    assert.equal(db('SELECT count(*) FROM native_rex_views'), '0\n', 'A rejected spawn releases its reservation');
    await assert.rejects(stat(opened), { code: 'ENOENT' });
    await chmod(executable, 0o700);

    await writeFile(changed, '');
    await Promise.all([
      server.call('agent/monitor', selection, 409),
      server.call('agent/monitor', selection, 409),
    ]);
    assert.equal(await readFile(opened, 'utf8'), fresh.attemptId + '\n', 'Concurrent opens run one command');
    assert.equal(db('SELECT window,block FROM native_rex_views'),
      `opened:${window.slice(7)}|opened:${block.slice(6)}\n`);
    await server.call('agent/monitor', { ...selection, action: 'resume', window, block }, 409);
    const gated = child(['rex-viewer', relay, fresh.attemptId], { REX_BLOCK: block });
    await pause(150);
    assert.equal(gated.output.stdout, '', 'A provisional pane receives no link or status');
    await gated.stop();

    await server.host.stop();
    server = await start();
    await until(async () => {
      try {
        await server.call('agent/monitor', { ...selection, action: 'resume', window, block }, 409);
        return true;
      } catch { return false; }
    }, 'Relay restart retained the unconfirmed pane');
    await rm(changed);
    const early = child(['rex-viewer', relay, fresh.attemptId], { REX_BLOCK: block });
    const open = await server.call('agent/monitor', selection);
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
    const resumed = await reattach(viewer, view => view.output.stdout.includes(server.url + '/#task/VK-7'),
      'Reattached viewer did not report the selected task');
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

    const signedIn = await server.call('login', credentials, 200, {});
    Object.assign(identity, { cookie: signedIn.cookie, actor: signedIn.reply.actor });
    const unconfirmed = await launch();
    const unknown = { task, session, ref: createHash('sha256').update(unconfirmed.attemptId).digest('hex') };
    await writeFile(unknownOpen, '');
    await server.call('agent/monitor', unknown, 409);
    await server.call('agent/monitor', unknown, 409);
    assert.equal(await readFile(opened, 'utf8'), `${fresh.attemptId}\n${unconfirmed.attemptId}\n`,
      'An unknown launch outcome must not run a second command');
    const pending = db(`SELECT window,block FROM native_rex_views WHERE attempt='${unconfirmed.attemptId}'`);
    assert.match(pending, /^(pending:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\|\1\n$/);
    console.log('Verified Rex session fences, shell-free viewer, concurrent launches, retry before spawn, provisional pane recovery, unknown launch denial, backup exclusion, and revocation.');
  }
} finally {
  for (const [process, closed] of processes) {
    process.kill('SIGKILL');
    await closed;
  }
  await new Promise((done) => terminal.close(done));
  if (endpoint.listening) {
    endpoint.closeAllConnections();
    await new Promise(done => endpoint.close(done));
  }
  await rm(root, { recursive: true, force: true });
  await rm(shortRoot, { recursive: true, force: true });
}
