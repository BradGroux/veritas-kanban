// The receiver accepts one request but drops its response before VERITAS can save it.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { isAbsolute } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { credentials, start } from '../../standalone/test/support.js';
import { client } from '../../standalone/test/round-client.js';

const binary = process.argv[2];
assert.ok(binary && isAbsolute(binary), 'Choose an absolute path to vk.');
process.env.VERITAS_TEST_NATIVE = binary;
const receipts = [];
let disconnected = false;
const model = createServer(async (req, res) => {
  const parts = [];
  for await (const part of req) parts.push(part);
  receipts.push(createHash('sha256').update(Buffer.concat(parts)).digest('hex'));
  if (receipts.length === 1) res.destroy();
  else res.once('close', () => { disconnected = true; });
});
model.listen(0, '127.0.0.1');
await once(model, 'listening');
let host;
try {
  host = await start({
    VERITAS_NATIVE_LOOPBACK_CHAT: '1',
    VERITAS_MODEL_URL: 'http://127.0.0.1:' + model.address().port + '/model',
    VERITAS_WORKFLOW_AGENT_DAILY_REQUESTS: '2',
  });
  const owner = client(host);
  const member = client(host);
  await owner('setup', credentials);
  const { code } = await owner('invite', { label: 'Run member' });
  await member('join', {
    code,
    username: 'member',
    name: 'Run member',
    password: 'Fictional membership phrase 17!',
  });
  const { workspace, prefs, revision, version } = await owner('state');
  const workflow = randomUUID();
  const id = randomUUID();
  const definition = {
    name: 'Receipt check',
    trigger: 'manual',
    edition: 1,
    steps: [
      { kind: 'agent', label: 'Summarize', field: 'title', retries: 1, next: 1 },
      { kind: 'result', label: 'Summary', field: 'reply1' },
    ],
  };
  await owner('save', {
    workspace,
    revision,
    version,
    name: credentials.name,
    mutation: randomUUID(),
    data: {
      ...prefs,
      projects: ['Fixture'],
      types: ['Work'],
      templates: [],
      messages: [],
      tasks: [],
      workflows: [{ id: workflow, archived: false, editions: [definition] }],
    },
  });
  const path = 'workflow/runs';
  const list = () => owner(path, { workspace, workflow, action: 'list' });
  const input = {
    workspace,
    workflow,
    id,
    edition: 1,
    action: 'schedule',
    project: 0,
    due: Date.now(),
    liveAgent: true,
    event: { title: 'Example', units: 1, ready: true },
  };
  await owner(path, input);
  let current;
  for (let i = 0; i < 100; i++) {
    [current] = await list();
    if (current.status === 'uncertain') break;
    await pause(50);
  }
  assert.equal(current.status, 'uncertain');
  assert.equal(receipts.length, 1);
  const note = {
    workspace,
    id,
    revision: current.revision,
    action: 'reconcile',
    outcome: 'processed',
    evidenceSha256: receipts[0],
  };
  await member(path, note, [403, 404]);
  await owner(path, { ...note, evidenceSha256: 'raw receipt' }, 400);
  await owner(path, { ...note, revision: note.revision - 1 }, 409);
  const saved = await owner(path, note);
  assert.equal(saved.status, 'uncertain');
  assert.equal(saved.reconciliation.evidenceSha256, receipts[0]);
  assert.deepEqual(saved.run, current.run);
  assert.equal(saved.events.length, current.events.length + 1);
  await host.restart();
  assert.deepEqual(await owner(path, note), saved);
  assert.deepEqual(await owner(path, input), saved);
  await owner(path, { ...note, outcome: 'notProcessed' }, 409);
  assert.deepEqual(await list(), [saved]);
  assert.equal(receipts.length, 1);
  // Hold a second, independent request open. Cancelling the run must close
  // the socket without claiming the receiver never processed the request.
  const second = { ...input, id: randomUUID(), due: Date.now() };
  await owner(path, second);
  for (let i = 0; i < 100 && receipts.length < 2; i++) await pause(50);
  assert.equal(receipts.length, 2);
  const find = async () => (await list()).find(row => row.id === second.id);
  const active = await find();
  assert.equal(active.status, 'dispatching');
  const cancel = { workspace, id: second.id, revision: active.revision, action: 'cancel' };
  await owner(path, cancel);
  for (let i = 0; i < 50 && !disconnected; i++) await pause(50);
  assert.ok(disconnected, 'Cancellation must stop waiting for the model response');
  let stopped;
  for (let i = 0; i < 30; i++) {
    stopped = await find();
    if (stopped.status === 'uncertain') break;
    await pause(50);
  }
  assert.equal(stopped.status, 'uncertain');
  assert.equal(stopped.events.filter(row => row.action === 'cancel').length, 1);
  await owner(path, cancel, 409);
  const review = { ...note, id: second.id, revision: stopped.revision, evidenceSha256: receipts[1] };
  const resolved = await owner(path, review);
  assert.equal(resolved.reconciliation.outcome, 'processed');
  assert.deepEqual(await owner(path, second), resolved);
  assert.equal(receipts.length, 2);
  console.log('PASS cancelled request disconnected, reconciled and never repeated');
  console.log(
    'PASS one local request, dropped response, restricted decision, restart and exact replay'
  );
} finally {
  await host?.close();
  model.closeAllConnections();
  model.close();
}
