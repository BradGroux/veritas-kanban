// Private Chat evidence from disposable HTTPS workspaces. All credentials are fictional.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer, request as httpRequest } from 'node:http';
import { request } from 'node:https';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import caseMatrix from './authorized-chat.json' with { type: 'json' };
import { privateKey, workspaceFixture } from './identity-support.mjs';
import { certificate, proxy } from './network.mjs';
import { sentence } from './refusals.mjs';

const supportedCases = new Set(caseMatrix);
const upstream = fileURLToPath(new URL('../../standalone/server.js', import.meta.url));
const callback = '/chat/oauth/google';
const sandbox = '(version 1)(allow default)(deny network-outbound)' +
  '(allow network-outbound (remote ip "localhost:*"))';
const client = 'fictional-chat-fixture.apps.googleusercontent.com';
const secret = 'fictional-chat-fixture-google-secret';
const project = 'fixture-chat-google';
const code = 'fictional-reference-oauth-code';
const scopes = ['https://www.googleapis.com/auth/cloud-platform',
  'https://www.googleapis.com/auth/generative-language.retriever'];
const primary = 'primary-fixture-model', second = 'secondary-fixture-model';
const header = 'x-veritas-workspace';

export function supports(slug) {
  return supportedCases.has(slug);
}

// The frozen reference accepts fetch as its OAuth transport. Override it in
// the disposable Node process only. No live issuer or bearer token is used.
export function fixtureFetch(observation) {
  return `
    import { createHash } from 'node:crypto';
    import { appendFileSync } from 'node:fs';
    const realFetch = globalThis.fetch;
    globalThis.fetch = async (url, options) => {
      const destination = new URL(url);
      if (destination.protocol === 'http:' && destination.hostname === '127.0.0.1')
        return realFetch(url, options);
      if (destination.href !== 'https://oauth2.googleapis.com/token') throw Error('Outside chat fixture');
      const read = name => options.body.get(name);
      if (options.method !== 'POST' || options.redirect !== 'error' || read('client_id') !== ${JSON.stringify(client)}
        || read('client_secret') !== ${JSON.stringify(secret)} || read('code') !== ${JSON.stringify(code)}
        || read('grant_type') !== 'authorization_code' || !/^[A-Za-z0-9_-]{43}$/.test(read('code_verifier')))
        return new Response(null, {status:400});
      appendFileSync(${JSON.stringify(observation)}, JSON.stringify({
        challenge: createHash('sha256').update(read('code_verifier')).digest('base64url'),
        redirect: read('redirect_uri'),
      }) + '\\n', {mode:0o600});
      return Response.json({scope:${JSON.stringify(scopes.join(' '))}, token_type:'Bearer',
        access_token:'fictional-issuer-access-token', expires_in:60});
    };
  `;
}

export async function start(root, fixture, binary, environment) {
  assert.equal(process.platform, 'darwin', 'Use a local service with the verified macOS loopback sandbox.');
  const command = binary ?? process.execPath;
  const argv = binary ? ['serve', '--data', fixture.dir, '--port', '0'] : [upstream];
  const child = spawn('/usr/bin/sandbox-exec', ['-p', sandbox, command, ...argv], {
    cwd: root, env: { HOME: root, PATH: '/usr/bin:/bin', LANG: 'C', PORT: '0',
      VERITAS_DATA: fixture.dir, VERITAS_TEAM_HOST: fixture.host, ...environment },
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const closed = new Promise(resolve => {
    child.once('error', () => resolve());
    child.once('close', resolve);
  });
  const output = createInterface({ input: child.stdout });
  async function stop() {
    child.kill();
    const kill = setTimeout(() => child.kill('SIGKILL'), 3000);
    try { await closed; } finally { clearTimeout(kill); }
  }
  try {
    const bound = new Promise(resolve => output.on('line', line => {
      if (/^VERITAS listening at http:\/\/127\.0\.0\.1:\d+$/.test(line)) resolve(line.split(' ').at(-1));
    }));
    const local = await Promise.race([bound, closed, once(AbortSignal.timeout(10000), 'abort').catch(() => null)]);
    assert.equal(typeof local, 'string', 'Isolated Chat service failed to start.');
    return { url: local, stop };
  } catch (error) {
    await stop();
    throw error;
  } finally {
    output.close();
    child.stdout.resume();
  }
}

export function browser(edge, host, workspace) {
  let cookie, actor;
  return async (path, input, options = {}) => {
    const method = options.method ?? (input === undefined ? 'GET' : 'POST');
    const body = input === undefined ? undefined : JSON.stringify(input);
    const local = options.local;
    if (local !== undefined) assert.match(local, /^http:\/\/127\.0\.0\.1:[1-9]\d{0,4}$/);
    const send = local ? httpRequest : request;
    const req = send((local ?? ('https://' + edge.base)) + path, {
      ...(local ? {} : edge.options), agent: false, method,
      headers: {
        ...(local ? {} : { host }), origin: local ?? ('https://' + host),
        ...(cookie ? { cookie, 'x-veritas-user': actor, [header]: workspace } : {}),
        ...(body === undefined ? {} : { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }),
      }, signal: AbortSignal.timeout(10000),
    });
    const incoming = once(req, 'response');
    req.end(body);
    const [response] = await incoming;
    const authorized = local ? true : response.socket.authorized;
    let text = '';
    for await (const part of response.setEncoding('utf8')) text += part;
    const mime = response.headers['content-type'];
    const data = text && mime?.startsWith('application/json') ? sentence(response.statusCode, JSON.parse(text)) : {};
    const setCookie = response.headers['set-cookie']?.[0];
    if (setCookie) {
      cookie = setCookie.split(';')[0];
      actor = data.actor ?? actor;
    }
    return { status: response.statusCode, data, authorized, mime,
      location: response.headers.location, cache: response.headers['cache-control'], cookie: Boolean(setCookie) };
  };
}

function ok(reply, status) {
  return reply.authorized === true && !reply.cookie && reply.status === status;
}

function offers(state, engine) {
  return ok(state, 200) && Array.isArray(state.data.engines) && state.data.engines.includes(engine);
}

function oauthUrl(reply, host, engine) {
  if (!ok(reply, 200) || typeof reply.data.url !== 'string') return null;
  const url = new URL(reply.data.url);
  if (engine === 'native') {
    return reply.data.synthetic === true && url.origin === 'https://' + host && url.pathname === callback
      && url.searchParams.get('code') === 'veritas-fixture-only-google-code' && url.searchParams.has('state') ? url : null;
  }
  const fields = url.searchParams;
  return url.origin === 'https://accounts.google.com' && url.pathname === '/o/oauth2/v2/auth'
    && fields.get('client_id') === client && fields.get('redirect_uri') === 'https://' + host + callback
    && fields.get('response_type') === 'code' && fields.get('access_type') === 'online'
    && fields.get('code_challenge_method') === 'S256'
    && /^[A-Za-z0-9_-]{43}$/.test(fields.get('code_challenge') ?? '')
    && /^[A-Za-z0-9_-]{43}$/.test(fields.get('state') ?? '')
    && fields.get('scope') === scopes.join(' ') && !url.href.includes(secret) ? url : null;
}

function redirect(reply, success = false) {
  return ok(reply, 303) && reply.location === (success ? '/#provider-connected' : '/#provider-error')
    && reply.cache === 'no-store';
}

function callbackFor(url, engine) {
  const query = new URLSearchParams({ state: url.searchParams.get('state'),
    code: engine === 'node' ? code : url.searchParams.get('code') });
  return callback + '?' + query;
}

function denial(reply, expected) {
  return ok(reply, 403) && reply.data.error === expected;
}

export async function enroll(owner, makeBrowser, role) {
  const credentials = { username: 'chat-' + role, name: 'Chat Fixture ' + role,
    password: 'Fictional Chat role passphrase 382!' };
  const inviteRole = role === 'admin' ? 'member' : role;
  const invite = await owner('/api/invite', { username: credentials.username, label: credentials.name,
    role: inviteRole, verified: true });
  assert.ok(ok(invite, 200) && typeof invite.data.code === 'string',
    `Issue a fictional ${role} invitation (${invite.status} ${invite.data.error ?? ''}).`);
  const browser = makeBrowser();
  const joined = await browser('/api/join', { ...credentials, code: invite.data.code });
  assert.ok(ok(joined, 200) && joined.data.accepted === true, 'Join the isolated team.');
  const member = await login(browser, credentials, inviteRole);
  if (role !== 'admin') return { browser, credentials };
  const promoted = await owner('/api/role', { id: member.id, previous: inviteRole, role });
  assert.ok(ok(promoted, 200), 'Promote the fictional account through the normal role route.');
  const admin = makeBrowser();
  await login(admin, credentials, role);
  return { browser: admin, credentials };
}

export async function login(browser, credentials, role) {
  const reply = await browser('/api/login', credentials);
  assert.ok(reply.status === 200 && reply.authorized && reply.cookie, 'Sign in with a fictional account.');
  const state = await browser('/api/state');
  assert.ok(ok(state, 200) && state.data.accounts?.[state.data.slot]?.role === role, 'Match the requested role.');
  return state.data.accounts[state.data.slot];
}

function isEligible(role) {
  return ['owner', 'admin', 'member', 'team-member'].includes(role);
}

async function modelSettings(sender, owner, peer, scene) {
  const initial = (await owner('/api/state')).data.workspaceChatSettings;
  assert.ok(typeof initial?.revision === 'string', 'Read the private workspace model choices.');
  const enableSecond = !initial.models.some(model => model.model === second && model.approved);
  const selected = enableSecond ? second : primary;
  const disabled = enableSecond ? primary : second;
  const doc = { revision: initial.revision, models: [selected] };
  const reply = await sender('/api/chat/workspace-models', doc);
  const updated = (await owner('/api/state')).data.workspaceChatSettings;
  if (scene !== 'valid') {
    return [reply, denial(reply, 'Workspace administrator required.') && updated?.revision === initial.revision];
  }
  const stale = await sender('/api/chat/workspace-models', doc);
  const peerState = await peer('/api/state');
  return [reply, ok(reply, 200) && reply.data.revision !== initial.revision
    && JSON.stringify(reply.data) === JSON.stringify(updated)
    && reply.data.monthlyLimit === 7 && reply.data.models?.some(model => model.model === selected && model.approved)
    && !reply.data.models?.some(model => model.model === disabled && model.approved)
    && ok(stale, 409) && offers(peerState, enableSecond ? 'Workspace model:' + second : 'Workspace model')
    && !offers(peerState, enableSecond ? 'Workspace model' : 'Workspace model:' + second) && !peerState.data.workspaceChatSettings];
}

async function keyConnection(sender, other, role, scene, engine, local) {
  const path = '/api/chat/connection';
  const doc = { action: 'connect', secret: engine === 'native'
    ? 'sk-veritas-fixture-only-openai-key' : 'sk-fictional-local-chat-fixture-12345' };
  const reply = await sender(path, doc, scene === 'scoped-denied' ? { local } : {});
  const available = await sender('/api/state');
  if (!isEligible(role) || scene !== 'valid') {
    return [reply, denial(reply, 'Personal provider access unavailable.') && !offers(available, 'My OpenAI')];
  }
  const independent = await other('/api/state');
  const disconnected = await sender(path, { action: 'disconnect' });
  return [reply, ok(reply, 200) && reply.data.connected === true && offers(available, 'My OpenAI')
    && !offers(independent, 'My OpenAI') && ok(disconnected, 200) && disconnected.data.connected === false
    && !offers(await sender('/api/state'), 'My OpenAI')];
}

async function oauthBegin(sender, role, scene, engine, host, local) {
  const path = '/api/chat/oauth';
  const reply = await sender(path, { action: 'begin' }, scene === 'scoped-denied' ? { local } : {});
  if (!isEligible(role) || scene !== 'valid') {
    return [reply, denial(reply, 'Google sign-in unavailable.') && !reply.data.url];
  }
  const consent = oauthUrl(reply, host, engine);
  if (!consent) return [reply, false];
  const cancelled = new URLSearchParams({ state: consent.searchParams.get('state'), error: 'access_denied' });
  const rejected = await sender(callback + '?' + cancelled);
  const replayed = await sender(callbackFor(consent, engine));
  return [reply, redirect(rejected) && redirect(replayed) && !offers(await sender('/api/state'), 'My Gemini')];
}

async function oauthCallback(sender, other, scene, engine, fixture, exchangeLog) {
  if (scene === 'unavailable-dependency') {
    const result = await sender(callback + '?state=fictional&code=fictional');
    return [result, redirect(result) && !offers(await sender('/api/state'), 'My Gemini')];
  }
  const begin = await sender('/api/chat/oauth', { action: 'begin' });
  const consent = oauthUrl(begin, fixture.host, engine);
  assert.ok(consent, 'Start a fictional account link without opening its authorization URL.');
  const path = callbackFor(consent, engine);
  if (scene.startsWith('method-')) {
    const method = scene.slice(7).toUpperCase();
    const result = await sender(path, method === 'POST' ? {} : undefined, { method });
    const absent = !offers(await sender('/api/state'), 'My Gemini');
    const linked = await sender(path);
    await sender('/api/chat/oauth', { action: 'disconnect' });
    return [result, (ok(result, 404) || ok(result, 405)) && absent && redirect(linked, true)];
  }
  const wrongBrowser = await other(path);
  const beforeExchange = (await readFile(exchangeLog, 'utf8')).trim().split('\n').filter(Boolean).length;
  const result = await sender(path);
  const replay = await sender(path);
  const available = await sender('/api/state');
  const isolated = await other('/api/state');
  const attempts = (await readFile(exchangeLog, 'utf8')).trim().split('\n').filter(Boolean);
  const proof = engine === 'native' ? attempts.length === 0 : attempts.length === beforeExchange + 1
    && JSON.stringify(JSON.parse(attempts.at(-1))) === JSON.stringify({
      challenge: consent.searchParams.get('code_challenge'), redirect: 'https://' + fixture.host + callback,
    });
  const disconnected = await sender('/api/chat/oauth', { action: 'disconnect' });
  return [result, redirect(wrongBrowser) && redirect(result, true) && redirect(replay)
    && offers(available, 'My Gemini') && !offers(isolated, 'My Gemini') && proof
    && ok(disconnected, 200) && !offers(await sender('/api/state'), 'My Gemini')];
}

function configuration(mode, engine, endpoint, preload) {
  if (mode === 'offline') return {};
  if (mode === 'managed') return { VERITAS_NATIVE_LOOPBACK_CHAT: '1', VERITAS_TEAM_MODEL_URL: endpoint,
    VERITAS_TEAM_MODEL_NAME: primary, VERITAS_TEAM_MODEL_EXTRA_MODELS: second, VERITAS_TEAM_MODEL_MONTHLY_REQUESTS: '7' };
  if (engine === 'native') return { VERITAS_SYNTHETIC_CHAT: '1', VERITAS_SYNTHETIC_CHAT_CONNECTIONS: '1' };
  return { NODE_OPTIONS: '--import=' + preload, VERITAS_TEAM_PERSONAL_OPENAI: '1',
    VERITAS_TEAM_GOOGLE_CLIENT_ID: client, VERITAS_TEAM_GOOGLE_CLIENT_SECRET: secret,
    VERITAS_TEAM_GOOGLE_MODEL: 'gemini-fixture', VERITAS_TEAM_GOOGLE_PROJECT: project };
}

function group(slug) {
  if (slug.endsWith('|unavailable-dependency')) return 'offline';
  if (slug.startsWith('POST /api/chat/workspace-models|')) return 'managed';
  return 'connected';
}

async function exercise(root, engine, binary, mode, cases, endpoint) {
  const fixture = await workspaceFixture(root, engine + '-' + mode, binary);
  const plan = await fixture.invoke('plan-team', fixture.planArgs).done;
  assert.equal(plan.code, 0, 'Plan the fictional team workspace.');
  const { workspace } = plan.body;
  const enrolled = await fixture.invoke('enroll-team', [...fixture.planArgs, workspace]).done;
  assert.equal(enrolled.code, 0, 'Enroll the fictional team workspace.');
  const key = await privateKey(fixture, enrolled.body.keyFile);
  const exchangeLog = join(root, 'exchange-' + engine + '-' + mode);
  const preload = join(root, 'provider-fixture.mjs');
  await writeFile(exchangeLog, '', { mode: 0o600 });
  if (mode === 'connected' && engine === 'node') await writeFile(preload, fixtureFetch(exchangeLog), { mode: 0o600 });
  const server = await start(root, fixture, binary, configuration(mode, engine, endpoint, preload));
  let edge;
  try {
    edge = await proxy(server, await certificate(root, fixture.host), fixture.host);
    const makeBrowser = () => browser(edge, fixture.host, workspace);
    const owner = makeBrowser();
    const recovered = await owner('/api/recover', { ...fixture.login, code: key });
    assert.ok(recovered.status === 200 && recovered.authorized && recovered.cookie, 'Activate the fictional owner.');
    const roles = new Map([['owner', { browser: owner, credentials: fixture.login }]]);
    const identity = async (role) => {
      const key = role === 'team-member' ? 'member' : role;
      if (!roles.has(key)) roles.set(key, await enroll(owner, makeBrowser, key));
      return roles.get(key);
    };
    const observations = [];
    for (const slug of cases) {
      const [route, role, scene] = slug.split('|');
      const [canonical, path] = route.split(' ');
      const method = scene.startsWith('method-') ? scene.slice(7).toUpperCase() : canonical;
      const { browser: sender, credentials } = await identity(role);
      let result;
      if (path === '/api/chat/workspace-models') {
        const { browser: peer } = await identity('member');
        result = await modelSettings(sender, owner, peer, scene);
      } else if (path === '/api/chat/oauth') {
        result = await oauthBegin(sender, role, scene, engine, fixture.host, server.url);
      } else {
        const other = makeBrowser();
        if (scene === 'linked-provider' || path === '/api/chat/connection' && scene === 'valid' && isEligible(role))
          await login(other, credentials, role === 'team-member' ? 'member' : role);
        result = path === callback ? await oauthCallback(sender, other, scene, engine, fixture, exchangeLog)
          : await keyConnection(sender, other, role, scene, engine, server.url);
      }
      const [reply, contract] = result;
      observations.push({ case: slug, engine, method, httpStatus: reply.status, contract,
        fixture: 'authorized-collect.py' });
    }
    return observations;
  } finally {
    try { await edge?.close(); } finally { await server.stop(); }
  }
}

export async function capture(native, cases) {
  if (new Set(cases).size !== cases.length || !cases.every(supports)) throw Error('Unknown private Chat fixture case.');
  if (!cases.length) return [];
  const root = await mkdtemp(join(tmpdir(), 'vk-private-chat-'));
  let calls = 0;
  const model = createServer((_, response) => {
    calls++;
    response.writeHead(503).end();
  });
  try {
    model.listen(0, '127.0.0.1');
    await once(model, 'listening');
    const endpoint = 'http://127.0.0.1:' + model.address().port + '/model';
    const outcomes = [];
    for (const [engine, binary] of [['node', undefined], ['native', native]]) {
      for (const mode of ['managed', 'connected', 'offline']) {
        const subset = cases.filter(slug => group(slug) === mode);
        if (subset.length) outcomes.push(...await exercise(root, engine, binary, mode, subset, endpoint));
      }
    }
    assert.equal(calls, 0, 'Configuration and authorization checks must not invoke a model.');
    return outcomes;
  } finally {
    model.closeAllConnections();
    await new Promise(resolve => model.close(resolve));
    await rm(root, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const [binary, raw] = process.argv.slice(2);
  assert.ok(binary && raw, 'Supply the native executable and a JSON array of case identifiers.');
  console.log(JSON.stringify(await capture(binary, JSON.parse(raw))));
}
