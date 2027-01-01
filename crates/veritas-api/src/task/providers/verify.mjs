import assert from 'node:assert/strict';
import { createServer as createSecureServer } from 'node:https';
import { spawn, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join, resolve } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { createServer, request as httpRequest } from 'node:http';

const args = process.argv.slice(2);
const personalKeysOnly = args.includes('--personal-keys');
const googleOnly = args.includes('--google-oauth');
const binary = resolve(args.find((arg) => !['--managed', '--loopback-tls', '--personal-keys', '--google-oauth'].includes(arg))
  ?? fileURLToPath(new URL('../../../../../target/debug/vk', import.meta.url)));
const directory = await mkdtemp(join(tmpdir(), 'vk-providers-'));
const children = new Set();
const account = {};
const synthetic = { VERITAS_SYNTHETIC_CHAT: '1', VERITAS_SYNTHETIC_CHAT_MONTHLY_REQUESTS: '3' };
let model;

function callTeam(url, path, data, headers) {
  return new Promise((resolveReply, reject) => {
    const body = data ? JSON.stringify(data) : undefined;
    const exchange = httpRequest(new URL(path.startsWith('/') ? path : '/api/' + path, url), {
      method: body ? 'POST' : 'GET',
      headers: { ...headers, ...(body ? { 'content-length': Buffer.byteLength(body) } : {}) },
      signal: AbortSignal.timeout(4_000),
    }, (response) => {
      const chunks = [];
      response.on('data', (chunk) => chunks.push(chunk));
      response.once('error', reject);
      response.once('end', () => resolveReply({
        status: response.statusCode,
        data: chunks.length ? JSON.parse(Buffer.concat(chunks)) : {},
        cookie: response.headers['set-cookie']?.[0]?.split(';', 1)[0],
        location: response.headers.location,
      }));
    });
    exchange.once('error', reject);
    exchange.end(body);
  });
}

async function start(environment, { data = directory, identity = account, host } = {}) {
  const process = spawn(binary, ['serve', '--task-preview', '--data', data, '--port', '0'], {
    env: { PATH: '/usr/bin:/bin', ...environment, ...(host ? { VERITAS_TEAM_HOST: host } : {}) },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  children.add(process);
  const closed = new Promise((done) => process.once('close', () => {
    children.delete(process);
    done();
  }));
  let output = '';
  let errors = '';
  process.stdout.on('data', (chunk) => { output += chunk; });
  process.stderr.on('data', (chunk) => { errors += chunk; });
  const deadline = Date.now() + 5_000;
  let url;
  while (Date.now() < deadline) {
    const endpoint = /VERITAS listening at (http:\/\/127\.0\.0\.1:\d+)/.exec(output)?.[1];
    if (endpoint) {
      url = endpoint;
      break;
    }
    assert.equal(process.exitCode, null, errors);
    await pause(20);
  }
  assert.ok(url, 'Expected a local listener');
  return {
    async call(path, body, status = 200, headers = {}, caller = identity) {
      const requestHeaders = {
        ...(body ? { origin: url, 'content-type': 'application/json' } : {}),
        ...(host ? { host, origin: 'https://' + host, 'x-forwarded-proto': 'https' } : {}),
        ...(caller.cookie ? { cookie: caller.cookie, 'x-veritas-user': caller.actor } : {}),
        ...(caller.workspace ? { 'x-veritas-workspace': caller.workspace } : {}),
        ...headers,
      };
      let reply;
      if (host) {
        reply = await callTeam(url, path, body, requestHeaders);
      } else {
        const response = await fetch(url + '/api/' + path, {
          method: body ? 'POST' : 'GET',
          signal: AbortSignal.timeout(4_000),
          headers: requestHeaders,
          body: body ? JSON.stringify(body) : undefined,
        });
        reply = {
          status: response.status,
          data: await response.json(),
          cookie: response.headers.get('set-cookie')?.split(';', 1)[0],
        };
      }
      assert.equal(reply.status, status, path + ': ' + (reply.data.error ?? ''));
      return reply;
    },
    async stop(signal = 'SIGTERM') {
      process.kill(signal);
      await closed;
    },
  };
}

function sample(thread = randomUUID()) {
  return {
    requestId: randomUUID(),
    threadId: thread,
    mode: 'start',
    engine: 'Veritas',
    messages: [{ role: 'user', content: 'Fictional private conversation' }],
  };
}

async function reviewed(server, request, isSynthetic = true, caller) {
  const { data } = await server.call('agent/controls', { action: 'preview', engine: request.engine }, 200, {}, caller);
  assert.equal(data.synthetic, isSynthetic);
  return { ...request, previewRevision: data.revision, providerRevision: data.providerRevision };
}

function lookup(request, current) {
  const { requestId, threadId } = request;
  const { attemptId, queueId } = current;
  return { requestId, threadId, attemptId, queueId };
}

async function settled(server, key, caller) {
  for (let count = 0; count < 20; count++) {
    const { data } = await server.call('agent/status', key, 200, {}, caller);
    if (data.status !== 'running') return data;
    await pause(25);
  }
  assert.fail('Expected a terminal fixture receipt');
}

async function verifyPersonalKeys() {
  const data = join(directory, 'personal-keys-team');
  const host = 'personal-keys.fixture.ts.net';
  const teamOwner = { username: 'key-owner', name: 'Fixture Owner', password: 'Fictional owner phrase 486!' };
  const team = [data, host, 'Fixture personal keys', teamOwner.username];
  const invoke = (action, input) => JSON.parse(execFileSync(binary, [action, ...input], {
    env: { PATH: '/usr/bin:/bin' }, timeout: 10_000,
  }));
  const { workspace } = invoke('plan-team', team);
  const enrolled = invoke('enroll-team', [...team, workspace]);
  const activation = (await readFile(enrolled.keyFile, 'utf8')).trim();
  const owner = {};
  const options = { data, identity: owner, host };
  const configured = {
    VERITAS_TEAM_PERSONAL_OPENAI: '1',
    VERITAS_TEAM_PERSONAL_GEMINI: '1',
    VERITAS_TEAM_GOOGLE_MODEL: 'gemini-test',
  };

  // These deliberately fictional keys satisfy the input grammar. The only
  // personal launch below combines a superseded review, no messages, and a task that
  // cannot exist in the fixture. No personal launch is eligible for dispatch.
  const providers = [
    { engine: 'My OpenAI', input: {}, key: 'sk-veritas_inert_openai_fixture_01', replacement: 'sk-veritas_inert_openai_fixture_02' },
    { engine: 'My Gemini API', input: { provider: 'gemini' }, key: 'veritas_inert_gemini_fixture_01', replacement: 'veritas_inert_gemini_fixture_02' },
  ];
  const secretFree = (reply) => {
    const wire = JSON.stringify(reply);
    for (const { key, replacement } of providers) {
      assert.ok(!wire.includes(key) && !wire.includes(replacement), 'Response must not contain fixture key material');
    }
    return reply;
  };
  const login = async (server, credentials) => {
    const reply = await server.call('login', credentials, 200, {}, {});
    assert.ok(reply.cookie && reply.data.actor, 'Expected an authenticated browser');
    return { cookie: reply.cookie, actor: reply.data.actor, workspace };
  };
  const invite = async (server, label, role) => {
    const credentials = {
      username: 'key-' + label, name: 'Fixture ' + label, password: 'Fictional member phrase 402!',
    };
    const { data: invitation } = await server.call('invite', {
      username: credentials.username, label: credentials.name, role, verified: true,
    });
    await server.call('join', { ...credentials, code: invitation.code }, 200, {}, {});
    return { credentials, browser: await login(server, credentials) };
  };
  const read = async (server, browser, engines, allowed) => {
    const { data: mode } = await server.call('state', undefined, 200, {}, browser);
    secretFree(mode);
    assert.deepEqual(mode.engines, engines);
    assert.equal(mode.personalChatConnection ?? false, allowed);
    assert.deepEqual(mode.geminiKeyConnection, allowed ? { model: 'gemini-test', cloud: false } : undefined);
    assert.equal(Boolean(mode.googleChatConnection), false);
    assert.equal(Boolean(mode.syntheticChat), false);
    assert.equal(Boolean(mode.syntheticChatConnections), false);
    assert.equal(mode.workspaceChatModel, undefined);
  };
  const set = async (server, browser, provider, action, status, replacement = false) => {
    const { data: result } = await server.call('chat/connection', {
      action, ...provider.input,
      ...(action === 'connect' ? { secret: replacement ? provider.replacement : provider.key } : {}),
    }, status, {}, browser);
    secretFree(result);
    if (status === 200) assert.deepEqual(result, { connected: action === 'connect' });
  };
  const preview = async (server, browser, engine, status = 200) => {
    const { data: review } = await server.call('agent/controls', { action: 'preview', engine }, status, {}, browser);
    secretFree(review);
    if (status === 200) {
      assert.equal(review.synthetic, false);
      assert.ok(Number.isInteger(review.revision));
      assert.ok(typeof review.providerRevision === 'string' && review.providerRevision.length > 0);
      assert.match(review.instructions, /API key.*charges/i);
      if (engine === 'My Gemini API') assert.match(review.instructions, /gemini-test/);
    }
    return review;
  };

  let server = await start({}, options);
  const claim = await server.call('recover', { ...teamOwner, code: activation });
  assert.ok(claim.cookie && claim.data.actor);
  Object.assign(owner, { cookie: claim.cookie, actor: claim.data.actor, workspace });
  const first = await invite(server, 'first', 'member');
  const second = await invite(server, 'second', 'member');
  const reviewer = await invite(server, 'reviewer', 'reviewer');
  const viewer = await invite(server, 'viewer', 'viewer');
  const otherBrowser = await login(server, first.credentials);
  assert.equal(otherBrowser.actor, first.browser.actor);
  assert.notEqual(otherBrowser.cookie, first.browser.cookie);
  await read(server, first.browser, [], false);
  await read(server, owner, [], false);
  for (const provider of providers) {
    await set(server, first.browser, provider, 'connect', 403);
    await preview(server, first.browser, provider.engine, 403);
  }
  await server.stop();

  server = await start(configured, options);
  for (const browser of [owner, first.browser, otherBrowser, second.browser]) {
    await read(server, browser, [], true);
  }
  for (const { browser } of [reviewer, viewer]) {
    await read(server, browser, [], false);
    for (const provider of providers) {
      await set(server, browser, provider, 'connect', 403);
      await preview(server, browser, provider.engine, 403);
    }
  }

  for (const provider of providers) {
    const { data: rejected } = await server.call('chat/connection', {
      action: 'connect', ...provider.input, secret: 'invalid',
    }, 400, {}, second.browser);
    secretFree(rejected);
    await set(server, first.browser, provider, 'connect', 200);
    for (const browser of [owner, otherBrowser, second.browser]) {
      await preview(server, browser, provider.engine, 403);
    }
  }
  const [openAi, gemini] = providers;
  await read(server, first.browser, providers.map(({ engine }) => engine), true);
  await set(server, otherBrowser, openAi, 'connect', 200);
  await set(server, second.browser, gemini, 'connect', 200);
  await read(server, otherBrowser, [openAi.engine], true);
  await read(server, second.browser, [gemini.engine], true);

  const signedOut = await login(server, first.credentials);
  await set(server, signedOut, openAi, 'connect', 200);
  await read(server, signedOut, [openAi.engine], true);
  await server.call('logout', {}, 200, {}, signedOut);
  const { data: ended } = await server.call('state', undefined, 200, {}, signedOut);
  assert.equal(secretFree(ended).expired, true);
  await preview(server, signedOut, openAi.engine, 401);
  await read(server, await login(server, first.credentials), [], true);
  await read(server, otherBrowser, [openAi.engine], true);

  for (const provider of providers) {
    const old = await preview(server, first.browser, provider.engine);
    await set(server, first.browser, provider, 'connect', 200, true);
    const current = await preview(server, first.browser, provider.engine);
    assert.notEqual(current.providerRevision, old.providerRevision, 'Key replacement must invalidate the prior review');
    const { data: rejected } = await server.call('agent/launch', {
      engine: provider.engine, requestId: randomUUID(), threadId: randomUUID(),
      task: Number.MAX_SAFE_INTEGER, messages: [],
      previewRevision: old.revision, providerRevision: old.providerRevision,
    }, 409, {}, first.browser);
    assert.equal(secretFree(rejected).error, 'Provider settings changed. Review the message again.');
  }

  await set(server, first.browser, openAi, 'disconnect', 200);
  await read(server, first.browser, [gemini.engine], true);
  await preview(server, first.browser, openAi.engine, 403);
  await read(server, otherBrowser, [openAi.engine], true);
  await set(server, first.browser, gemini, 'disconnect', 200);
  await read(server, first.browser, [], true);
  await preview(server, first.browser, gemini.engine, 403);
  await read(server, second.browser, [gemini.engine], true);
  await server.call('role', { id: second.browser.actor, previous: 'member', role: 'viewer' });
  await read(server, second.browser, [], false);
  await preview(server, second.browser, gemini.engine, 403);

  await set(server, first.browser, gemini, 'connect', 200);
  await read(server, first.browser, [gemini.engine], true);
  // The ten changes per minute allowance belongs to the actor across browsers.
  await set(server, otherBrowser, openAi, 'disconnect', 200);
  await set(server, first.browser, gemini, 'connect', 429, true);
  await read(server, first.browser, [gemini.engine], true);
  await set(server, owner, openAi, 'connect', 200);
  await server.stop();
  server = await start(configured, options);
  for (const browser of [first.browser, otherBrowser, owner]) {
    await read(server, browser, [], true);
    for (const provider of providers) await preview(server, browser, provider.engine, 403);
  }
  await read(server, second.browser, [], false);
  await server.stop();

  // The only eligible dispatch uses a separate, fixed loopback host.
  const token = 'inert-workspace-test-only';
  let calls = 0;
  model = createServer(async (request, response) => {
    calls++;
    assert.equal(request.headers.authorization, 'Bearer ' + token);
    assert.equal(request.url, '/chat');
    let body = '';
    for await (const chunk of request) body += chunk;
    assert.equal(JSON.parse(body).model, 'managed');
    assert.ok(!body.includes(token));
    response.end(JSON.stringify({ choices: [{ message: { content: 'Local reply' } }] }));
  });
  await new Promise((ready) => model.listen(0, '127.0.0.1', ready));
  server = await start({
    VERITAS_NATIVE_LOOPBACK_CHAT: '1',
    VERITAS_TEAM_MODEL_URL: 'http://127.0.0.1:' + model.address().port + '/chat',
    VERITAS_TEAM_MODEL_NAME: 'managed',
    VERITAS_TEAM_MODEL_TOKEN: token,
    VERITAS_TEAM_MODEL_MONTHLY_REQUESTS: '1',
  }, options);
  const state = await server.call('state', undefined, 200, {}, first.browser);
  assert.deepEqual(state.data.engines, ['Workspace model']);
  const launch = await reviewed(server, { ...sample(), engine: 'Workspace model' }, false, first.browser);
  const receipt = await server.call('agent/launch', launch, 200, {}, first.browser);
  const completed = await settled(server, lookup(launch, receipt.data), first.browser);
  assert.equal(completed.status, 'completed');
  const denied = await reviewed(server, { ...sample(), engine: 'Workspace model' }, false, owner);
  await server.call('agent/launch', denied, 429, {}, owner);
  assert.equal(calls, 1);
  assert.ok(!JSON.stringify([state, launch, receipt, completed, denied]).includes(token));
  await server.stop();

  console.log('Native private team OpenAI and Gemini key metadata, access, replacement, disconnect and restart passed.');
}

async function verifyGoogleOAuth() {
  const host = 'board-google.fixture.ts.net';
  const data = join(directory, 'google-oauth');
  const credentials = { username: 'fixture-owner', name: 'Fixture Owner', password: 'Fictional oauth phrase 72' };
  const enrolled = [data, host, 'Fixture Google OAuth', credentials.username];
  const invoke = (command, input) => JSON.parse(execFileSync(binary, [command, ...input], {
    env: { PATH: '/usr/bin:/bin' }, timeout: 10_000,
  }));
  const { workspace } = invoke('plan-team', enrolled);
  const key = invoke('enroll-team', [...enrolled, workspace]);
  const owner = {};
  const options = { data, host, identity: owner };
  const client = 'fictional-client.apps.googleusercontent.com';
  const secret = 'fictional-oauth-secret-for-wire-metadata-only';
  const project = 'fixture-google-quota';
  const configured = {
    VERITAS_TEAM_GOOGLE_CLIENT_ID: client,
    VERITAS_TEAM_GOOGLE_CLIENT_SECRET: secret,
    VERITAS_TEAM_GOOGLE_PROJECT: project,
    VERITAS_TEAM_GOOGLE_MODEL: 'gemini-fixture',
  };
  let server = await start({ ...configured, VERITAS_TEAM_GOOGLE_PROJECT: '../unavailable' }, options);
  const activation = await server.call('recover', { ...credentials, code: (await readFile(key.keyFile, 'utf8')).trim() });
  Object.assign(owner, { workspace, cookie: activation.cookie, actor: activation.data.actor });
  assert.equal(Boolean((await server.call('state')).data.googleChatConnection), false);
  await server.call('chat/oauth', { action: 'begin' }, 403);

  const restricted = { username: 'fixture-viewer', name: 'Fixture Viewer', password: 'Fictional viewer phrase 77' };
  const invite = await server.call('invite', { username: restricted.username, role: 'viewer', label: restricted.name, verified: true });
  await server.call('join', { ...restricted, code: invite.data.code }, 200, {}, {});
  const viewer = await server.call('login', restricted, 200, {}, {});
  const browser = { workspace, cookie: viewer.cookie, actor: viewer.data.actor };
  await server.stop();

  server = await start(configured, options);
  const state = (await server.call('state')).data;
  assert.equal(state.googleChatConnection, true);
  assert.equal(state.googleChatProject, project);
  assert.deepEqual(state.engines, []);
  assert.equal(Boolean((await server.call('state', undefined, 200, {}, browser)).data.googleChatConnection), false);
  await server.call('chat/oauth', { action: 'begin' }, 403, {}, browser);
  await server.call('agent/controls', { action: 'preview', engine: 'My Gemini' }, 403);

  const waiting = await server.call('chat/oauth', { action: 'begin' });
  const consent = new URL(waiting.data.url);
  assert.equal(consent.origin, 'https://accounts.google.com');
  assert.equal(consent.pathname, '/o/oauth2/v2/auth');
  assert.equal(consent.searchParams.get('client_id'), client);
  assert.equal(consent.searchParams.get('redirect_uri'), 'https://' + host + '/chat/oauth/google');
  assert.equal(consent.searchParams.get('response_type'), 'code');
  assert.equal(consent.searchParams.get('access_type'), 'online');
  assert.equal(consent.searchParams.get('code_challenge_method'), 'S256');
  assert.match(consent.searchParams.get('code_challenge'), /^[A-Za-z0-9_-]{43}$/);
  const nonce = consent.searchParams.get('state');
  assert.match(nonce, /^[A-Za-z0-9_-]{43}$/);
  assert.ok(!JSON.stringify([state, waiting.data]).includes(secret));
  assert.equal(waiting.data.synthetic, undefined);

  // Only inspect the authorization URL. Error callbacks never exchange a code.
  const rejected = '/chat/oauth/google?' + new URLSearchParams({ state: nonce, error: 'access_denied' });
  assert.equal((await server.call(rejected, undefined, 303, {}, browser)).location, '/#provider-error');
  assert.equal((await server.call(rejected, undefined, 303)).location, '/#provider-error');
  assert.equal((await server.call(rejected, undefined, 303)).location, '/#provider-error');
  assert.deepEqual((await server.call('state')).data.engines, []);

  const next = new URL((await server.call('chat/oauth', { action: 'begin' })).data.url);
  assert.notEqual(next.searchParams.get('state'), nonce);
  assert.notEqual(next.searchParams.get('code_challenge'), consent.searchParams.get('code_challenge'));
  await server.call('chat/oauth', { action: 'disconnect' });
  await server.stop();

  server = await start({
    ...configured, VERITAS_SYNTHETIC_CHAT: '1', VERITAS_SYNTHETIC_CHAT_CONNECTIONS: '1',
  }, options);
  const mock = await server.call('chat/oauth', { action: 'begin' });
  const local = new URL(mock.data.url);
  assert.equal(local.origin, 'https://' + host);
  assert.equal(local.pathname, '/chat/oauth/google');
  assert.equal(mock.data.synthetic, true);
  const callback = local.pathname + local.search;
  assert.equal((await server.call(callback, undefined, 303)).location, '/#provider-connected');
  assert.equal((await server.call(callback, undefined, 303)).location, '/#provider-error');
  assert.ok((await server.call('state')).data.engines.includes('My Gemini'));
  await server.call('chat/oauth', { action: 'disconnect' });
  assert.ok(!(await server.call('state')).data.engines.includes('My Gemini'));
  await server.stop();
  console.log('Google sign-in URL, local error callbacks, role denial and synthetic isolation passed without an external connection.');
}

async function verifyLoopbackTls() {
  const generate = (...args) => execFileSync('openssl', args, {
    cwd: directory, stdio: 'ignore', timeout: 10_000,
  });
  generate('req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'ca.key', '-out', 'ca.pem',
    '-days', '1', '-subj', '/CN=Local fixture authority', '-addext', 'basicConstraints=critical,CA:TRUE');
  generate('req', '-new', '-newkey', 'rsa:2048', '-nodes', '-keyout', 'server.key', '-out', 'server.csr',
    '-subj', '/CN=localhost');
  await writeFile(join(directory, 'extensions'), 'subjectAltName=DNS:localhost\nbasicConstraints=CA:FALSE\n');
  generate('x509', '-req', '-in', 'server.csr', '-CA', 'ca.pem', '-CAkey', 'ca.key', '-CAcreateserial',
    '-days', '1', '-out', 'server.pem', '-extfile', 'extensions');
  const calls = [];
  model = createSecureServer({
    key: await readFile(join(directory, 'server.key')), cert: await readFile(join(directory, 'server.pem')),
  }, (req, res) => {
    calls.push([req.method, req.url, req.headers.host, req.headers.authorization]);
    req.resume();
    res.end(JSON.stringify({ choices: [{ message: { content: 'Trusted fixture reply' } }] }));
  });
  await new Promise((ready, reject) => model.once('error', reject).listen(0, '127.0.0.1', ready));
  const port = model.address().port;
  const path = '/chat%20model?version=2&format=json';
  for (const [host, trust] of [['localhost', false], ['127.0.0.1', true], ['localhost', true]]) {
    const server = await start({
      VERITAS_NATIVE_LOOPBACK_CHAT: '1',
      VERITAS_MODEL_URL: `https://${host}:${port}${path}`,
      VERITAS_MODEL_TOKEN: 'fictional-tls-token',
      ...(trust ? { VERITAS_NATIVE_LOOPBACK_CA: join(directory, 'ca.pem') } : {}),
    });
    if (!account.actor) {
      const { data, cookie } = await server.call('setup', {
        username: 'local-fixture', name: 'Fixture Owner', password: 'Fictional fixture phrase 71',
      });
      Object.assign(account, { cookie, actor: data.actor });
      account.workspace = (await server.call('state')).data.workspace;
    }
    const request = await reviewed(server, sample(), false);
    const launch = await server.call('agent/launch', request);
    const receipt = await settled(server, lookup(request, launch.data));
    if (host === 'localhost' && trust) {
      assert.equal(receipt.reply, 'Trusted fixture reply');
      assert.deepEqual(calls, [['POST', path, `localhost:${port}`, 'Bearer fictional-tls-token']]);
    } else {
      assert.equal(receipt.status, 'failed');
      assert.deepEqual(calls, []);
    }
    assert.doesNotMatch(JSON.stringify(receipt), /fictional-tls-token|version=2/);
    await server.stop();
  }
  console.log('Verified local TLS trust, host identity, path, query and scoped token.');
}

async function verifyProviders() {
  const plain = await start({});
  const { data: setup, cookie } = await plain.call('setup', {
    username: 'local-fixture', name: 'Fixture Owner', password: 'Fictional fixture phrase 71',
  });
  Object.assign(account, { cookie, actor: setup.actor });
  const { data: state } = await plain.call('state');
  account.workspace = state.workspace;
  assert.deepEqual(state.engines, []);
  assert.equal(state.syntheticChat, undefined);
  const { data: absentPi } = await plain.call('pi/check', {});
  assert.equal(absentPi.enabled, false);
  assert.equal(absentPi.executable, 'missing');
  await plain.call('pi/check', { arguments: [] }, 400);
  await plain.call('agent/launch', sample(), 503);
  await plain.stop();

  let server = await start(synthetic);
  const { data: enabled } = await server.call('state');
  assert.deepEqual(enabled.engines, ['Veritas']);
  assert.equal(enabled.syntheticChat, true);
  const thread = randomUUID();
  const { data: saved } = await server.call('save', {
    name: 'Fixture Owner', mutation: randomUUID(), revision: enabled.revision, version: enabled.version,
    data: {
      ...(enabled.shared ?? {}), ...enabled.prefs, projects: ['Fixture project'], types: ['Work'], templates: [], messages: [],
      tasks: [{ id: 7, p: 0, s: 0, type: 0, bin: '', title: 'Fixture task', desc: '', date: '',
        priority: 2, owner: -1, reviewer: -1, events: [], checks: [], minutes: 0, output: '' }],
      chats: [{ id: thread, task: 7, project: 0, title: 'Fixture chat', messages: [] }],
    },
  });
  const request = { ...sample(thread), task: 7 };
  await server.call('agent/launch', request, 409);
  const approved = await reviewed(server, request);
  const { data: first } = await server.call('agent/launch', approved);
  assert.equal(first.status, 'running');
  const key = lookup(approved, first);
  const completed = await settled(server, key);
  assert.equal(completed.status, 'completed');
  assert.equal(completed.reply, 'Fixture reply for review.');
  assert.equal(completed.synthetic, true);
  assert.deepEqual((await server.call('agent/launch', approved)).data, completed);
  await server.call('agent/launch', { ...approved, messages: [{ role: 'user', content: 'Changed fixture' }] }, 409);
  const { data: afterReply } = await server.call('state');
  assert.equal(afterReply.revision, saved.revision);
  assert.equal(afterReply.shared.tasks[0].title, 'Fixture task');
  await server.stop();

  server = await start({ ...synthetic, VERITAS_SYNTHETIC_CHAT_MODE: 'slow' });
  const cancelled = await reviewed(server, sample());
  const { data: queued } = await server.call('agent/launch', cancelled);
  const queuedKey = lookup(cancelled, queued);
  await server.call('agent/cancel', { ...queuedKey, attemptId: randomUUID() }, 404);
  const { data: stopped } = await server.call('agent/cancel', queuedKey);
  assert.equal(stopped.status, 'cancelled');
  assert.deepEqual((await server.call('agent/status', queuedKey)).data, stopped);
  const interrupted = await reviewed(server, sample());
  const { data: launched } = await server.call('agent/launch', interrupted);
  const launchedKey = lookup(interrupted, launched);
  await server.stop('SIGKILL');

  server = await start(synthetic);
  const { data: recovered } = await server.call('agent/status', launchedKey);
  assert.equal(recovered.status, 'interrupted');
  assert.equal(recovered.attemptId, launched.attemptId);
  assert.deepEqual((await server.call('agent/launch', interrupted)).data, recovered);
  const limited = await reviewed(server, sample());
  const { data: refusal } = await server.call('agent/launch', limited, 429);
  assert.equal(refusal.error, 'Monthly run limit reached.');
  await server.stop();

  const observed = [];
  let stalled = 0;
  model = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const packet = JSON.parse(Buffer.concat(chunks));
    assert.equal(request.method, 'POST');
    assert.equal(request.url, '/v1/chat/completions');
    assert.equal(request.headers.authorization, undefined);
    assert.ok(['fixture-model', 'fixture-fast'].includes(packet.model));
    assert.equal(packet.stream, false);
    assert.equal(packet.max_tokens, 1024);
    const text = packet.messages.at(-1).content;
    observed.push(text);
    if (text === 'stall') {
      response.once('close', () => { stalled++; });
      return;
    }
    if (text === 'quota') {
      response.writeHead(429).end();
      return;
    }
    if (text === 'unavailable') {
      response.writeHead(404).end();
      return;
    }
    if (text === 'timeout') {
      response.writeHead(504).end();
      return;
    }
    if (text === 'oversize') {
      response.writeHead(200).end('x'.repeat(128_001));
      return;
    }
    if (text === 'redirect') {
      response.writeHead(307, { location: '/unexpected' }).end();
      return;
    }
    response.writeHead(200, { 'content-type': 'application/json' });
    response.write('{"choices":[{"message":{"content":');
    response.end('"Loopback work product."}}]}');
  });
  await new Promise((ready) => model.listen(0, '127.0.0.1', ready));
  const endpoint = `http://127.0.0.1:${model.address().port}/v1/chat/completions`;
  const configured = {
    VERITAS_NATIVE_LOOPBACK_CHAT: '1',
    VERITAS_MODEL_URL: endpoint,
    VERITAS_MODEL_NAME: 'fixture-model',
    VERITAS_HARNESS_URL: endpoint,
    VERITAS_HARNESS_NAME: 'fixture-model',
  };
  server = await start(configured);
  assert.deepEqual((await server.call('state')).data.engines, ['Veritas', 'My harness']);
  async function useLoopback(text, options = {}) {
    const request = await reviewed(server, {
      ...sample(), ...options, messages: [{ role: 'user', content: text }],
    }, false);
    const { data } = await server.call('agent/launch', request);
    return lookup(request, data);
  }
  const actual = await useLoopback('review fixture', { task: 7, threadId: thread, engine: 'My harness' });
  const work = await settled(server, actual);
  assert.equal(work.status, 'completed');
  assert.equal(work.synthetic, false);
  assert.equal(work.reply, 'Loopback work product.');
  const { data: reviewState } = await server.call('state');
  assert.equal(reviewState.revision, saved.revision);
  const output = work.reply + '\n\nFrom My harness · Chat attempt ' + work.attemptId;
  const { data: reviewedSave } = await server.call('save', {
    name: 'Fixture Owner', mutation: randomUUID(), revision: reviewState.revision, version: reviewState.version,
    data: { ...reviewState.shared, ...reviewState.prefs, tasks: [{ ...reviewState.shared.tasks[0], output }] },
  });
  const { data: reviewedState } = await server.call('state');
  assert.equal(reviewedState.revision, reviewedSave.revision);
  assert.equal(reviewedState.shared.tasks[0].output, output);
  for (const [mode, notice] of [
    ['quota', 'The provider reported a quota or rate limit.'],
    ['unavailable', 'Agent unavailable. Check the connection and try again.'],
    ['timeout', 'Agent request timed out.'],
    ['oversize', 'Agent unavailable. Check the connection and try again.'],
    ['redirect', 'Agent unavailable. Check the connection and try again.'],
  ]) {
    const result = await settled(server, await useLoopback(mode));
    assert.equal(result.status, 'failed');
    assert.equal(result.notice, notice);
    assert.equal(result.reply, undefined);
  }
  const pending = await useLoopback('stall');
  for (let count = 0; count < 20 && !observed.includes('stall'); count++) await pause(20);
  assert.equal(observed.at(-1), 'stall');
  assert.equal((await server.call('agent/cancel', pending)).data.status, 'cancelled');
  for (let count = 0; count < 25 && stalled === 0; count++) await pause(20);
  assert.equal(stalled, 1, 'Cancellation closes the loopback connection');
  assert.deepEqual(observed, ['review fixture', 'quota', 'unavailable', 'timeout', 'oversize', 'redirect', 'stall']);
  await server.stop();

  const monitors = {
    VERITAS_SYNTHETIC_CHAT: '1',
    VERITAS_SYNTHETIC_CHAT_MONTHLY_REQUESTS: '20',
    VERITAS_SYNTHETIC_PI: '1',
    VERITAS_SYNTHETIC_REX: '1',
  };
  server = await start({ ...monitors, VERITAS_SYNTHETIC_PI_MODE: 'missing-model' });
  const { data: missingPi } = await server.call('pi/check', {});
  assert.equal(missingPi.protocol, 'compatible');
  assert.equal(missingPi.model, 'missing');
  assert.equal((await server.call('state')).data.piReview, undefined);
  await server.stop();

  server = await start({ ...monitors, VERITAS_SYNTHETIC_CHAT_MODE: 'slow' });
  const { data: readyPi } = await server.call('pi/check', {});
  assert.equal(readyPi.protocol, 'compatible');
  assert.equal(readyPi.model, 'available');
  assert.equal(readyPi.version, '1.12.0');
  const { data: piState } = await server.call('state');
  assert.deepEqual(piState.engines, ['Veritas']);
  assert.equal(piState.piReview, 'fixture-pi');
  const secondThread = randomUUID();
  await server.call('save', {
    name: 'Fixture Owner', mutation: randomUUID(), revision: piState.revision, version: piState.version,
    data: {
      ...piState.shared, ...piState.prefs,
      tasks: [...piState.shared.tasks, { ...piState.shared.tasks[0], id: 8, title: 'Second fixture task', output: '' }],
      chats: [...piState.prefs.chats, { id: secondThread, task: 8, project: 0, title: 'Second chat', messages: [] }],
    },
  });
  const unlinkedPi = await reviewed(server, { ...sample(), engine: 'Pi' });
  await server.call('agent/launch', unlinkedPi, 409);
  async function startPi(task, threadId) {
    const request = await reviewed(server, { ...sample(threadId), task, engine: 'Pi' });
    const { data } = await server.call('agent/launch', request);
    assert.equal(data.task, task);
    return { request, ref: lookup(request, data) };
  }
  const piA = await startPi(7, thread);
  const piB = await startPi(8, secondThread);
  async function streaming(key) {
    for (let count = 0; count < 30; count++) {
      const { data } = await server.call('agent/status', key);
      if (data.progress?.phase === 'streaming') return data;
      await pause(20);
    }
    assert.fail('Expected Pi streaming progress');
  }
  assert.equal((await streaming(piA.ref)).attemptId, piA.ref.attemptId);
  assert.equal((await streaming(piB.ref)).attemptId, piB.ref.attemptId);
  const firstPick = (await server.call('agent/attempts', { task: 7 })).data.current.ref;
  const secondPick = (await server.call('agent/attempts', { task: 8 })).data.current.ref;
  const firstMonitor = { task: 7, ref: firstPick, session: 'session:10000000-0000-4000-8000-000000000001' };
  const secondMonitor = { task: 8, ref: secondPick, session: 'session:10000000-0000-4000-8000-000000000002' };
  await server.call('agent/monitor', { ...firstMonitor, session: 'session:' + randomUUID() }, 409);
  const { data: firstViewer } = await server.call('agent/monitor', firstMonitor);
  const { data: secondViewer } = await server.call('agent/monitor', secondMonitor);
  assert.notEqual(firstViewer.block, secondViewer.block);
  assert.equal(firstViewer.status, 'working');
  const viewerA = { ...firstMonitor, window: firstViewer.window, block: firstViewer.block };
  const viewerB = { ...secondMonitor, window: secondViewer.window, block: secondViewer.block };
  await server.call('agent/monitor', { ...viewerA, action: 'poll', block: 'block:' + randomUUID() }, 409);
  await server.call('agent/monitor', { ...viewerA, action: 'disconnect' });
  await server.call('agent/monitor', { ...viewerA, action: 'poll' }, 409);
  assert.equal((await server.call('agent/monitor', { ...viewerA, action: 'resume' })).data.block, firstViewer.block);
  const alternate = await server.call('login', {
    username: 'local-fixture', password: 'Fictional fixture phrase 71',
  }, 200, {}, {});
  const otherLocalBrowser = { ...account, cookie: alternate.cookie };
  await server.call('agent/status', piA.ref, 404, {}, otherLocalBrowser);
  await server.call('agent/monitor', { ...viewerA, action: 'resume' }, 409, {}, otherLocalBrowser);
  assert.equal((await server.call('agent/cancel', piA.ref)).data.status, 'cancelled');
  assert.equal((await server.call('agent/monitor', { ...viewerA, action: 'poll' })).data.status, 'failed');
  assert.equal((await server.call('agent/monitor', { ...viewerB, action: 'poll' })).data.status, 'working');
  await server.stop('SIGKILL');

  server = await start(monitors);
  const stoppedPi = (await server.call('agent/status', piB.ref)).data;
  assert.equal(stoppedPi.status, 'interrupted');
  assert.equal((await server.call('agent/launch', piB.request)).data.attemptId, piB.ref.attemptId);
  const resumed = (await server.call('agent/monitor', { ...viewerB, action: 'resume' })).data;
  assert.equal(resumed.block, secondViewer.block);
  assert.equal(resumed.status, 'failed');
  assert.equal((await server.call('agent/attempts', { task: 8 })).data.items.length, 1);
  const reviewPi = await startPi(7, thread);
  const settledPi = await settled(server, reviewPi.ref);
  assert.equal(settledPi.reply, 'Pi fixture reply for review.');
  assert.equal(settledPi.progress.phase, 'review');
  assert.deepEqual(settledPi.progress.usage, { input: 12, output: 8 });
  await server.call('agent/monitor', { ...viewerA, action: 'resume' }, 409);
  await server.stop();

  await verifyManaged(endpoint, observed);
  console.log('RS12 native HTTP passed reviewed work product, cancellation, restart, replay, quotas, bounded loopback replies, managed approval, private connections and Pi/Rex fixtures.');
}

async function verifyManaged(endpoint, observed, onlyModels = false) {
  const initialCalls = observed.length;
  const teamDirectory = join(directory, 'team');
  const host = 'board-providers.fixture.ts.net';
  const teamOwner = { username: 'fixture-owner', name: 'Fixture Team Owner', password: 'Fictional team owner phrase 23' };
  const names = [teamDirectory, host, 'Fixture team', teamOwner.username];
  const invoke = (action, args) => JSON.parse(execFileSync(binary, [action, ...args], {
    env: { PATH: '/usr/bin:/bin' }, timeout: 10_000,
  }));
  const plan = invoke('plan-team', names);
  const enrolled = invoke('enroll-team', [...names, plan.workspace]);
  const activation = (await readFile(enrolled.keyFile, 'utf8')).trim();
  const owner = {};
  const teamOptions = { data: teamDirectory, identity: owner, host };
  const teamConfiguration = {
    VERITAS_NATIVE_LOOPBACK_CHAT: '1',
    VERITAS_TEAM_MODEL_URL: endpoint,
    VERITAS_TEAM_MODEL_NAME: 'fixture-model',
    VERITAS_TEAM_MODEL_EXTRA_MODELS: 'fixture-fast',
    VERITAS_TEAM_MODEL_MONTHLY_REQUESTS: '2',
  };
  let server = await start(teamConfiguration, teamOptions);
  const claimed = await server.call('recover', { ...teamOwner, code: activation });
  Object.assign(owner, { cookie: claimed.cookie, actor: claimed.data.actor, workspace: plan.workspace });
  const { data: originalModels } = await server.call('state');
  const initialSettings = originalModels.workspaceChatSettings;
  assert.deepEqual(originalModels.engines, ['Workspace model']);
  assert.deepEqual(initialSettings.models, [
    { model: 'fixture-model', approved: true }, { model: 'fixture-fast', approved: false },
  ]);
  const memberData = { username: 'fixture-member', name: 'Fixture Member', password: 'Fictional team member phrase 11' };
  const { data: invitation } = await server.call('invite', {
    username: memberData.username, label: memberData.name, role: 'member', verified: true,
  });
  await server.call('join', { ...memberData, code: invitation.code }, 200, {}, {});
  const signedIn = await server.call('login', memberData, 200, {}, {});
  const member = { cookie: signedIn.cookie, actor: signedIn.data.actor, workspace: plan.workspace };
  assert.equal((await server.call('state', undefined, 200, {}, member)).data.workspaceChatSettings, undefined);
  await server.call('chat/workspace-models', { revision: initialSettings.revision, models: ['fixture-fast'] }, 403, {}, member);
  const deniedPreview = await server.call('agent/controls', {
    action: 'preview', engine: 'Workspace model:fixture-fast',
  }, 403, {}, member);
  assert.equal(deniedPreview.data.error, 'Local owner required.');
  await server.call('chat/workspace-models', { revision: initialSettings.revision, models: ['wrong-model'] }, 400);
  const active = await reviewed(server, {
    ...sample(), engine: 'Workspace model', messages: [{ role: 'user', content: 'stall' }],
  }, false);
  const { data: activeReceipt } = await server.call('agent/launch', active);
  const activeKey = lookup(active, activeReceipt);
  for (let count = 0; count < 20 && observed.length === initialCalls; count++) await pause(20);
  assert.equal(observed.length, initialCalls + 1);
  assert.equal(observed.at(-1), 'stall');
  await server.call('agent/status', activeKey, 404, {}, member);
  const { data: updated } = await server.call('chat/workspace-models', {
    revision: initialSettings.revision, models: ['fixture-fast'],
  });
  assert.notEqual(updated.revision, initialSettings.revision);
  assert.equal((await settled(server, activeKey)).status, 'cancelled');
  await server.call('chat/workspace-models', { revision: initialSettings.revision, models: ['fixture-model'] }, 409);
  const { data: memberState } = await server.call('state', undefined, 200, {}, member);
  assert.deepEqual(memberState.engines, ['Workspace model:fixture-fast']);
  const retiredPreview = await server.call('agent/controls', {
    action: 'preview', engine: 'Workspace model',
  }, 403, {}, member);
  assert.equal(retiredPreview.data.error, 'Local owner required.');
  assert.equal(memberState.workspaceChatModel, undefined);
  const memberRequest = await reviewed(server, { ...sample(), engine: 'Workspace model:fixture-fast' }, false, member);
  const memberResponse = await server.call('agent/launch', memberRequest, 200, {}, member);
  assert.equal((await settled(server, lookup(memberRequest, memberResponse.data), member)).status, 'completed');
  const denied = await reviewed(server, { ...sample(), engine: 'Workspace model:fixture-fast' }, false);
  await server.call('agent/launch', denied, 429);
  await server.stop();
  server = await start(teamConfiguration, teamOptions);
  assert.equal((await server.call('state')).data.workspaceChatSettings.revision, updated.revision);
  assert.deepEqual((await server.call('state', undefined, 200, {}, member)).data.engines, ['Workspace model:fixture-fast']);
  await server.stop();

  if (onlyModels) return;
  const connections = { VERITAS_SYNTHETIC_CHAT: '1', VERITAS_SYNTHETIC_CHAT_CONNECTIONS: '1' };
  server = await start(connections, teamOptions);
  await server.call('chat/connection', { action: 'connect', secret: 'invalid' }, 400, {}, member);
  const openAi = { action: 'connect', secret: 'sk-veritas-fixture-only-openai-key' };
  const gemini = { action: 'connect', provider: 'gemini', secret: 'veritas-fixture-only-gemini-api-key' };
  assert.deepEqual((await server.call('chat/connection', openAi, 200, {}, member)).data, { connected: true });
  assert.deepEqual((await server.call('chat/connection', gemini, 200, {}, member)).data, { connected: true });
  const otherLogin = await server.call('login', memberData, 200, {}, {});
  const otherBrowser = { ...member, cookie: otherLogin.cookie };
  assert.deepEqual((await server.call('state', undefined, 200, {}, member)).data.engines, ['My OpenAI', 'My Gemini API']);
  assert.deepEqual((await server.call('state', undefined, 200, {}, otherBrowser)).data.engines, []);
  assert.deepEqual((await server.call('state')).data.engines, []);
  const outdated = await reviewed(server, { ...sample(), engine: 'My OpenAI' }, true, member);
  await server.call('chat/connection', openAi, 200, {}, member);
  await server.call('agent/launch', outdated, 409, {}, member);
  const personal = await reviewed(server, { ...sample(), engine: 'My OpenAI' }, true, member);
  const privateReply = await server.call('agent/launch', personal, 200, {}, member);
  const privateRef = lookup(personal, privateReply.data);
  await server.call('agent/status', privateRef, 404, {}, otherBrowser);
  assert.equal((await settled(server, privateRef, member)).status, 'completed');
  const startedOAuth = await server.call('chat/oauth', { action: 'begin' }, 200, {}, member);
  const redirect = new URL(startedOAuth.data.url);
  assert.equal(redirect.origin, 'https://' + host);
  assert.equal(redirect.pathname, '/chat/oauth/google');
  assert.equal(startedOAuth.data.synthetic, true);
  const callback = redirect.pathname + redirect.search;
  assert.equal((await server.call(callback, undefined, 303, {}, otherBrowser)).location, '/#provider-error');
  assert.equal((await server.call(callback, undefined, 303, {}, member)).location, '/#provider-connected');
  assert.equal((await server.call(callback, undefined, 303, {}, member)).location, '/#provider-error');
  assert.deepEqual((await server.call('state', undefined, 200, {}, member)).data.engines, ['My OpenAI', 'My Gemini', 'My Gemini API']);
  await server.call('chat/oauth', { action: 'disconnect' }, 200, {}, member);
  await server.call('chat/connection', { action: 'disconnect', provider: 'gemini' }, 200, {}, member);
  assert.deepEqual((await server.call('state', undefined, 200, {}, member)).data.engines, ['My OpenAI']);
  await server.stop();
  server = await start(connections, teamOptions);
  assert.deepEqual((await server.call('state', undefined, 200, {}, member)).data.engines, []);
  await server.stop();
}

async function verifyManagedOnly() {
  const observed = [];
  model = createServer(async (request, response) => {
    let data = '';
    for await (const chunk of request) data += chunk;
    const packet = JSON.parse(data);
    const text = packet.messages.at(-1).content;
    observed.push(text);
    assert.equal(packet.model, text === 'stall' ? 'fixture-model' : 'fixture-fast');
    if (text !== 'stall') response.end(JSON.stringify({ choices: [{ message: { content: 'Fixture' } }] }));
  });
  await new Promise((ready, reject) => model.once('error', reject).listen(0, '127.0.0.1', ready));
  await verifyManaged(`http://127.0.0.1:${model.address().port}/model`, observed, true);
  assert.deepEqual(observed, ['stall', 'Fictional private conversation']);
  console.log('Verified managed previews, model withdrawal, budget and restart.');
}

try {
  if (args.includes('--managed')) await verifyManagedOnly();
  else if (args.includes('--loopback-tls')) await verifyLoopbackTls();
  else if (googleOnly) await verifyGoogleOAuth();
  else if (personalKeysOnly) await verifyPersonalKeys();
  else await verifyProviders();
} finally {
  await Promise.all([...children].map((child) => new Promise((closed) => {
    child.once('close', closed);
    child.kill('SIGKILL');
  })));
  if (model) {
    model.closeAllConnections();
    await new Promise((closed) => model.close(closed));
  }
  await rm(directory, { recursive: true, force: true });
}
