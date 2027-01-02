// Exercise persistent local admission with held responses from a loopback stub.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { expect, withDeadline, workspaceFixture } from './identity-support.mjs';

const engine = 'My harness';
const local = { remote: false };
const modes = ['start', 'follow-up', 'resume', 'fork', 'acp'];

async function until(read, ready, description) {
  for (let index = 0; index < 200; index++) {
    const result = await read();
    if (ready(result)) return result;
    await pause(25);
  }
  assert.fail(description);
}

function heldModel() {
  const calls = [];
  const jobs = new Map();
  const server = createServer(async (request, response) => {
    const closed = once(response, 'close');
    closed.catch(() => {});
    try {
      let text = '';
      for await (const chunk of request.setEncoding('utf8')) text += chunk;
      assert.equal(request.method, 'POST');
      assert.equal(request.url, '/v1/chat/completions');
      const { messages } = JSON.parse(text);
      const label = messages.at(-1).content;
      assert.equal(typeof label, 'string');
      calls.push(label);
      jobs.set(label, {
        closed,
        reply() {
          response.writeHead(200, { 'content-type': 'application/json' });
          response.end(JSON.stringify({ choices: [{ message: { content: 'Reply to ' + label } }] }));
        },
      });
    } catch {
      response.writeHead(503).end();
    }
  });
  return {
    server, calls,
    wait: label => until(() => jobs.get(label), Boolean, 'Expected a held fixture request.'),
  };
}

function api(client, requireProviderRevision = false) {
  return async (action, body, status = 200, error) => {
    const result = expect(await client.call(action, body, local), status, action);
    if (error) assert.equal(result.error, error, action);
    if (requireProviderRevision && action === 'agent/controls' && body?.action === 'preview') {
      assert.match(result.providerRevision, /^[a-f0-9]{64}$/);
    }
    return result;
  };
}

async function turn(call, label, mode = 'start') {
  const fresh = await call('agent/controls', { action: 'preview', engine });
  assert.ok(Number.isInteger(fresh.revision));
  if (fresh.providerRevision !== undefined) assert.match(fresh.providerRevision, /^[a-f0-9]{64}$/);
  return {
    requestId: randomUUID(), threadId: randomUUID(), mode, engine,
    messages: [{ role: 'user', content: label }],
    previewRevision: fresh.revision, providerRevision: fresh.providerRevision,
  };
}

function ticket(input, receipt) {
  assert.equal(receipt.threadId, input.threadId);
  assert.equal(receipt.mode, input.mode);
  assert.equal(receipt.agent, engine);
  assert.match(receipt.queueId, /^[a-f0-9-]{36}$/);
  assert.match(receipt.attemptId, /^[a-f0-9-]{36}$/);
  return { requestId: input.requestId, threadId: input.threadId,
    queueId: receipt.queueId, attemptId: receipt.attemptId };
}

async function enqueue(call, label, mode) {
  const input = await turn(call, label, mode);
  const receipt = await call('agent/launch', input, 201);
  assert.equal(receipt.status, 'queued');
  assert.ok(receipt.retryAfterMs > 0);
  assert.deepEqual(receipt.limitingScopes, [{ scope: 'global', scopeId: 'global' }]);
  return { input, receipt, key: ticket(input, receipt) };
}

async function complete(call, key, label, model) {
  const job = await model.wait(label);
  const running = await call('agent/status', key);
  assert.equal(running.status, 'running');
  assert.equal(running.attemptId, key.attemptId);
  job.reply();
  const done = await until(() => call('agent/status', key), result => result.status !== 'running',
    'Expected completion after releasing the loopback response.');
  assert.equal(done.status, 'completed');
  assert.equal(done.reply, 'Reply to ' + label);
  assert.equal(done.attemptId, key.attemptId);
  assert.equal(done.queueId, key.queueId);
  return done;
}

async function serialRestart({ fixture, owner, model, restart }) {
  const start = model.calls.length;
  const firstLabel = 'Held across restart';
  const first = await turn(owner, firstLabel);
  const firstReceipt = await owner('agent/launch', first);
  assert.equal(firstReceipt.status, 'running');
  const firstKey = ticket(first, firstReceipt);
  const held = await model.wait(firstLabel);

  const waiting = [];
  for (const mode of modes) {
    const item = await enqueue(owner, 'Mode ' + mode, mode);
    assert.deepEqual(await owner('agent/launch', item.input, 201), item.receipt,
      'A queued replay returns the originally admitted receipt.');
    waiting.push(item);
  }
  assert.equal(new Set(waiting.map(item => item.key.queueId)).size, modes.length);
  assert.equal(new Set(waiting.map(item => item.key.attemptId)).size, modes.length);
  const { input, key } = waiting[0];
  await owner('agent/launch', { ...input, messages: [{ role: 'user', content: 'Changed fixture' }] },
    409, 'Request ID already used for another message.');
  await owner('agent/status', { ...key, threadId: randomUUID() }, 404);
  await owner('agent/cancel', { ...key, attemptId: randomUUID() }, 404);
  const other = api(fixture.client());
  await other('login', fixture.login);
  await other('agent/status', key, 404);

  const cancelled = await enqueue(owner, 'Cancelled before dispatch', 'acp');
  await owner('agent/cancel', cancelled.input, 409, 'Both queue and attempt IDs are required.');
  assert.equal((await owner('agent/cancel', cancelled.key)).status, 'cancelled');
  assert.deepEqual(model.calls.slice(start), [firstLabel], 'All later turns wait behind the held first response.');

  await restart();
  await withDeadline(held.closed, 'close the interrupted fixture response');
  const interrupted = await owner('agent/status', firstKey);
  assert.equal(interrupted.status, 'interrupted');
  assert.ok(!interrupted.reply);
  assert.deepEqual(await owner('agent/launch', first), interrupted);
  for (const [index, item] of waiting.entries()) {
    const expected = 'Mode ' + item.input.mode;
    await model.wait(expected);
    for (const later of waiting.slice(index + 1)) {
      assert.equal((await owner('agent/status', later.key)).status, 'queued');
    }
    const done = await complete(owner, item.key, expected, model);
    assert.equal(done.mode, item.input.mode);
  }
  assert.equal((await owner('agent/status', cancelled.key)).status, 'cancelled');
  assert.deepEqual(model.calls.slice(start), [firstLabel, ...modes.map(mode => 'Mode ' + mode)],
    'Restart dispatches the remaining queue once in order.');
}

async function logout({ fixture, ownerClient, owner, model, restart }) {
  const start = model.calls.length;
  const running = await turn(owner, 'Held for logout');
  assert.equal((await owner('agent/launch', running)).status, 'running');
  const held = await model.wait('Held for logout');
  const waiting = await enqueue(owner, 'Revoked waiting request');
  const stale = api(fixture.client(ownerClient.session));
  await owner('logout', {});
  await stale('agent/status', waiting.key, 401);
  await restart();
  await withDeadline(held.closed, 'close the revoked fixture response');
  await stale('agent/status', waiting.key, 401);
  await owner('login', fixture.login);
  await owner('agent/status', waiting.key, 404);
  const fresh = await turn(owner, 'Replacement login');
  const receipt = await owner('agent/launch', fresh);
  await complete(owner, ticket(fresh, receipt), 'Replacement login', model);
  assert.deepEqual(model.calls.slice(start), ['Held for logout', 'Replacement login'],
    'The revoked session cannot dispatch queued work after restart.');
}

async function approvals({ fixture, owner, model }) {
  const start = model.calls.length;
  const controls = 'agent/controls';
  const read = () => owner(controls, { action: 'read' });
  const initial = await read();
  const config = await owner(controls, {
    action: 'configure', revision: initial.revision, approve: true, hard: true, limit: 1, profiles: {},
  });
  assert.equal(config.approve, true);
  assert.equal(config.used, 0);
  const rejected = await enqueue(owner, 'Decline held request');
  const other = api(fixture.client());
  await other('login', fixture.login);
  const reject = { action: 'reject', attempt: rejected.key.attemptId };
  await other(controls, reject, 409, 'Request changed. Refresh the queue.');
  await owner(controls, reject);
  assert.equal((await owner('agent/status', rejected.key)).status, 'cancelled');
  assert.equal((await read()).used, 0, 'Rejecting a held request must not spend allowance.');

  const accepted = await enqueue(owner, 'Approve held request');
  const held = await read();
  assert.equal(held.waiting.length, 1);
  assert.deepEqual(held.waiting[0], {
    attempt: accepted.key.attemptId, engine, task: null, preview: 'Approve held request', approved: false,
  });
  assert.equal(held.used, 0);
  const approve = { action: 'approve', attempt: accepted.key.attemptId };
  await other(controls, approve, 409, 'Request changed. Refresh the queue.');
  assert.equal((await read()).waiting[0].approved, false);
  assert.equal(model.calls.length, start, 'Held or rejected work cannot dispatch before approval.');
  await owner(controls, approve);
  await model.wait('Approve held request');
  await owner(controls, approve, 409, 'Request changed. Refresh the queue.');
  await complete(owner, accepted.key, 'Approve held request', model);
  await owner(controls, approve, 409, 'Request changed. Refresh the queue.');
  await owner('agent/launch', await turn(owner, 'Exhausted hard cap'), 429, 'Monthly run limit reached.');
  const spent = await read();
  assert.equal(spent.used, 1);
  assert.deepEqual(spent.waiting, []);
  assert.deepEqual(model.calls.slice(start), ['Approve held request']);
}

async function verify(root, tag, binary) {
  const model = heldModel();
  try {
    model.server.listen(0, '127.0.0.1');
    await once(model.server, 'listening');
    const harness = 'http://127.0.0.1:' + model.server.address().port + '/v1/chat/completions';
    for (const scenario of [serialRestart, logout, approvals]) {
      const fixture = await workspaceFixture(root, tag + '-' + scenario.name, binary);
      const start = () => fixture.start({ teamMode: false, harness });
      const restart = async () => {
        await fixture.stop('SIGKILL');
        await start();
      };
      const ownerClient = fixture.client();
      const owner = api(ownerClient, Boolean(binary));
      try {
        await start();
        await owner('setup', fixture.login);
        assert.ok((await owner('state')).engines.includes(engine));
        await scenario({ fixture, ownerClient, owner, model, restart });
      } finally {
        await fixture.stop();
      }
    }
  } finally {
    model.server.closeAllConnections();
    await new Promise(resolve => model.server.close(resolve));
  }
  console.log(tag + ' PASS serial queue, five modes, restart, logout, owner approvals and hard cap');
}

const [candidate] = process.argv.slice(2);
assert.ok(candidate === '--reference-only' || (candidate && isAbsolute(candidate)),
  'Choose --reference-only or supply an absolute path to the built vk binary.');
const root = await mkdtemp(join(tmpdir(), 'vk-owner-queue-'));
try {
  await verify(root, 'node');
  if (candidate !== '--reference-only') await verify(root, 'native', candidate);
} finally {
  await rm(root, { recursive: true, force: true });
}
