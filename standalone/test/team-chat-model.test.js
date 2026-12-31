import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer, request } from 'node:http';
import { once } from 'node:events';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { prepareTeam, storage } from '../store.js';
import { credentials, start } from './support.js';

test('Team Chat uses its opt-in workspace model within the host limit', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'vk-team-chat-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const host = 'board.test.ts.net';
  const board = join(dir, 'board');
  const { workspace } = prepareTeam(board, host, 'Studio', credentials.username);
  const { keyFile } = prepareTeam(board, host, 'Studio', credentials.username, workspace);
  const db = storage(board);
  const owner = await db.auth('recover', { ...credentials, code: (await readFile(keyFile, 'utf8')).trim() });
  const members = {};
  for (const role of ['member', 'viewer']) {
    const { code } = db.admin(db.session(owner.key), 'invite', { label: role, username: role, role, verified: true });
    const user = { ...credentials, username: role, code };
    assert.equal((await db.auth('join', user)).accepted, true);
    members[role] = await db.auth('login', user);
  }
  db.close();

  const calls = [];
  const model = createServer(async (req, res) => {
    let body = '';
    for await (const chunk of req) body += chunk;
    calls.push({ body: JSON.parse(body), authorization: req.headers.authorization });
    res.end(JSON.stringify({ choices: [{ message: { content: 'Launch check complete.' } }] }));
  }).listen(0, '127.0.0.1');
  t.after(() => model.close());
  await once(model, 'listening');
  const server = await start({
    VERITAS_TEAM_HOST: host,
    VERITAS_DATA: board,
    VERITAS_TEAM_MODEL_URL: 'http://127.0.0.1:' + model.address().port + '/chat',
    VERITAS_TEAM_MODEL_NAME: 'fixture-model',
    VERITAS_TEAM_MODEL_TOKEN: 'fixture-token',
    VERITAS_TEAM_MODEL_MONTHLY_REQUESTS: '1',
    VERITAS_TEAM_PERSONAL_OPENAI: '1',
  });
  t.after(() => server.close());

  const call = (user, route, data) => new Promise((resolve, reject) => {
    const req = request(server.url + '/api/' + route, {
      method: data ? 'POST' : 'GET',
      headers: {
        host,
        origin: 'https://' + host,
        'x-forwarded-proto': 'https',
        'x-veritas-user': user.actor,
        cookie: 'vk7_' + workspace + '=' + user.key,
        'content-type': 'application/json',
      },
    }, async (response) => {
      try {
        let body = '';
        for await (const chunk of response) body += chunk;
        resolve([response.statusCode, JSON.parse(body)]);
      } catch (error) { reject(error); }
    });
    req.on('error', reject);
    req.end(data && JSON.stringify(data));
  });

  const [, state] = await call(members.member, 'state');
  assert.deepEqual(state.engines, ['Workspace model']);
  assert.equal(state.workspaceChatModel, 'fixture-model');
  assert.ok(!JSON.stringify(state).includes('fixture-token'));
  assert.deepEqual((await call(members.viewer, 'state'))[1].engines, []);
  const base = {
    engine: 'Workspace model',
    requestId: randomUUID(),
    threadId: randomUUID(),
    messages: [{ role: 'user', content: 'Is the launch ready?' }],
  };
  assert.equal((await call(members.viewer, 'agent/launch', base))[0], 403);
  assert.equal((await call(members.member, 'agent/launch', base))[0], 409);
  assert.equal((await call(members.member, 'agent/controls', { action: 'pause' }))[0], 403);
  const [previewStatus, preview] = await call(members.member, 'agent/controls', { action: 'preview', engine: base.engine });
  assert.equal(previewStatus, 200);
  const [status] = await call(members.member, 'agent/launch', { ...base, previewRevision: preview.revision });
  assert.ok([200, 201].includes(status));
  let result;
  for (let step = 0; step < 30; step++) {
    [, result] = await call(members.member, 'agent/status', { requestId: base.requestId, threadId: base.threadId });
    if (result.status === 'completed') break;
    await delay(30);
  }
  assert.equal(result.reply, 'Launch check complete.');
  assert.equal((await call(owner, 'agent/status', { requestId: base.requestId, threadId: base.threadId }))[0], 404);
  assert.equal((await call(members.member, 'agent/launch', { ...base, requestId: randomUUID(), previewRevision: preview.revision }))[0], 429);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].authorization, 'Bearer fixture-token');
  assert.equal(calls[0].body.model, 'fixture-model');
  const personal = { action: 'connect', secret: 'sk-fixture_only_no_real_account' };
  assert.equal((await call(members.viewer, 'chat/connection', personal))[0], 403);
  assert.deepEqual(await call(members.member, 'chat/connection', personal), [200, { connected: true }]);
  const [, updated] = await call(members.member, 'state');
  assert.deepEqual(updated.engines, ['Workspace model', 'My OpenAI']);
  assert.ok(!JSON.stringify(updated).includes(personal.secret));
  assert.deepEqual((await call(owner, 'state'))[1].engines, ['Workspace model']);
  assert.equal((await call(owner, 'agent/controls', { action: 'preview', engine: 'My OpenAI' }))[0], 403);
  assert.equal((await call(members.member, 'agent/controls', { action: 'preview', engine: 'My OpenAI' }))[0], 200);
  assert.equal((await call(members.member, 'chat/connection', { action: 'disconnect' }))[0], 200);
  assert.deepEqual((await call(members.member, 'state'))[1].engines, ['Workspace model']);
});
