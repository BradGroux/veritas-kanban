// Both hosts receive one approved task request at an inert loopback endpoint.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { isAbsolute } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { credentials, start } from '../../standalone/test/support.js';

const paths = {
  capacity: 'POST /api/agent/capacity|owner|valid',
  attempts: 'POST /api/agent/attempts|owner|valid',
  handoff: 'POST /api/agent/handoff|owner|valid',
  status: 'POST /api/agent/status|owner|scoped-denied',
};
const prompt = 'Review a fictional task handoff.';
const answer = 'Fictional handoff reply.';
const task = 7;

function browser(url, statuses) {
  let cookie, actor;
  return async (route, body, status = 200) => {
    const response = await fetch(url + '/api/' + route, {
      method: body === undefined ? 'GET' : 'POST',
      headers: {
        origin: url,
        ...(cookie ? { cookie, 'x-veritas-user': actor } : {}),
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });
    assert.equal(response.status, status, route);
    statuses.set(route, response.status);
    assert.equal(response.headers.get('cache-control'), 'no-store', route);
    assert.match(response.headers.get('content-type') ?? '', /^application\/json(?:;|$)/);
    const data = await response.json();
    const setCookie = response.headers.get('set-cookie');
    if (['setup', 'login', 'logout'].includes(route)) {
      assert.ok(setCookie, route);
      cookie = setCookie.split(';', 1)[0];
      actor = data.actor;
    } else assert.equal(setCookie, null, route);
    return data;
  };
}

async function exercise(engine, binary, cases) {
  if (binary) process.env.VERITAS_TEST_NATIVE = binary;
  else delete process.env.VERITAS_TEST_NATIVE;
  const incoming = Promise.withResolvers();
  const release = Promise.withResolvers();
  let calls = 0;
  let allReviewed = true;
  const model = createServer(async (request, response) => {
    calls++;
    try {
      let bytes = '';
      for await (const chunk of request.setEncoding('utf8')) bytes += chunk;
      const input = JSON.parse(bytes);
      const reviewed = request.method === 'POST' && request.url === '/model' &&
        input.model === 'handoff-fixture' && input.messages.at(-1).content === prompt;
      allReviewed &&= reviewed;
      incoming.resolve();
      if (!reviewed) return response.writeHead(400).end();
      await release.promise;
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: answer } }] }));
    } catch {
      allReviewed = false;
      incoming.resolve();
      response.writeHead(400).end();
    }
  });
  model.listen(0, '127.0.0.1');
  await once(model, 'listening');
  let host;
  try {
    host = await start({
      PATH: '',
      VERITAS_NATIVE_LOOPBACK_CHAT: '1',
      VERITAS_MODEL_URL: 'http://127.0.0.1:' + model.address().port + '/model',
      VERITAS_MODEL_NAME: 'handoff-fixture',
    });
    const statuses = new Map();
    const old = browser(host.url, statuses), next = browser(host.url, statuses);
    const setup = await old('setup', credentials);
    const login = await next('login', credentials);
    assert.ok(setup.actor && setup.actor === login.actor);
    const before = await old('state');
    assert.ok(before.workspace && before.accounts[before.slot].role === 'owner');
    const threadId = randomUUID();
    const item = {
      id: task, p: 0, s: 0, type: 0, bin: '', title: 'Fictional handoff task',
      desc: '', date: '', priority: 2, owner: -1, reviewer: -1,
      events: [], checks: [], minutes: 0, output: '',
    };
    await old('save', {
      name: credentials.name, mutation: randomUUID(), revision: before.revision, version: before.version,
      data: {
        ...before.prefs, projects: ['Fixture board'], types: ['Work'], messages: [],
        templates: [], tasks: [item],
        chats: [{ id: threadId, task, project: 0, title: 'Fixture conversation', messages: [] }],
      },
    });
    const preview = await old('agent/controls', { action: 'preview', engine: 'Veritas' });
    assert.ok(Number.isInteger(preview.revision));
    const requestId = randomUUID();
    const started = await old('agent/launch', {
      threadId, task, requestId, mode: 'start', engine: 'Veritas',
      messages: [{ role: 'user', content: prompt }],
      providerRevision: preview.providerRevision, previewRevision: preview.revision,
    });
    assert.equal(started.status, 'running');
    assert.ok(started.queueId && started.attemptId);
    await Promise.race([
      incoming.promise,
      pause(5000, undefined, { ref: false }).then(() => assert.fail('Loopback model request timed out')),
    ]);
    assert.equal(allReviewed, true);
    assert.deepEqual(await old('agent/capacity', {}), { full: false, busy: ['Veritas'] });

    const holder = (await next('state')).holders[task];
    assert.equal(holder.mine, false);
    const request = { action: 'request', session: holder.session, task };
    const pending = (await next('agent/handoff', request))[task].transfers[0];
    assert.ok(pending.id && pending.mine && pending.status === 'Pending');
    const accept = { ...request, action: 'accept', id: pending.id };
    await next('agent/handoff', accept, 403);
    const moved = (await old('agent/handoff', accept))[task];
    assert.equal(moved.mine, false);
    assert.notEqual(moved.session, holder.session);
    assert.equal(moved.transfers[0].status, 'Accepted');
    assert.equal((await next('state')).holders[task].mine, true);

    const ticket = { threadId, requestId, queueId: started.queueId, attemptId: started.attemptId };
    const denied = await old('agent/status', ticket, 404);
    assert.deepEqual(denied, { error: 'Request unavailable. Check your session before sending again.' });
    const observed = {
      capacity: statuses.get('agent/capacity'),
      handoff: statuses.get('agent/handoff'),
      status: statuses.get('agent/status'),
    };
    await old('logout', {});
    release.resolve();
    let result;
    const deadline = performance.now() + 5000;
    do {
      result = await next('agent/attempts', { task });
      if (result.current?.status === 'completed') break;
      await pause(35);
    } while (performance.now() < deadline);
    assert.equal(result.current.status, 'completed');
    assert.equal(result.current.agent, 'Veritas');
    assert.equal(result.current.ref.slice(0, 10), moved.session);
    assert.equal(result.reply, answer);
    assert.equal(result.items.length, 1);
    observed.attempts = statuses.get('agent/attempts');
    await old('login', credentials);
    assert.deepEqual(await old('agent/attempts', { task }), { items: [] });
    assert.deepEqual(await next('agent/capacity', {}), { full: false, busy: [] });
    assert.equal(allReviewed, true);
    assert.ok(calls >= 1);
    console.error(`Handoff fixture ${engine} loopback requests: ${calls}`);
    return cases.map((slug) => ({
      case: slug, engine, method: 'POST', httpStatus: observed[slug.split('|', 1)[0].split('/').at(-1)],
      // Retain the observed HTTP result if accepting the handoff resends the
      // approved model request. A second dispatch fails only the handoff case.
      contract: slug !== paths.handoff || calls === 1, fixture: 'authorized-collect.py',
    }));
  } finally {
    release.resolve();
    try {
      await host?.close();
    } finally {
      model.closeAllConnections();
      await new Promise((done) => model.close(done));
    }
  }
}

const [binary, raw, ...extra] = process.argv.slice(2);
const cases = JSON.parse(raw);
assert.ok(binary && isAbsolute(binary) && extra.length === 0);
assert.ok(Array.isArray(cases) && cases.length && new Set(cases).size === cases.length &&
  cases.every((slug) => Object.values(paths).includes(slug)));
process.chdir(fileURLToPath(new URL('../../standalone/', import.meta.url)));
const node = await exercise('node', undefined, cases);
const native = await exercise('native', binary, cases);
console.log(JSON.stringify([...node, ...native]));
