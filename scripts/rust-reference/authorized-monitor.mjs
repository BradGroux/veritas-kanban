// Compare local monitor authorization and its request budget with an inert Rex CLI.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, mkdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createServer as createSocket } from 'node:net';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { sentence } from './refusals.mjs';

const route = '/api/agent/monitor';
const roles = ['admin', 'member', 'reviewer', 'viewer'];
const slug = (role, scene) => 'POST ' + route + '|' + role + '|' + scene;
export const boundary = slug('owner', 'rate-boundary');
export const over = slug('owner', 'rate-over');
export const unavailable = slug('owner', 'unavailable-dependency');
export const valid = slug('owner', 'valid');
export const cases = Object.freeze([...roles.map(role => slug(role, 'role-denied')), boundary, over, unavailable, valid]);
export const supports = value => cases.includes(value);

const denied = 'Local viewer unavailable.';
const missing = 'Viewer unavailable. Check the Rex session and current attempt.';
const throttled = 'Too many attempts. Try again in a minute.';
const budget = 20;
const unpublishedAttempt = Object.freeze({
  task: Number.MAX_SAFE_INTEGER,
  ref: '0'.repeat(64),
  session: 'session:10000000-0000-4000-8000-000000000001',
});
const pane = Object.freeze({
  window: 'window:cbd2e6db-0d49-430a-9ea7-2337a19acabc',
  block: 'block:cf7c54b8-49e1-4e43-93f2-b5377092d92c',
});
const message = 'Fictional local monitor request';
const modelReply = 'Fictional monitor reply.';
const viewer = fileURLToPath(new URL('../../standalone/rex-viewer.js', import.meta.url));
const standalone = fileURLToPath(new URL('../../standalone/server.js', import.meta.url));
const sandbox = '(version 1)(allow default)(deny network-outbound)' +
  '(allow network-outbound (remote ip "localhost:*"))';

export function matches(reply, status, error) {
  return reply.status === status && !reply.setCookie &&
    reply.mime?.split(';', 1)[0] === 'application/json' &&
    Object.keys(reply.body).length === 1 && reply.body.error === error;
}

export function rateContracts(replies) {
  const accepted = replies.length === budget + 1 &&
    replies.slice(0, budget).every(reply => matches(reply, 409, missing));
  return { boundary: accepted, over: accepted && matches(replies[budget], 429, throttled) };
}

function fixtureEnvironment(home) {
  return {
    HOME: home, PATH: '/usr/bin:/bin', LC_ALL: 'C',
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
  };
}

async function configuredRex(root, socket, marker, opens) {
  const source = join(root, 'source');
  const worktree = join(root, 'worktree');
  await mkdir(source);
  await writeFile(join(source, 'fixture.txt'), 'Fictional monitor worktree\n');
  const git = (...args) => execFileSync('/usr/bin/git', [
    '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false',
    '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args,
  ], { cwd: source, env: fixtureEnvironment(root), encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  git('init', '-q');
  git('add', 'fixture.txt');
  git('commit', '-qm', 'Fixture');
  git('worktree', 'add', '--quiet', '--detach', worktree);

  const binary = join(root, 'rex-fixture.cjs');
  await writeFile(binary, `#!${process.execPath}
    const { writeFileSync, appendFileSync } = require('node:fs');
    const args = process.argv.slice(2);
    const same = (actual, expected) => JSON.stringify(actual) === JSON.stringify(expected);
    const session = ${JSON.stringify(unpublishedAttempt.session)};
    const { window, block } = ${JSON.stringify(pane)};
    if (same(args, ['window', 'new', '--help'])) {
      console.log('--shell --cwd --json --session --focus');
      process.exit();
    }
    const prefix = ['-S', ${JSON.stringify('unix://' + socket)}, '--autostart=false'];
    if (same(args, [...prefix, 'session', 'inspect', session, '--json'])) {
      console.log(JSON.stringify({ session_id: session, windows: [{ window_id: window, focused_block_id: block }] }));
      process.exit();
    }
    const open = [...prefix, 'window', 'new', '-s', session, '--focus=false', '--shell=none',
      '--json', '--cwd', ${JSON.stringify(worktree)}, 'VERITAS', '--',
      process.execPath, ${JSON.stringify(viewer)}, '--monitor'];
    if (same(args.slice(0, -1), open) && /^[a-f0-9-]{36}$/.test(args.at(-1))) {
      appendFileSync(${JSON.stringify(opens)}, args.at(-1) + '\\n', { mode: 0o600 });
      console.log(JSON.stringify({ window_id: window, block_ids: [block] }));
      process.exit();
    }
    writeFileSync(${JSON.stringify(marker)}, 'Unexpected terminal command');
    process.exitCode = 2;
  `, { mode: 0o700 });
  return JSON.stringify({ binary, socket, worktree, revision: git('rev-parse', 'HEAD') });
}

async function start(root, binary, mode, configured, endpoint) {
  const dir = join(root, mode);
  await mkdir(dir, { mode: 0o700 });
  const data = join(dir, 'data');
  const command = binary ?? process.execPath;
  const args = binary ? ['serve', '--data', data, '--port', '0'] : [standalone];
  // Node runs its own sandbox-exec for the linked checkout. macOS rejects
  // nesting those profiles. The reference uses only this fixture's private
  // Git repository, fake CLI, local socket and loopback model.
  assert.match(endpoint, /^http:\/\/127\.0\.0\.1:\d+\/model$/);
  const wrap = binary || !configured;
  const child = spawn(wrap ? '/usr/bin/sandbox-exec' : command,
    wrap ? ['-p', sandbox, command, ...args] : args, {
    cwd: dir, stdio: ['ignore', 'pipe', 'ignore'],
    env: {
      ...fixtureEnvironment(dir), PORT: '0', VERITAS_DATA: data, VERITAS_MODEL_URL: endpoint,
      ...(binary ? { VERITAS_NATIVE_LOOPBACK_CHAT: '1' } : {}),
      ...(configured ? (binary ? { VERITAS_SYNTHETIC_REX: '1' } : { VERITAS_REX_VIEWER: configured }) : {}),
    },
  });
  const closed = new Promise(resolve => {
    child.once('error', () => resolve());
    child.once('close', () => resolve());
  });
  const output = createInterface({ input: child.stdout });
  async function stop() {
    child.kill();
    const kill = setTimeout(() => child.kill('SIGKILL'), 3000);
    try { await closed; } finally { clearTimeout(kill); }
  }
  let timer;
  try {
    const bound = new Promise(resolve => output.on('line', line => {
      const match = /^VERITAS listening at (http:\/\/127\.0\.0\.1:[1-9]\d{0,4})$/.exec(line);
      if (match) resolve(match[1]);
    }));
    const timeout = new Promise(resolve => { timer = setTimeout(resolve, 10000); });
    const origin = await Promise.race([bound, closed, timeout]);
    assert.equal(typeof origin, 'string', 'Isolated monitor service failed to start.');
    return { origin, stop };
  } catch (error) {
    await stop();
    throw error;
  } finally {
    clearTimeout(timer);
    output.close();
    child.stdout.resume();
  }
}

function browser(origin) {
  let cookie, actor, workspace;
  return async (path, input) => {
    const method = input === undefined ? 'GET' : 'POST';
    const reply = await fetch(origin + path, {
      method, redirect: 'manual', signal: AbortSignal.timeout(10000),
      headers: { origin, ...(cookie ? { cookie, 'x-veritas-user': actor } : {}),
        ...(workspace ? { 'x-veritas-workspace': workspace } : {}),
        ...(input === undefined ? {} : { 'content-type': 'application/json' }) },
      ...(input === undefined ? {} : { body: JSON.stringify(input) }),
    });
    const mime = reply.headers.get('content-type');
    const text = await reply.text();
    const body = mime?.startsWith('application/json') && text ? sentence(reply.status, JSON.parse(text)) : {};
    const setCookie = reply.headers.get('set-cookie');
    if (setCookie) {
      cookie = setCookie.split(';', 1)[0];
      actor = body.actor ?? actor;
    }
    if (path === '/api/state' && reply.ok) workspace = body.workspace;
    return { status: reply.status, body, mime, setCookie: Boolean(setCookie), actor };
  };
}

const credentials = role => ({
  username: 'fixture-' + role,
  name: 'Fictional ' + role,
  password: 'Fictional monitor account passphrase for ' + role,
});

function success(reply, operation) {
  assert.equal(reply.status, 200, operation);
  return reply.body;
}

async function state(client, role) {
  const snapshot = success(await client('/api/state'), 'Read authenticated workspace state.');
  assert.equal(snapshot.accounts?.[snapshot.slot]?.role, role, 'Match the intended account role.');
  return snapshot;
}

async function openMonitor(owner, snapshot) {
  const task = 7;
  const threadId = randomUUID();
  const requestId = randomUUID();
  success(await owner('/api/save', {
    name: credentials('owner').name, mutation: randomUUID(),
    revision: snapshot.revision, version: snapshot.version,
    data: {
      ...snapshot.shared, ...snapshot.prefs, projects: ['Fixture project'], types: ['Work'],
      tasks: [{ id: task, p: 0, s: 0, type: 0, bin: '', title: 'Fixture task', desc: '', date: '',
        priority: 2, owner: -1, reviewer: -1, events: [], checks: [], minutes: 0, output: '' }],
      templates: [], messages: [],
      chats: [{ id: threadId, task, project: 0, title: 'Fixture chat', messages: [] }],
    },
  }), 'Save task and linked chat.');
  const engine = 'Veritas';
  const { revision: previewRevision, providerRevision } = success(
    await owner('/api/agent/controls', { action: 'preview', engine }), 'Review local model request.');
  assert.ok(Number.isInteger(previewRevision));
  const launch = success(await owner('/api/agent/launch', {
    task, threadId, requestId, mode: 'start', engine, previewRevision, providerRevision,
    messages: [{ role: 'user', content: message }],
  }), 'Launch the inert loopback model.');
  const { attemptId, queueId } = launch;
  assert.ok(attemptId && queueId);
  let receipt;
  for (let count = 0; count < 40; count++) {
    receipt = success(await owner('/api/agent/status', { attemptId, queueId, requestId, threadId }),
      'Read the current attempt.');
    if (receipt.status === 'completed') break;
    assert.ok(['running', 'queued'].includes(receipt.status), 'Wait for the inert model reply.');
    await pause(25);
  }
  assert.ok(receipt.status === 'completed' && receipt.reply === modelReply, 'Confirm the inert model reply.');
  const { current } = success(await owner('/api/agent/attempts', { task }), 'Find the current task attempt.');
  assert.match(current.ref, /^[a-f0-9]{64}$/);
  const reply = await owner(route, { task, ref: current.ref, session: unpublishedAttempt.session });
  return { reply, attemptId };
}

async function exercise(root, binary, engine, selected, configured, endpoint, opens) {
  const positive = selected.includes(valid);
  const mode = positive ? 'positive' : configured ? 'active' : 'inactive';
  const service = await start(root, binary, engine + '-' + mode, configured, endpoint);
  try {
    const owner = browser(service.origin);
    const setup = await owner('/api/setup', credentials('owner'));
    success(setup, 'Set up owner.');
    assert.ok(setup.setCookie && setup.actor, 'Use an authenticated owner cookie.');
    const snapshot = await state(owner, 'owner');
    assert.ok(snapshot.engines?.length > 0, 'Isolated loopback model must be configured.');
    const observe = (name, reply, contract) => ({
      case: name, engine, method: 'POST', httpStatus: reply.status, contract,
      fixture: 'authorized-collect.py',
    });

    if (positive) {
      const { reply, attemptId } = await openMonitor(owner, snapshot);
      const { window, block, synthetic, status } = reply.body;
      let opened;
      if (binary) {
        opened = synthetic === true && status === 'finished';
      } else {
        const attempts = await readFile(opens, 'utf8').catch(error => {
          if (error.code !== 'ENOENT') throw error;
          return '';
        });
        opened = window === pane.window && block === pane.block && attempts === attemptId + '\n';
      }
      return [observe(valid, reply, reply.status === 200 && !reply.setCookie &&
        reply.mime?.split(';', 1)[0] === 'application/json' && opened &&
        /^window:[a-f0-9-]{36}$/.test(window) && /^block:[a-f0-9-]{36}$/.test(block))];
    }

    if (!configured) {
      const reply = await owner(route, unpublishedAttempt);
      return [observe(unavailable, reply, matches(reply, 403, denied))];
    }

    const checkRate = selected.includes(boundary) || selected.includes(over);
    const replies = [];
    // One otherwise-authorized lookup proves the adapter is enabled. For
    // rate cases this also counts as the first of the owner's 20 attempts.
    replies.push(await owner(route, unpublishedAttempt));
    const outputs = [];
    for (const role of roles) {
      const name = slug(role, 'role-denied');
      if (!selected.includes(name)) continue;
      const invitation = success(await owner('/api/invite', { label: 'Fictional ' + role }), 'Invite account.');
      assert.ok(invitation.code, 'Issue a local invitation.');
      const peer = browser(service.origin);
      const joined = await peer('/api/join', { ...credentials(role), code: invitation.code });
      success(joined, 'Join disposable workspace.');
      assert.ok(joined.setCookie && joined.actor && joined.actor !== setup.actor, 'Use a distinct account cookie.');
      if (role !== 'member') {
        success(await owner('/api/role', { id: joined.actor, previous: 'member', role }), 'Set account role.');
      }
      await state(peer, role);
      const reply = await peer(route, unpublishedAttempt);
      outputs.push(observe(name, reply, matches(replies[0], 409, missing) && matches(reply, 403, denied)));
    }
    if (checkRate) {
      for (let index = 1; index <= budget; index++) replies.push(await owner(route, unpublishedAttempt));
      const contracts = rateContracts(replies);
      if (selected.includes(boundary)) outputs.push(observe(boundary, replies[budget - 1], contracts.boundary));
      if (selected.includes(over)) outputs.push(observe(over, replies[budget], contracts.over));
    }
    return outputs;
  } finally {
    await service.stop();
  }
}

export async function capture(native, selected) {
  assert.ok(Array.isArray(selected) && new Set(selected).size === selected.length && selected.every(supports),
    'Unknown or duplicate monitor case.');
  if (!selected.length) return [];
  assert.equal(process.platform, 'darwin', 'This fixture requires the macOS loopback sandbox.');
  const root = await realpath(await mkdtemp('/tmp/veritas-monitor-'));
  const socket = join(root, 'rex.sock');
  const marker = join(root, 'unexpected-terminal-command');
  const opens = join(root, 'monitor-opens');
  let modelCalls = 0;
  let modelMismatches = 0;
  let socketCalls = 0;
  const model = createServer(async (request, response) => {
    modelCalls++;
    let text = '';
    try {
      for await (const chunk of request.setEncoding('utf8')) text += chunk;
      if (!selected.includes(valid) || request.method !== 'POST' || request.url !== '/model' ||
        JSON.parse(text).messages.at(-1).content !== message) throw Error('Unexpected loopback request');
      response.writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ choices: [{ message: { content: modelReply } }] }));
    } catch {
      modelMismatches++;
      response.writeHead(503).end();
    }
  });
  const terminal = createSocket(connection => {
    socketCalls++;
    connection.destroy();
  });
  try {
    model.listen(0, '127.0.0.1');
    terminal.listen(socket);
    await Promise.all([once(model, 'listening'), once(terminal, 'listening')]);
    const endpoint = 'http://127.0.0.1:' + model.address().port + '/model';
    const active = selected.filter(name => name !== unavailable && name !== valid);
    const configured = active.length || selected.includes(valid)
      ? await configuredRex(root, socket, marker, opens) : undefined;
    const outcomes = [];
    for (const [engine, binary] of [['node', undefined], ['native', await realpath(native)]]) {
      if (active.length) outcomes.push(...await exercise(root, binary, engine, active, configured, endpoint));
      if (selected.includes(valid)) {
        const before = modelCalls;
        outcomes.push(...await exercise(root, binary, engine, [valid], configured, endpoint, opens));
        assert.equal(modelCalls - before, 1, 'Only the approved launch calls the inert loopback model.');
      }
      if (selected.includes(unavailable)) {
        outcomes.push(...await exercise(root, binary, engine, [unavailable], undefined, endpoint));
      }
    }
    assert.equal(modelCalls, selected.includes(valid) ? 2 : 0, 'Only the two setup launches may call the inert model.');
    assert.equal(modelMismatches, 0, 'All loopback model requests must match the fixture.');
    if (!selected.includes(valid)) await assert.rejects(stat(opens), { code: 'ENOENT' });
    assert.equal(socketCalls, 0, 'Monitor probes must not connect to a terminal.');
    await assert.rejects(stat(marker), { code: 'ENOENT' }, 'Monitor probes must not issue a terminal command.');
    return outcomes;
  } finally {
    model.closeAllConnections();
    await Promise.all([model, terminal].map(server => new Promise(resolve => server.close(resolve))));
    await rm(root, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const [binary, raw] = process.argv.slice(2);
  assert.ok(binary && raw, 'Supply the native executable and a JSON array of case identifiers.');
  console.log(JSON.stringify(await capture(binary, JSON.parse(raw))));
}
