// Verify task reservations and shared agent status with a disposable loopback stub.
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
const taskId = 17;
const reservation = 'Finish or cancel the agent session before moving or archiving this task.';
const invalidNotice = 'Check the project and the selected agent session before sharing its status.';

function localApi(client) {
  return async (action, body, status = 200, error) => {
    const result = expect(await client.call(action, body, { remote: false }), status, action);
    if (error) assert.equal(result.error, error, action);
    return result;
  };
}

async function until(read, condition, description) {
  for (let index = 0; index < 200; index++) {
    const result = await read();
    if (condition(result)) return result;
    await pause(25);
  }
  assert.fail(description);
}

function loopback() {
  const jobs = new Map();
  const calls = [];
  const server = createServer(async (request, response) => {
    const closed = once(response, 'close');
    closed.catch(() => {});
    try {
      let body = '';
      for await (const chunk of request.setEncoding('utf8')) body += chunk;
      assert.equal(request.method, 'POST');
      assert.equal(request.url, '/v1/chat/completions');
      const prompt = JSON.parse(body).messages.at(-1).content;
      assert.equal(typeof prompt, 'string');
      calls.push(prompt);
      jobs.set(prompt, {
        closed,
        flushHeaders() {
          response.writeHead(200, { 'content-type': 'application/json' });
          response.flushHeaders();
        },
        reply() {
          response.writeHead(200, { 'content-type': 'application/json' })
            .end(JSON.stringify({ choices: [{ message: { content: 'Fictional result for ' + prompt } }] }));
        },
      });
    } catch {
      response.writeHead(503).end();
    }
  });
  return {
    server, calls,
    wait: prompt => until(() => jobs.get(prompt), Boolean, 'The expected loopback request did not start.'),
  };
}

async function verify(root, tag, binary) {
  const fixture = await workspaceFixture(root, tag, binary);
  const owner = localApi(fixture.client());
  const other = localApi(fixture.client());
  const model = loopback();
  const threadId = randomUUID();
  const title = 'Fictional linked task';
  const savedTask = {
    id: taskId, p: 0, s: 0, type: 0, bin: '', title, desc: '', date: '',
    priority: 2, owner: 0, reviewer: -1, events: [], checks: [], minutes: 0,
  };
  const state = who => who('state');
  function saveInput(snapshot, data) {
    return {
      workspace: snapshot.workspace, revision: snapshot.revision, version: snapshot.version,
      mutation: randomUUID(), name: fixture.login.name, data,
    };
  }

  async function launch(label, { attached = true, status = 200 } = {}) {
    const review = await owner('agent/controls', { action: 'preview', engine });
    if (binary) assert.match(review.providerRevision, /^[a-f0-9]{64}$/);
    const requestId = randomUUID();
    const thread = attached ? threadId : randomUUID();
    const receipt = await owner('agent/launch', {
      requestId, threadId: thread, ...(attached ? { task: taskId } : {}),
      engine, mode: 'start', messages: [{ role: 'user', content: label }],
      previewRevision: review.revision, providerRevision: review.providerRevision,
    }, status);
    assert.equal(receipt.status, status === 201 ? 'queued' : 'running');
    const { queueId, attemptId } = receipt;
    assert.ok(queueId && attemptId);
    return { requestId, threadId: thread, queueId, attemptId };
  }

  async function complete(key, label) {
    const job = await model.wait(label);
    job.reply();
    const receipt = await until(() => owner('agent/status', key), result => result.status !== 'running',
      'Expected the attached attempt to settle.');
    assert.equal(receipt.status, 'completed');
    assert.equal(receipt.reply, 'Fictional result for ' + label);
    return receipt;
  }

  async function attempts(who = owner) {
    return who('agent/attempts', { task: taskId });
  }

  async function holder(expected) {
    const current = await until(async () => (await state(owner)).holders?.[taskId],
      item => item?.state === expected, 'Expected owner task holder state ' + expected + '.');
    assert.equal(current.agent, engine);
    assert.match(current.session, /^[a-f0-9]{10}$/);
  }

  async function assertReservation(key, expectedStatus) {
    assert.equal((await owner('agent/status', key)).status, expectedStatus);
    const snapshot = await state(owner);
    const board = { ...snapshot.shared, ...snapshot.prefs };
    const source = board.tasks[0];
    for (const changes of [
      { tasks: [{ ...source, p: 1 }] },
      { archived: [0] },
      { tasks: [{ ...source, bin: 'archive', archivedAt: Date.now() }] },
    ]) {
      await owner('save', saveInput(snapshot, { ...board, ...changes }), 409, reservation);
    }
    const after = await state(owner);
    assert.equal(after.revision, snapshot.revision);
    assert.deepEqual(after.shared, snapshot.shared);
  }

  async function verifiedNotice(key, prompt) {
    const receipt = await complete(key, prompt);
    const { current, reply } = await attempts();
    assert.equal(current.status, 'completed');
    assert.equal(current.model, 'local');
    assert.equal(reply, receipt.reply);
    assert.match(current.ref, /^[a-f0-9]{64}$/);
    return { ref: current.ref, project: 0, status: current.status };
  }

  try {
    model.server.listen(0, '127.0.0.1');
    await once(model.server, 'listening');
    await fixture.start({
      teamMode: false, harness: 'http://127.0.0.1:' + model.server.address().port + '/v1/chat/completions',
    });
    await owner('setup', fixture.login);
    const initial = await state(owner);
    assert.ok(initial.engines.includes(engine));
    await owner('save', saveInput(initial, {
      ...initial.prefs, projects: ['Fixture source', 'Fixture destination'], types: ['Task'],
      tasks: [savedTask], templates: [], messages: [],
      chats: [{ id: threadId, task: taskId, project: 0, title, messages: [] }],
    }));
    await other('login', fixture.login);

    const blocker = await launch('Detached fixture blocker', { attached: false });
    await model.wait('Detached fixture blocker');
    const queued = await launch('Queued task fixture', { status: 201 });
    await holder('Queued');
    await assertReservation(queued, 'queued');
    assert.equal((await owner('agent/cancel', queued)).status, 'cancelled');
    await holder('Released');
    const cancelled = await attempts();
    assert.equal(cancelled.current.status, 'cancelled');
    await complete(blocker, 'Detached fixture blocker');
    assert.equal((await owner('agent/status', queued)).status, 'cancelled');

    const running = await launch('Running task fixture');
    const held = await model.wait('Running task fixture');
    await holder('Working');
    held.flushHeaders();
    await holder('Waiting');
    await assertReservation(running, 'running');
    assert.equal((await owner('agent/cancel', running)).status, 'cancelled');
    await withDeadline(held.closed, 'close the cancelled attached response');
    await holder('Released');

    const firstPrompt = 'Fixture private first conversation';
    const first = await verifiedNotice(await launch(firstPrompt), firstPrompt);
    const secondPrompt = 'Fixture private second conversation';
    const second = await verifiedNotice(await launch(secondPrompt), secondPrompt);
    assert.notEqual(first.ref, second.ref);
    assert.deepEqual((await attempts(other)).items, [], 'Another owner session cannot inspect the private attempt.');

    const input = (snapshot, agentNotices) => saveInput(snapshot, {
      ...snapshot.shared, ...snapshot.prefs, tasks: [{ ...snapshot.shared.tasks[0], agentNotices }],
    });
    const before = await state(owner);
    await owner('save', input(before, [{ ...first, status: 'failed' }]), 409, invalidNotice);
    await owner('save', input(before, [{ ...first, ref: '0'.repeat(64) }]), 409, invalidNotice);
    await other('save', input(await state(other), [first]), 409, invalidNotice);
    assert.equal((await state(owner)).revision, before.revision);

    const append = input(before, [first]);
    const saved = await owner('save', append);
    assert.equal(saved.revision, before.revision + 1);
    assert.deepEqual(await owner('save', append), saved, 'Identical mutation replay returns its original receipt.');
    const after = await state(owner);
    assert.deepEqual(after.shared.tasks[0], { ...before.shared.tasks[0], agentNotices: [first] });
    assert.equal(after.revision, saved.revision);
    for (const notices of [[first, first], [second], []]) {
      await owner('save', input(after, notices), 409, invalidNotice);
    }
    assert.deepEqual((await state(owner)).shared.tasks[0].agentNotices, [first]);

    const journal = await owner('history', { task: taskId });
    const entries = journal.rows.filter(row => row.delta.agentStatus);
    assert.equal(entries.length, 1);
    assert.deepEqual(entries[0].delta, { agentStatus: [null, 'completed'] });
    const serialized = JSON.stringify(journal);
    for (const content of [first.ref, second.ref, firstPrompt, secondPrompt, 'Fictional result for']) {
      assert.ok(!serialized.includes(content), 'Journal rows must omit private attempt references and conversation.');
    }
    assert.deepEqual(model.calls, ['Detached fixture blocker', 'Running task fixture', firstPrompt, secondPrompt]);
  } finally {
    await fixture.stop();
    model.server.closeAllConnections();
    await new Promise(resolve => model.server.close(resolve));
  }
  console.log(tag + ' PASS task holder states, model identity, session-bound notices, and sanitized history');
}

const [candidate] = process.argv.slice(2);
assert.ok(candidate === '--reference-only' || (candidate && isAbsolute(candidate)),
  'Choose --reference-only or supply an absolute path to the built vk binary.');
const root = await mkdtemp(join(tmpdir(), 'vk-owner-notices-'));
try {
  await verify(root, 'node');
  if (candidate !== '--reference-only') await verify(root, 'native', candidate);
} finally {
  await rm(root, { recursive: true, force: true });
}
