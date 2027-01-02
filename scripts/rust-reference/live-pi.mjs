// Check an installed standalone Pi through the native server: discovery, one real reply, cancel,
// reopening, a slow model, a model that fails and a retry. Pi reaches one local model endpoint.
// It answers with the signed-in Codex client, so a run uses that account.
// Usage: node scripts/rust-reference/live-pi.mjs /absolute/path/to/vk /absolute/path/to/pi
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, realpath, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { codexChat } from '../../mac/runner/run.mjs';

const vk = await realpath(process.argv[2]);
const pi = await realpath(process.argv[3]);
const root = await mkdtemp(join(await realpath(tmpdir()), 'vk-live-pi-'));
const data = join(root, 'data');
let passed = 0;
const pass = (name) => { passed++; console.log('passed', name); };

let mode = 'answer';
let requests = 0;
const model = createServer(async (request, response) => {
  let text = '';
  for await (const part of request) text += part;
  requests++;
  if (mode === 'fail') return response.writeHead(401, { 'content-type': 'application/json' })
    .end('{"error":{"message":"Sign-in needed"}}');
  const send = (delta, finish_reason = null) => response.write('data: ' + JSON.stringify({
    id: 'check', object: 'chat.completion.chunk', created: 0, model: 'check', choices: [{ index: 0, delta, finish_reason }] }) + '\n\n');
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  send({ role: 'assistant', content: '' });
  if (mode === 'hold') return;
  const prompt = JSON.parse(text).messages.map(({ role, content }) =>
    role + ': ' + (typeof content === 'string' ? content : content.map((part) => part.text ?? '').join(''))).join('\n\n');
  send({ content: await codexChat(prompt) });
  send({}, 'stop');
  response.end('data: [DONE]\n\n');
}).listen(0, '127.0.0.1');
await once(model, 'listening');

const host = spawn(vk, ['serve', '--data', data, '--port', '0'], { stdio: ['ignore', 'pipe', 'pipe'], env: {
  PATH: '/usr/bin:/bin', VERITAS_NATIVE_PI: '1', VERITAS_NATIVE_PI_EXECUTABLE: pi, VERITAS_NATIVE_PI_MODEL: 'check',
  VERITAS_NATIVE_PI_SHA256: createHash('sha256').update(await readFile(pi)).digest('hex'),
  VERITAS_NATIVE_PI_MODEL_PORT: String(model.address().port) } });
let output = '';
for (const stream of [host.stdout, host.stderr]) stream.on('data', (part) => { output += part; });
try {
  let url;
  for (let n = 0; n < 100 && !url; n++) {
    url = /listening at (http:\/\/127\.0\.0\.1:\d+)/.exec(output)?.[1];
    await pause(100);
  }
  assert.ok(url, output);
  const identity = {};
  async function call(route, body, expected = 200) {
    const response = await fetch(url + '/api/' + route, { method: body ? 'POST' : 'GET',
      body: body && JSON.stringify(body), signal: AbortSignal.timeout(30000),
      headers: { ...(body && { origin: url, 'content-type': 'application/json' }),
        ...(identity.cookie && { cookie: identity.cookie, 'x-veritas-user': identity.actor }) } });
    const reply = await response.json();
    assert.equal(response.status, expected, route + ' ' + JSON.stringify(reply));
    return { reply, cookie: response.headers.get('set-cookie')?.split(';', 1)[0] };
  }
  const setup = await call('setup', { username: 'fixture', name: 'Fixture Owner', password: 'Fictional Pi phrase 19' });
  Object.assign(identity, { cookie: setup.cookie, actor: setup.reply.actor });
  const began = Date.now();
  const found = (await call('pi/check', {})).reply;
  assert.equal(found.enabled, true, JSON.stringify(found));
  assert.equal(found.policy, 'read-only');
  pass(`Pi ${found.version} found and checked in ${Date.now() - began} ms`);

  const state = (await call('state')).reply;
  const thread = randomUUID();
  await call('save', { name: 'Fixture Owner', mutation: randomUUID(), revision: state.revision, version: state.version,
    data: { ...state.shared, ...state.prefs, projects: ['Fixture project'], types: ['Work'], templates: [], messages: [],
      tasks: [{ id: 7, p: 0, s: 0, type: 0, bin: '', title: 'Fixture task', desc: '', date: '', priority: 2,
        owner: -1, reviewer: -1, events: [], checks: [], minutes: 0, output: '' }],
      chats: [{ id: thread, task: 7, project: 0, title: 'Fixture chat', messages: [] }] } });
  async function launch(content) {
    const preview = (await call('agent/controls', { action: 'preview', engine: 'Pi' })).reply;
    const payload = { task: 7, threadId: thread, requestId: randomUUID(), engine: 'Pi', mode: 'start',
      messages: [{ role: 'user', content }], previewRevision: preview.revision, providerRevision: preview.providerRevision };
    const { reply } = await call('agent/launch', payload);
    return { payload, ticket: { requestId: payload.requestId, threadId: thread, queueId: reply.queueId, attemptId: reply.attemptId } };
  }
  async function settle(ticket, done = (reply) => reply.status !== 'running') {
    for (let n = 0; n < 200; n++) {
      const { reply } = await call('agent/status', ticket);
      if (done(reply)) return reply;
      await pause(200);
    }
    assert.fail('The request did not finish');
  }
  const ask = 'A note lists 3 boxes at 125 each. Reply with only the total.';
  const first = await launch(ask);
  const answer = await settle(first.ticket);
  assert.equal(answer.status, 'completed', JSON.stringify(answer));
  assert.match(answer.reply, /375/);
  pass('real reply returned for review');
  const sent = requests;
  await call('agent/launch', first.payload);
  assert.equal((await settle(first.ticket)).reply, answer.reply);
  assert.equal(requests, sent);
  pass('reopening shows the same reply without asking again');

  mode = 'hold';
  const second = await launch(ask);
  for (let n = 0; n < 100 && requests === sent; n++) await pause(100);
  assert.equal((await call('agent/status', second.ticket)).reply.status, 'running');
  pass('reopening while Pi works finds the same request');
  await call('agent/cancel', second.ticket);
  assert.equal((await settle(second.ticket)).status, 'cancelled');
  pass('cancel');
  const third = await launch(ask);
  const late = await settle(third.ticket);
  assert.deepEqual([late.status, late.progress.phase], ['failed', 'timeout'], JSON.stringify(late));
  assert.equal(late.reply, undefined);
  pass('time limit');
  mode = 'fail';
  const fourth = await launch(ask);
  const refused = await settle(fourth.ticket);
  assert.ok(!['completed', 'running'].includes(refused.status), JSON.stringify(refused));
  pass('model sign-in failure ends as ' + refused.status);
  mode = 'answer';
  const fifth = await launch(ask);
  assert.match((await settle(fifth.ticket)).reply, /375/);
  pass('retry after the failure');

  await pause(1000);
  const folders = (await readdir(join(data, '.pi-runtime'), { recursive: true })).filter((name) => /vk-pi-/.test(name));
  assert.deepEqual(folders, []);
  const running = execFileSync('/bin/ps', ['-axo', 'command'], { encoding: 'utf8' }).split('\n').filter((line) => line.includes(data + '/.pi-runtime'));
  assert.deepEqual(running, []);
  pass('nothing left running');
  console.log(JSON.stringify({ pi: found.version, veritas: execFileSync(vk, ['--version'], { encoding: 'utf8' }).trim(), passed }));
} finally {
  const closed = once(host, 'close');
  host.kill();
  await closed;
  model.closeAllConnections();
  model.close();
  await rm(root, { recursive: true, force: true });
}
