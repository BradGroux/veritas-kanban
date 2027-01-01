// Transfer one approved task request between browsers using an inert loopback model.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { isAbsolute } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { credentials, start } from '../../standalone/test/support.js';
import { sentence } from './refusals.mjs';

const paths = {
  capacity: 'POST /api/agent/capacity|owner|valid',
  attempts: 'POST /api/agent/attempts|owner|valid',
  handoff: 'POST /api/agent/handoff|owner|valid',
  status: 'POST /api/agent/status|owner|scoped-denied',
};
const prompt = 'Review a fictional task handoff.';
const messages = [{ role: 'user', content: prompt }];
const expectedCalls = { node: 2, native: 1 };
const answerFor = (call) => `Fictional handoff reply from request ${call}.`;
const referenceFor = (attempt) => createHash('sha256').update(attempt).digest('hex');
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
    const data = sentence(response.status, await response.json());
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
    const call = ++calls;
    try {
      let bytes = '';
      for await (const chunk of request.setEncoding('utf8')) bytes += chunk;
      const input = JSON.parse(bytes);
      const reviewed = request.method === 'POST' && request.url === '/model' &&
        input.model === 'handoff-fixture' && isDeepStrictEqual(input.messages, messages);
      allReviewed &&= reviewed;
      incoming.resolve();
      if (!reviewed) return response.writeHead(400).end();
      await release.promise;
      response.writeHead(200, { 'content-type': 'application/json' });
      response.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: answerFor(call) } }] }));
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
      messages,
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
    assert.equal(holder.session, referenceFor(started.attemptId).slice(0, 10));
    assert.equal((await old('state')).holders[task].mine, true);
    const request = { action: 'request', session: holder.session, task };
    const pending = (await next('agent/handoff', request))[task].transfers[0];
    assert.ok(pending.id && pending.mine && pending.status === 'Pending');
    const accept = { ...request, action: 'accept', id: pending.id };
    await next('agent/handoff', accept, 403);
    assert.equal((await next('state')).holders[task].session, holder.session);
    const callsBeforeAcceptance = calls;
    const moved = (await old('agent/handoff', accept))[task];
    assert.equal(moved.mine, false);
    assert.notEqual(moved.session, holder.session);
    const accepted = moved.transfers[0];
    assert.equal(accepted.id, pending.id);
    assert.equal(accepted.status, 'Accepted');
    assert.equal(accepted.session, holder.session);
    assert.equal(accepted.successor, moved.session);
    const successor = (await next('state')).holders[task];
    assert.equal(successor.mine, true);
    assert.equal(successor.session, moved.session);

    const ticket = { threadId, requestId, queueId: started.queueId, attemptId: started.attemptId };
    // Neither browser can use the former public attempt ID.
    await next('agent/status', ticket, 404);
    const denied = await old('agent/status', ticket, 404);
    assert.deepEqual(denied, { error: 'Request unavailable. Check your session before sending again.' });
    const observed = {
      capacity: statuses.get('agent/capacity'),
      handoff: statuses.get('agent/handoff'),
      status: statuses.get('agent/status'),
    };
    const control = await next('agent/status', { threadId, requestId });
    assert.equal(control.status, 'running');
    assert.equal(control.threadId, threadId);
    assert.equal(control.queueId, started.queueId);
    assert.notEqual(control.attemptId, started.attemptId);
    const transferredRef = referenceFor(control.attemptId);
    assert.equal(transferredRef.slice(0, 10), moved.session);
    const transferred = { ...ticket, attemptId: control.attemptId };
    await old('agent/status', transferred, 404);
    assert.deepEqual(await old('agent/attempts', { task }), { items: [] });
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
    assert.equal(result.current.ref, transferredRef);
    assert.deepEqual(result.items, [result.current]);
    observed.attempts = statuses.get('agent/attempts');
    const completed = await next('agent/status', transferred);
    assert.equal(completed.attemptId, control.attemptId);
    assert.equal(completed.status, 'completed');
    assert.equal(completed.reply, result.reply);
    await old('login', credentials);
    assert.deepEqual(await old('agent/attempts', { task }), { items: [] });
    assert.deepEqual(await next('agent/capacity', {}), { full: false, busy: [] });
    // Stop the host before counting so no additional requests can be sent.
    await host.close();
    host = undefined;
    assert.equal(allReviewed, true);
    const expected = expectedCalls[engine];
    const handoff = callsBeforeAcceptance === 1 && calls === expected && result.reply === answerFor(expected);
    console.error(`Handoff fixture ${engine} loopback requests: ${calls}`);
    return cases.map((slug) => ({
      case: slug, engine, method: 'POST', httpStatus: observed[slug.split('|', 1)[0].split('/').at(-1)],
      contract: slug !== paths.handoff || handoff,
      fixture: 'authorized-collect.py',
      ...(slug === paths.handoff ? { loopbackCalls: calls } : {}),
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
