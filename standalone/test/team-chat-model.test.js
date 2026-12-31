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
  for (const [username, role] of [['member', 'member'], ['second', 'member'], ['admin', 'member'], ['viewer', 'viewer']]) {
    const { code } = db.admin(db.session(owner.key), 'invite', { label: username, username, role, verified: true });
    const user = { ...credentials, username, code };
    assert.equal((await db.auth('join', user)).accepted, true);
    members[username] = await db.auth('login', user);
  }
  db.admin(db.session(owner.key), 'role', { id: members.admin.actor, role: 'admin' });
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
    VERITAS_TEAM_MODEL_EXTRA_MODELS: 'fixture-fast,fixture-review',
    VERITAS_TEAM_MODEL_TOKEN: 'fixture-token',
    VERITAS_TEAM_MODEL_MONTHLY_REQUESTS: '1',
    VERITAS_TEAM_PERSONAL_OPENAI: '1',
  });
  t.after(() => server.close());

  const call = teamHttp(server, host, workspace);

  const [, state] = await call(members.member, 'state');
  assert.deepEqual(state.engines, ['Workspace model']);
  assert.equal(state.workspaceChatModel, 'fixture-model');
  assert.ok(!JSON.stringify(state).includes('fixture-token'));
  assert.deepEqual((await call(members.viewer, 'state'))[1].engines, []);
  const settings = (await call(owner, 'state'))[1].workspaceChatSettings;
  const update = { revision: settings.revision, models: ['fixture-model', 'fixture-fast'] };
  assert.equal(state.workspaceChatSettings, undefined);
  assert.equal((await call(members.member, 'chat/workspace-models', update))[0], 403);
  assert.equal((await call(members.viewer, 'chat/workspace-models', update))[0], 403);
  assert.equal((await call(members.admin, 'chat/workspace-models', { ...update, models: ['unlisted'] }))[0], 400);
  assert.equal((await call(members.admin, 'chat/workspace-models', update))[0], 200);
  assert.equal((await call(owner, 'chat/workspace-models', update))[0], 409);
  assert.deepEqual((await call(members.second, 'state'))[1].engines, ['Workspace model', 'Workspace model:fixture-fast']);
  const base = {
    engine: 'Workspace model:fixture-fast',
    requestId: randomUUID(),
    threadId: randomUUID(),
    messages: [{ role: 'user', content: 'Is the launch ready?' }],
  };
  assert.equal((await call(members.viewer, 'agent/launch', base))[0], 403);
  assert.equal((await call(members.member, 'agent/launch', base))[0], 409);
  assert.equal((await call(members.member, 'agent/controls', { action: 'pause' }))[0], 403);
  const [previewStatus, preview] = await call(members.member, 'agent/controls', { action: 'preview', engine: base.engine });
  assert.equal(previewStatus, 200);
  const reviewed = { previewRevision: preview.revision, providerRevision: preview.providerRevision };
  const [status] = await call(members.member, 'agent/launch', { ...base, ...reviewed });
  assert.ok([200, 201].includes(status));
  let result;
  for (let step = 0; step < 30; step++) {
    [, result] = await call(members.member, 'agent/status', { requestId: base.requestId, threadId: base.threadId });
    if (result.status === 'completed') break;
    await delay(30);
  }
  assert.equal(result.reply, 'Launch check complete.');
  assert.equal((await call(owner, 'agent/status', { requestId: base.requestId, threadId: base.threadId }))[0], 404);
  assert.equal((await call(members.second, 'agent/status', { requestId: base.requestId, threadId: base.threadId }))[0], 404);
  const [, defaultPreview] = await call(members.second, 'agent/controls', { action: 'preview', engine: 'Workspace model' });
  assert.equal((await call(members.second, 'agent/launch', { ...base, engine: 'Workspace model',
    requestId: randomUUID(), previewRevision: defaultPreview.revision, providerRevision: defaultPreview.providerRevision }))[0], 429);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].authorization, 'Bearer fixture-token');
  assert.equal(calls[0].body.model, 'fixture-fast');
  const current = (await call(owner, 'state'))[1].workspaceChatSettings;
  assert.equal((await call(owner, 'chat/workspace-models', { revision: current.revision, models: ['fixture-model'] }))[0], 200);
  assert.equal((await call(members.member, 'agent/controls', { action: 'preview', engine: base.engine }))[0], 403);
  const personal = { action: 'connect', secret: 'sk-fixture_only_no_real_account' };
  assert.equal((await call(members.viewer, 'chat/connection', personal))[0], 403);
  assert.deepEqual((await call(members.member, 'chat/connection', personal)).slice(0, 2), [200, { connected: true }]);
  const [, updated] = await call(members.member, 'state');
  assert.deepEqual(updated.engines, ['Workspace model', 'My OpenAI']);
  assert.ok(!JSON.stringify(updated).includes(personal.secret));
  assert.deepEqual((await call(owner, 'state'))[1].engines, ['Workspace model']);
  assert.equal((await call(owner, 'agent/controls', { action: 'preview', engine: 'My OpenAI' }))[0], 403);
  const [personalStatus, personalPreview] = await call(members.member, 'agent/controls', { action: 'preview', engine: 'My OpenAI' });
  assert.equal(personalStatus, 200);
  assert.equal((await call(members.member, 'chat/connection', { ...personal, secret: personal.secret + '_next' }))[0], 200);
  assert.equal((await call(members.member, 'agent/launch', { ...base, engine: 'My OpenAI', requestId: randomUUID(),
    previewRevision: personalPreview.revision, providerRevision: personalPreview.providerRevision }))[0], 409);
  assert.equal((await call(members.member, 'chat/connection', { action: 'disconnect' }))[0], 200);
  assert.deepEqual((await call(members.member, 'state'))[1].engines, ['Workspace model']);
  const [, beforeRestart] = await call(members.second, 'agent/controls', { action: 'preview', engine: 'Workspace model' });
  await server.restart();
  assert.deepEqual((await call(members.second, 'state'))[1].engines, ['Workspace model']);
  const recheck = { ...base, engine: 'Workspace model', requestId: randomUUID(),
    previewRevision: beforeRestart.revision, providerRevision: beforeRestart.providerRevision };
  assert.equal((await call(members.second, 'agent/launch', recheck))[0], 409);
  const [, afterRestart] = await call(members.second, 'agent/controls', { action: 'preview', engine: 'Workspace model' });
  assert.equal((await call(members.second, 'agent/launch', {
    ...recheck, previewRevision: afterRestart.revision, providerRevision: afterRestart.providerRevision,
  }))[0], 429);
  assert.equal(calls.length, 1);
});

function teamHttp(server, host, workspace) {
  return (user, route, data) => new Promise((resolve, reject) => {
    const req = request(server.url + (route.startsWith('/') ? route : '/api/' + route), {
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
        resolve([response.statusCode, body ? JSON.parse(body) : null, response.headers]);
      } catch (error) { reject(error); }
    });
    req.on('error', reject);
    req.end(data && JSON.stringify(data));
  });
}

test('Team OAuth callback binds Gemini to the initiating session and routes only its replies', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'vk-team-chat-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const host = 'board.test.ts.net';
  const board = join(dir, 'board');
  const { workspace } = prepareTeam(board, host, 'Studio', credentials.username);
  const { keyFile } = prepareTeam(board, host, 'Studio', credentials.username, workspace);
  const db = storage(board);
  const owner = await db.auth('recover', { ...credentials, code: (await readFile(keyFile, 'utf8')).trim() });
  const members = {};
  for (const [username, role] of [['member', 'member'], ['second', 'member'], ['viewer', 'viewer']]) {
    const { code } = db.admin(db.session(owner.key), 'invite', { label: username, username, role, verified: true });
    const user = { ...credentials, username, code };
    assert.equal((await db.auth('join', user)).accepted, true);
    members[username] = await db.auth('login', user);
  }
  db.close();

  const server = await start({
    VERITAS_TEAM_HOST: host,
    VERITAS_DATA: board,
    VERITAS_TEAM_GOOGLE_CLIENT_ID: 'fixture-google-client',
    VERITAS_TEAM_GOOGLE_CLIENT_SECRET: 'fixture-google-client-secret',
    VERITAS_TEAM_GOOGLE_PROJECT: 'fixture-project',
    VERITAS_TEAM_GOOGLE_MODEL: 'gemini-3.5-flash-lite',
    NODE_OPTIONS: '--import=' + new URL('./google-chat-transport.js', import.meta.url).href,
  });
  t.after(() => server.close());
  const call = teamHttp(server, host, workspace);
  const user = members.member;
  assert.equal((await call(members.viewer, 'chat/oauth', { action: 'begin' }))[0], 403);
  assert.deepEqual((await call(user, 'state'))[1].engines, []);
  const [status, authorizer] = await call(user, 'chat/oauth', { action: 'begin' });
  assert.equal(status, 200);
  const grant = new URL(authorizer.url);
  assert.equal(grant.origin, 'https://accounts.google.com');
  assert.equal(grant.searchParams.get('redirect_uri'), 'https://' + host + '/chat/oauth/google');
  const callback = '/chat/oauth/google?' + new URLSearchParams({
    state: grant.searchParams.get('state'), code: 'approved-fixture-code',
  });
  assert.equal((await call(owner, callback))[2].location, '/#provider-error');
  assert.equal((await call(members.second, callback))[2].location, '/#provider-error');
  assert.equal((await call(user, callback))[2].location, '/#provider-connected');
  assert.equal((await call(user, callback))[2].location, '/#provider-error');
  const [, connected] = await call(user, 'state');
  assert.deepEqual(connected.engines, ['My Gemini']);
  assert.equal(connected.googleChatProject, 'fixture-project');
  assert.ok(!JSON.stringify(connected).includes('fixture-only-google-access-token'));
  assert.deepEqual((await call(owner, 'state'))[1].engines, []);
  assert.deepEqual((await call(members.second, 'state'))[1].engines, []);

  const engine = 'My Gemini';
  const [previewStatus, preview] = await call(user, 'agent/controls', { action: 'preview', engine });
  assert.equal(previewStatus, 200);
  const requestId = randomUUID(), threadId = randomUUID();
  const launch = { engine, requestId, threadId, previewRevision: preview.revision, providerRevision: preview.providerRevision, messages: [
    { role: 'user', content: 'Check the launch.' },
    { role: 'assistant', content: 'Which part?' },
    { role: 'user', content: 'The checklist.' },
  ] };
  assert.ok([200, 201].includes((await call(user, 'agent/launch', launch))[0]));
  let result;
  for (let step = 0; step < 30; step++) {
    [, result] = await call(user, 'agent/status', { requestId, threadId });
    if (result.status === 'completed') break;
    await delay(30);
  }
  assert.equal(result.reply, 'Checklist verified.');
  assert.equal((await call(owner, 'agent/status', { requestId, threadId }))[0], 404);
  assert.equal((await call(members.second, 'agent/status', { requestId, threadId }))[0], 404);
  const failure = { ...launch, requestId: randomUUID(), mode: 'follow-up',
    messages: [...launch.messages, { role: 'user', content: 'Check the quota fixture.' }] };
  assert.ok([200, 201].includes((await call(user, 'agent/launch', failure))[0]));
  for (let step = 0; step < 30; step++) {
    [, result] = await call(user, 'agent/status', { requestId: failure.requestId, threadId });
    if (result.status === 'failed') break;
    await delay(30);
  }
  assert.equal(result.status, 'failed');
  assert.match(result.notice, /no available API credits/);
  assert.doesNotMatch(JSON.stringify(result), /Private diagnostic fixture/);
  assert.equal((await call(user, 'chat/oauth', { action: 'disconnect' }))[0], 200);
  assert.deepEqual((await call(user, 'state'))[1].engines, []);
  assert.equal((await call(user, 'agent/controls', { action: 'preview', engine }))[0], 403);
  const [, reconnected] = await call(user, 'chat/oauth', { action: 'begin' });
  const fresh = new URL(reconnected.url);
  const newCallback = '/chat/oauth/google?' + new URLSearchParams({
    state: fresh.searchParams.get('state'), code: 'approved-fixture-code',
  });
  assert.equal((await call(user, newCallback))[2].location, '/#provider-connected');
  assert.equal((await call(user, 'agent/launch', { ...launch, requestId: randomUUID() }))[0], 409);
});


for (const cloud of [false, true])
  test(`A session Gemini key is private and uses the ${cloud ? 'Cloud' : 'Developer'} API`, async (t) => {
    const dir = await mkdtemp(join(tmpdir(), 'vk-team-gemini-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const host = 'board.test.ts.net', board = join(dir, 'board');
    const { workspace } = prepareTeam(board, host, 'Studio', credentials.username);
    const { keyFile } = prepareTeam(board, host, 'Studio', credentials.username, workspace);
    const db = storage(board);
    const owner = await db.auth('recover', { ...credentials, code: (await readFile(keyFile, 'utf8')).trim() });
    const invite = db.admin(db.session(owner.key), 'invite', { label: 'Viewer', username: 'viewer', role: 'viewer', verified: true });
    await db.auth('join', { ...credentials, username: 'viewer', code: invite.code });
    const viewer = await db.auth('login', { ...credentials, username: 'viewer' });
    const anotherSession = await db.auth('login', credentials);
    db.close();
    const server = await start({
      VERITAS_TEAM_HOST: host,
      VERITAS_DATA: board,
      VERITAS_TEAM_PERSONAL_GEMINI: '1',
      ...(cloud ? { VERITAS_TEAM_GEMINI_CLOUD_PROJECT: 'fixture-project' } : {}),
      NODE_OPTIONS: '--import=' + new URL('./google-chat-transport.js', import.meta.url).href,
    });
    t.after(() => server.close());
    const call = teamHttp(server, host, workspace);
    const secret = 'fixture-only-gemini-api-key-abcdef01234567';
    const connection = { action: 'connect', provider: 'gemini', secret };
    assert.equal((await call(viewer, 'chat/connection', connection))[0], 403);
    assert.equal((await call(owner, 'chat/connection', { ...connection, secret: 'invalid' }))[0], 400);
    assert.equal((await call(owner, 'chat/connection', connection))[0], 200);
    const [, state] = await call(owner, 'state');
    assert.deepEqual(state.geminiKeyConnection, { model: 'gemini-3.8-flash', cloud });
    assert.deepEqual(state.engines, ['My Gemini API']);
    assert.ok(!JSON.stringify(state).includes(secret));
    assert.deepEqual((await call(anotherSession, 'state'))[1].engines, []);
    assert.equal((await call(viewer, 'state'))[1].geminiKeyConnection, undefined);
    const engine = 'My Gemini API';
    const [, preview] = await call(owner, 'agent/controls', { action: 'preview', engine });
    assert.ok(!JSON.stringify(preview).includes(secret));
    const input = { engine, threadId: randomUUID(), requestId: randomUUID(), previewRevision: preview.revision, providerRevision: preview.providerRevision,
      messages: [{ role: 'user', content: 'Check launch checklist.' }] };
    await call(owner, 'chat/connection', connection);
    assert.equal((await call(owner, 'agent/launch', input))[0], 409);
    const [, fresh] = await call(owner, 'agent/controls', { action: 'preview', engine });
    assert.ok([200, 201].includes((await call(owner, 'agent/launch', { ...input, previewRevision: fresh.revision, providerRevision: fresh.providerRevision }))[0]));
    let result;
    for (let attempt = 0; attempt < 30; attempt++) {
      [, result] = await call(owner, 'agent/status', { requestId: input.requestId, threadId: input.threadId });
      if (result.status === 'completed' || result.status === 'failed') break;
      await delay(30);
    }
    assert.equal(result.reply, 'Checklist verified using the API key.');
    assert.equal((await call(owner, 'chat/connection', { action: 'disconnect', provider: 'gemini' }))[0], 200);
    assert.deepEqual((await call(owner, 'state'))[1].engines, []);
  });
