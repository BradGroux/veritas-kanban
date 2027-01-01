// Compare the published stdin ticket flow through each actual CLI and server.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { constants } from 'node:fs';
import { lstat, mkdtemp, open, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { expect, withDeadline, workspaceFixture } from './identity-support.mjs';

const entry = fileURLToPath(new URL('../../standalone/vk.js', import.meta.url));
const modes = ['start', 'follow-up', 'resume', 'fork', 'acp'];
const combinations = ['node-node', 'node-native', 'native-node', 'native-native'];
const uuid = /^[a-f0-9-]{36}$/;
const local = { remote: false };

function turn(label, mode = 'start') {
  return { requestId: randomUUID(), threadId: randomUUID(), mode, engine: 'My harness',
    messages: [{ role: 'user', content: label }] };
}

async function waitFor(read, condition, label) {
  const deadline = Date.now() + 8000;
  do {
    const value = await read();
    if (condition(value)) return value;
    await pause(25);
  } while (Date.now() < deadline);
  assert.fail(label);
}

async function withModel(run) {
  const calls = [];
  const requests = new Map();
  const model = createServer(async (request, response) => {
    const closed = once(response, 'close');
    closed.catch(() => {});
    try {
      assert.equal(request.method, 'POST');
      assert.equal(request.url, '/v1/chat/completions');
      assert.equal(request.headers.authorization, undefined);
      let bytes = '';
      for await (const data of request.setEncoding('utf8')) bytes += data;
      const label = JSON.parse(bytes).messages.at(-1).content;
      assert.equal(typeof label, 'string');
      calls.push(label);
      requests.set(label, {
        closed,
        release() {
          response.writeHead(200, { 'Content-Type': 'application/json' });
          response.end(JSON.stringify({ choices: [{ message: { content: 'Fixture reply to ' + label } }] }));
        },
      });
    } catch {
      response.writeHead(503).end();
    }
  });
  try {
    model.listen(0, '127.0.0.1');
    await once(model, 'listening');
    return await run({ calls, address: `http://127.0.0.1:${model.address().port}/v1/chat/completions`,
      wait: label => waitFor(() => requests.get(label), Boolean, 'Expected held request ' + label) });
  } finally {
    model.closeAllConnections();
    await new Promise(resolve => model.close(resolve));
  }
}

function cli(entrypoint, native, env) {
  return async (args, input, failure) => {
    const command = native ?? process.execPath;
    const argv = native ? args : [entrypoint, ...args];
    const child = spawn(command, argv, {
      cwd: env.HOME, env, stdio: 'pipe', signal: AbortSignal.timeout(12000),
    });
    const completed = once(child, 'close');
    const output = Promise.all([child.stdout, child.stderr].map(async stream => {
      let text = '';
      for await (const part of stream.setEncoding('utf8')) {
        if (text.length + part.length > 128 * 1024) {
          child.kill('SIGKILL');
          throw Error('Unexpected CLI output length.');
        }
        text += part;
      }
      return text;
    }));
    child.stdin.on('error', () => {});
    child.stdin.end(typeof input === 'string' ? input : input === undefined ? undefined : JSON.stringify(input));
    const [[code], [stdout, stderr]] = await Promise.all([completed, output]);
    const commandLabel = args.slice(0, 2).join(' ');
    assert.ok(!/vk7(?:_[^= ]+)?=[a-zA-Z0-9_-]{43}|Fictional operator phrase/.test(stdout + stderr),
      'CLI output exposed session material.');
    if (failure) {
      assert.equal(code, failure.code, commandLabel + ' must fail with the expected exit status.');
      assert.equal(stdout, '', commandLabel + ' must leave stdout empty on failure.');
      assert.match(stderr, failure.error);
      return;
    }
    assert.equal(code, 0, commandLabel + ' failed.');
    return stdout.trim() ? JSON.parse(stdout) : null;
  };
}

async function readSession(path, origin, workspace, server) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const state = await file.stat();
    assert.ok(state.isFile() && state.uid === process.getuid() && state.nlink === 1
      && (state.mode & 0o777) === 0o600 && state.size <= 4096, 'Expected a private session file.');
    const raw = await file.readFile('utf8');
    const doc = JSON.parse(raw);
    assert.deepEqual(Object.keys(doc).sort(), ['actor', 'cookie', 'origin', 'workspace']);
    assert.equal(doc.origin, origin);
    assert.equal(doc.workspace, workspace);
    assert.match(doc.actor, uuid);
    const cookieName = server === 'native' ? 'vk7_preview_' + workspace.replaceAll('-', '') : 'vk7';
    assert.ok(new RegExp(`^${cookieName}=[a-zA-Z0-9_-]{43}$`).test(doc.cookie), 'Session cookie is scoped to the server.');
    return raw;
  } finally {
    await file.close();
  }
}

function identity(receipt, input) {
  assert.match(receipt.queueId, uuid);
  assert.match(receipt.attemptId, uuid);
  assert.equal(receipt.threadId, input.threadId);
  assert.equal(receipt.agent, input.engine);
  assert.equal(receipt.mode, input.mode);
}

function sameTicket(after, before) {
  for (const field of ['queueId', 'attemptId', 'threadId', 'agent', 'mode', 'enqueuedAt']) {
    assert.equal(after[field], before[field], 'Ticket field changed: ' + field);
  }
}

async function compare(root, native, combination) {
  const [client, server] = combination.split('-');
  const fixture = await workspaceFixture(root, combination, server === 'native' ? native : undefined);
  await withModel(async model => {
    const start = () => fixture.start({ teamMode: false, harness: model.address });
    try {
      await start();
      assert.match(fixture.origin, /^http:\/\/127\.0\.0\.1:[1-9]\d*$/);
      const origin = fixture.origin;
      const owner = fixture.client();
      expect(await owner.call('setup', fixture.login, local), 200, 'Setup fixture owner.');
      const state = expect(await owner.call('state', undefined, local), 200, 'Read fixture workspace.');
      const session = join(root, combination + '-cli-session');
      const env = { PORT: new URL(origin).port, HOME: root, TMPDIR: root, PATH: '', VERITAS_LINK_SESSION: session };
      const run = cli(entry, client === 'native' ? native : undefined, env);
      const call = (route, doc, failure) => run(['api', 'agent/' + route, '--stdin'], doc, failure);
      await run(['login', fixture.login.username], fixture.login.password);
      const initialSession = await readSession(session, origin, state.workspace, server);
      const first = turn('Hold through restart');
      const firstReceipt = await call('launch', first);
      identity(firstReceipt, first);
      assert.equal(firstReceipt.status, 'running');
      const firstCall = await model.wait('Hold through restart');

      const queued = [];
      for (const mode of modes) {
        const input = turn('Mode ' + mode, mode);
        const receipt = await call('launch', input);
        identity(receipt, input);
        assert.equal(receipt.status, 'queued');
        assert.ok(receipt.retryAfterMs > 0);
        assert.deepEqual(receipt.limitingScopes, [{ scope: 'global', scopeId: 'global' }]);
        assert.equal(receipt.reply, undefined);
        assert.deepEqual(await call('launch', input), receipt);
        queued.push({ input, receipt, lookup: { ...input, ...receipt } });
      }
      assert.equal(new Set(queued.map(item => item.receipt.queueId)).size, modes.length);
      assert.equal(new Set(queued.map(item => item.receipt.attemptId)).size, modes.length);
      await call('launch', { ...queued[0].input, messages: [{ role: 'user', content: 'Changed request' }] },
        { code: 3, error: /Request ID already used for another message/ });
      const cancelled = turn('Never dispatch', 'acp');
      const cancelledReceipt = await call('launch', cancelled);
      assert.equal(cancelledReceipt.status, 'queued');
      const cancellation = { ...cancelled, ...cancelledReceipt };
      const stopped = await call('cancel', cancellation);
      assert.equal(stopped.status, 'cancelled');
      sameTicket(stopped, cancelledReceipt);
      assert.deepEqual(model.calls, ['Hold through restart']);

      await fixture.stop('SIGKILL');
      await start();
      assert.ok(await readSession(session, origin, state.workspace, server) === initialSession,
        'Service restart must preserve the original CLI session.');
      await withDeadline(firstCall.closed, 'Close original model request');
      const interrupted = await call('status', { ...first, ...firstReceipt });
      assert.equal(interrupted.status, 'interrupted');
      sameTicket(interrupted, firstReceipt);
      assert.equal(interrupted.reply, undefined);
      for (const [index, item] of queued.entries()) {
        const label = 'Mode ' + item.input.mode;
        const modelCall = await model.wait(label);
        const running = await call('status', item.lookup);
        assert.equal(running.status, 'running');
        assert.equal(running.revision, item.receipt.revision + 1);
        assert.equal(running.retryAfterMs, undefined);
        assert.equal(running.reply, undefined);
        sameTicket(running, item.receipt);
        const next = queued[index + 1];
        if (next) {
          const waiting = await call('status', next.lookup);
          assert.equal(waiting.status, 'queued');
          sameTicket(waiting, next.receipt);
        }
        assert.equal(model.calls.length, index + 2);
        modelCall.release();
        const finished = await waitFor(() => call('status', item.lookup), reply => reply.status !== 'running', 'Complete ' + label);
        assert.equal(finished.status, 'completed');
        assert.equal(finished.revision, running.revision + 1);
        assert.equal(finished.reply, 'Fixture reply to ' + label);
        sameTicket(finished, item.receipt);
        assert.deepEqual(await call('launch', item.input), finished);
      }
      assert.deepEqual(await call('status', cancellation), stopped);
      assert.deepEqual(model.calls, ['Hold through restart', ...modes.map(mode => 'Mode ' + mode)]);
      await run(['logout']);
      await assert.rejects(lstat(session), { code: 'ENOENT' });
    } finally {
      await fixture.stop();
    }
  });
  console.log(JSON.stringify({ client, server, modes, interrupted: 1, cancelled: 1, completed: modes.length }));
}

const [native, ...selected] = process.argv.slice(2);
assert.ok(native && isAbsolute(native) && selected.every(item => combinations.includes(item))
  && new Set(selected).size === selected.length,
  'Supply an absolute vk binary and optional client-server pairs: ' + combinations.join(', '));
const root = await mkdtemp(join(tmpdir(), 'vk-cli-queue-'));
try {
  for (const combination of selected.length ? selected : combinations) await compare(root, native, combination);
} finally {
  await rm(root, { recursive: true, force: true });
}
