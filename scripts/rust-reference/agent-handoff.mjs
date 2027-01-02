// A real loopback HTTP request stays open across a browser handoff. Only
// the new controller may see its result. No third-party service is involved.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { isAbsolute, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { setTimeout as pause } from 'node:timers/promises';
import { credentials, start } from '../../standalone/test/support.js';
import { client } from '../../standalone/test/round-client.js';

const binary = process.argv[2];
assert.ok(binary && isAbsolute(binary));
process.env.VERITAS_TEST_NATIVE = binary;
const reply = Promise.withResolvers();
const called = Promise.withResolvers();
let requests = 0;
const model = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  requests++;
  assert.equal(JSON.parse(Buffer.concat(chunks)).model, 'fixture');
  called.resolve();
  await reply.promise;
  res.writeHead(200, { 'Content-Type': 'application/json' }).end(
    JSON.stringify({
      choices: [{ message: { role: 'assistant', content: 'one reviewed reply' } }],
    })
  );
});
model.listen(0, '127.0.0.1');
await once(model, 'listening');
const host = await start({
  VERITAS_NATIVE_LOOPBACK_CHAT: '1',
  VERITAS_MODEL_URL: 'http://127.0.0.1:' + model.address().port + '/v1/chat/completions',
  VERITAS_MODEL_NAME: 'fixture',
});
try {
  const a = client(host),
    b = client(host);
  await a('setup', credentials);
  await b('login', credentials);
  const s = await a('state');
  const prefs = { engine: 'Veritas', revision: s.revision, version: s.version };
  const pref = await a('defaultAgent', prefs);
  await a('defaultAgent', prefs, 409);
  const threadId = crypto.randomUUID();
  const task = {
    id: 7,
    p: 0,
    s: 0,
    type: 0,
    bin: '',
    title: 'Test task',
    desc: '',
    date: '',
    priority: 2,
    owner: -1,
    reviewer: -1,
    events: [],
    checks: [],
    minutes: 0,
    output: '',
  };
  await a('save', {
    name: credentials.name,
    mutation: crypto.randomUUID(),
    revision: s.revision,
    version: pref.version,
    data: {
      ...s.prefs,
      defaultAgent: 'Veritas',
      projects: ['Project'],
      types: ['Work'],
      messages: [],
      templates: [],
      tasks: [task],
      chats: [{ id: threadId, task: 7, project: 0, title: 'Private test', messages: [] }],
    },
  });
  const view = await a('agent/controls', { action: 'preview', engine: 'Veritas' });
  const requestId = crypto.randomUUID();
  const ticket = await a('agent/launch', {
    threadId,
    task: 7,
    requestId,
    mode: 'start',
    engine: 'Veritas',
    messages: [{ role: 'user', content: 'Private input' }],
    providerRevision: view.providerRevision,
    previewRevision: view.revision,
  });
  await Promise.race([
    called.promise,
    pause(4000, undefined, { ref: false }).then(() =>
      assert.fail('Provider did not receive the reviewed request')
    ),
  ]);
  assert.deepEqual(await a('agent/capacity', {}), { full: false, busy: ['Veritas'] });
  const holder = (await b('state')).holders[7];
  assert.equal(holder.mine, false);
  const request = { action: 'request', session: holder.session, task: 7 };
  const pending = (await b('agent/handoff', request))[7].transfers[0];
  assert.equal(pending.mine, true);
  await b('agent/handoff', request, 409);
  const accept = { ...request, action: 'accept', id: pending.id };
  await b('agent/handoff', accept, 403);
  await b('agent/handoff', { ...accept, action: 'recover' }, 409);
  const moved = (await a('agent/handoff', accept))[7];
  assert.equal(moved.mine, false);
  assert.notEqual(moved.session, holder.session);
  assert.equal(moved.transfers[0].status, 'Accepted');
  await a('agent/handoff', accept, 409);
  await a(
    'agent/status',
    { threadId, requestId, queueId: ticket.queueId, attemptId: ticket.attemptId },
    404
  );
  await a('logout', {});
  reply.resolve();
  let result;
  for (let i = 0; i < 100; i++) {
    result = await b('agent/attempts', { task: 7 });
    if (result.current?.status === 'completed') break;
    await pause(35);
  }
  assert.equal(result.reply, 'one reviewed reply');
  assert.equal(result.current.ref.slice(0, 10), moved.session);
  assert.equal((await b('squad', { project: 0 }))[0].reply, result.reply);
  await a('login', credentials);
  assert.deepEqual(await a('squad', { project: 0 }), []);
  assert.deepEqual(await a('agent/attempts', { task: 7 }), { items: [] });
  assert.equal(requests, 1);
  const file = join(host.dir, 'handoff.vknative');
  execFileSync(binary, ['backup', file], { env: { VERITAS_DATA: host.dir, PATH: '' } });
  const raw = await readFile(file, 'utf8');
  assert.ok(
    raw.includes('Accepted') &&
      !raw.includes('one reviewed reply') &&
      !raw.includes('Private input')
  );
  console.log(JSON.stringify({ requests, recipientOnly: true, retainedAudit: true }));
} finally {
  reply.resolve();
  await host.close();
  model.closeAllConnections();
  model.close();
}
