// Compare legacy empty probes using disposable hosts and inert local inputs.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import test from 'node:test';
import { setTimeout as pause } from 'node:timers/promises';
import { expect, workspaceFixture } from './identity-support.mjs';

const binary = process.env.VERITAS_TEST_NATIVE;
assert.ok(binary && isAbsolute(binary), 'Set VERITAS_TEST_NATIVE to the absolute vk path.');
const local = { remote: false };
const syntheticHeader = { 'x-veritas-worker': 'fictional-worker-key' };
const agentPaths = ['agent/status', 'agent/cancel'];
const empty = [
  ...agentPaths.map((path) => [path, 503, 'No local agent configured.', {}]),
  ['recordings', 404, 'Unknown workspace.', {}],
  ['connections/worker', 403, 'Worker unavailable.', {}],
  ['connections/worker', 403, 'Use the local worker endpoint.', syntheticHeader],
];

async function sandbox(t) {
  const root = await mkdtemp(join(tmpdir(), 'vk-empty-route-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

async function request(client, path, data, status = 200) {
  return expect(await client.call(path, data, local), status, path);
}

async function taskFixture(host, owner) {
  await request(owner, 'setup', host.login);
  const { workspace, revision, version, prefs } = await request(owner, 'state');
  await request(owner, 'save', {
    workspace, revision, version, name: host.login.name, mutation: randomUUID(),
    data: {
      ...prefs, projects: ['Fixture'], types: ['Work'], templates: [], messages: [],
      tasks: [{
        id: 1, p: 0, s: 0, type: 0, title: 'Review the example', owner: 0, reviewer: -1,
        minutes: 0, date: '', bin: '', checks: [], events: [],
      }],
    },
  });
  return workspace;
}

test('local empty agent, recording and worker probes keep their paired wire responses', async (t) => {
  const root = await sandbox(t);
  for (const [engine, executable] of [['reference', null], ['native', binary]]) {
    const host = await workspaceFixture(root, engine, executable);
    try {
      await host.start({ teamMode: false });
      const stranger = host.client();
      for (const path of [...agentPaths, 'recordings']) {
        assert.deepEqual(await request(stranger, path, {}, 401), { error: 'Sign in again.' });
      }
      const owner = host.client();
      const workspace = await taskFixture(host, owner);
      for (const [path, status, error, headers] of empty) {
        const reply = await owner.call(path, {}, { ...local, headers });
        assert.deepEqual(
          [reply.status, reply.headers['content-type'], reply.headers['cache-control'], reply.body],
          [status, 'application/json', 'no-store', { error }],
          engine + ': ' + path + ' ' + error,
        );
      }
      for (const path of [...agentPaths, 'recordings']) await request(owner, path, [], 400);
      assert.deepEqual(
        await request(owner, 'recordings', { action: 'list', task: 1 }, 404),
        { error: 'Unknown workspace.' },
      );
      assert.deepEqual((await request(owner, 'recordings', { workspace, action: 'list', task: 1 })).items, []);
    } finally {
      await host.stop();
    }
  }
});

test('a native ticket remains inspectable when its local provider is no longer configured', async (t) => {
  const root = await sandbox(t);
  let calls = 0;
  const model = createServer(async (req, res) => {
    for await (const chunk of req) void chunk;
    calls++;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: 'Fictional reply' } }] }));
  }).listen(0, '127.0.0.1');
  await once(model, 'listening');
  t.after(() => new Promise((resolve) => {
    model.closeAllConnections();
    model.close(resolve);
  }));
  const host = await workspaceFixture(root, 'receipt', binary);
  const owner = host.client();
  try {
    await host.start({ teamMode: false, harness: 'http://127.0.0.1:' + model.address().port + '/reply' });
    await request(owner, 'setup', host.login);
    for (const path of agentPaths) {
      assert.deepEqual(await request(owner, path, {}, 400), { error: 'Invalid request.' });
    }
    const engine = 'My harness';
    const proof = await request(owner, 'agent/controls', { action: 'preview', engine });
    const start = {
      requestId: randomUUID(), threadId: randomUUID(), mode: 'start', engine,
      previewRevision: proof.revision, providerRevision: proof.providerRevision,
      messages: [{ role: 'user', content: 'Fictional receipt' }],
    };
    const { queueId, attemptId } = await request(owner, 'agent/launch', start);
    const ticket = { requestId: start.requestId, threadId: start.threadId, queueId, attemptId };
    let completed;
    for (let i = 0; i < 100; i++) {
      completed = await request(owner, 'agent/status', ticket);
      if (completed.status === 'completed') break;
      await pause(25);
    }
    assert.equal(completed.status, 'completed');
    assert.equal(completed.reply, 'Fictional reply');

    await host.stop();
    await host.start({ teamMode: false });
    for (const path of agentPaths) {
      assert.deepEqual(await request(owner, path, {}, 503), { error: 'No local agent configured.' });
      assert.deepEqual(await request(owner, path, ticket), completed);
    }
    assert.equal(calls, 1);
  } finally {
    await host.stop();
  }
});
