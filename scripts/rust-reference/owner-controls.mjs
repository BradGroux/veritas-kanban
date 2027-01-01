// Exercise owner controls against disposable local services and a held HTTP response.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { DatabaseSync } from 'node:sqlite';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { expect, withDeadline, workspaceFixture } from './identity-support.mjs';

const engine = 'My harness';
const instructions = 'Use the fictional owner controls profile.';
const message = 'Fictional request for local controls';
const local = { remote: false };
const controls = 'agent/controls';
const settings = { approve: false, hard: true, limit: 1, profiles: { [engine]: instructions } };

function launchRequest(fresh, previewRevision = fresh.revision) {
  return {
    requestId: randomUUID(), threadId: randomUUID(), mode: 'start', engine,
    messages: [{ role: 'user', content: message }], previewRevision,
    providerRevision: fresh.providerRevision,
  };
}

async function verify(root, tag, binary, harness, model) {
  const fixture = await workspaceFixture(root, tag, binary);
  const owner = fixture.client();
  const peer = fixture.client();
  const call = async (client, action, body, status = 200, error) => {
    const result = expect(await client.call(action, body, local), status, action);
    if (error) assert.equal(result.error, error, action);
    return result;
  };
  const control = (body, status, error) => call(owner, controls, body, status, error);
  const read = () => control({ action: 'read' });
  const preview = () => control({ action: 'preview', engine });
  const launch = (body, status, error) => call(owner, 'agent/launch', body, status, error);
  const startCalls = model.calls;
  try {
    await fixture.start({ teamMode: false, harness });
    await call(owner, 'setup', fixture.login);
    const state = await call(owner, 'state');
    assert.ok(state.engines.includes(engine), 'Use the isolated loopback engine.');
    const { code } = await call(owner, 'invite', { label: 'Fictional controls peer' });
    await call(peer, 'join', {
      code, username: 'fixture-controls-peer', name: 'Fictional controls peer',
      password: 'Fictional controls peer passphrase',
    });
    const peerState = await call(peer, 'state');
    assert.equal(peerState.accounts[peerState.slot].role, 'member');

    const database = new DatabaseSync(join(fixture.dir, binary ? 'veritas-rust.sqlite' : 'veritas.sqlite'));
    const sessions = binary ? 'preview_sessions' : 'sessions';
    const deadline = Date.now() + 60_000;
    const idle = () => database.prepare('SELECT max(idle) AS deadline FROM ' + sessions).get().deadline;
    database.prepare('UPDATE ' + sessions + ' SET idle=?').run(deadline);
    const initial = await read();
    assert.equal(idle(), deadline, 'Home polling must not keep a session alive');
    assert.deepEqual(initial, {
      paused: false, approve: false, hard: false, limit: 0, profiles: {},
      revision: 0, used: 0, waiting: [], history: [],
    });
    const before = await preview();
    assert.equal(before.revision, initial.revision);
    const notice = binary ? 'This request sends the reviewed context to a model on this host.' : '';
    assert.equal(before.instructions, notice);
    const reviewed = notice ? notice + '\n\n' + instructions : instructions;

    const configured = await control({ action: 'configure', revision: initial.revision, ...settings });
    assert.ok(idle() > deadline, 'Saving settings renews the owner session');
    database.close();
    assert.deepEqual(configured, { ...initial, ...settings, revision: initial.revision + 1 });
    await control({ action: 'configure', revision: initial.revision, ...settings, limit: 2 },
      409, 'Controls changed. Refresh before saving.');
    assert.deepEqual(await read(), configured, 'A stale edit cannot change the active profile or cap.');

    const updated = await preview();
    assert.equal(updated.revision, configured.revision);
    assert.equal(updated.instructions, reviewed);
    if (binary) assert.match(updated.providerRevision, /^[a-f0-9]{64}$/);
    // Use the current provider revision so only the older controls revision is stale.
    await launch(launchRequest(updated, before.revision), 409, 'Agent settings changed. Review the message again.');
    assert.equal(model.calls, startCalls);
    assert.equal((await read()).used, 0, 'A stale launch must use no allowance.');

    await call(peer, controls, { action: 'read' }, 403, 'Local owner required.');
    await call(peer, controls, { action: 'configure', revision: updated.revision, ...settings },
      403, 'Local owner required.');
    await call(peer, 'agent/launch', launchRequest(updated), 403, 'Agent access is unavailable for this account.');
    assert.deepEqual(await read(), configured, 'A peer cannot change owner controls.');

    const request = launchRequest(updated);
    const incoming = once(model, 'fixture-request', { signal: AbortSignal.timeout(8000) });
    incoming.catch(() => {});
    const receipt = await launch(request);
    assert.equal(receipt.status, 'running');
    const [job] = await withDeadline(incoming, 'receive the approved loopback request');
    assert.deepEqual(job.messages, [
      { role: 'user', content: instructions },
      { role: 'user', content: message },
    ]);
    const running = await read();
    assert.equal(running.used, 1);
    assert.equal(running.history.length, 1);
    assert.equal(running.history[0].status, 'running');

    const paused = await control({ action: 'pause', revision: running.revision });
    assert.equal(paused.paused, true);
    assert.equal(paused.revision, running.revision + 1);
    assert.equal(paused.used, 1);
    assert.equal(paused.history.length, 1);
    assert.equal(paused.history[0].status, 'cancelled');
    const cancelled = await call(owner, 'agent/status', {
      requestId: request.requestId, threadId: request.threadId,
      attemptId: receipt.attemptId, queueId: receipt.queueId,
    });
    assert.equal(cancelled.status, 'cancelled');
    assert.equal(cancelled.attemptId, receipt.attemptId);
    assert.ok(!cancelled.reply);
    await withDeadline(job.closed, 'close the held loopback response on pause');

    await control({ action: 'resume', revision: running.revision }, 409, 'Controls changed. Refresh before saving.');
    assert.deepEqual(await read(), paused);
    const resumed = await control({ action: 'resume', revision: paused.revision });
    assert.deepEqual(resumed, { ...paused, paused: false, revision: paused.revision + 1 });
    const fresh = await preview();
    assert.equal(fresh.revision, resumed.revision);
    assert.equal(fresh.instructions, reviewed);
    await launch(launchRequest(fresh), 429, 'Monthly run limit reached.');
    assert.deepEqual(await read(), resumed, 'Cancellation and a capped retry must leave the charge in place.');
    assert.equal(model.calls, startCalls + 1, 'Exactly one request reached the loopback stub.');
  } finally {
    await fixture.stop();
  }
  console.log(tag + ' PASS owner controls, profile forwarding, pause cancellation and spent run cap');
}

const [candidate] = process.argv.slice(2);
assert.ok(candidate === '--reference-only' || (candidate && isAbsolute(candidate)),
  'Choose --reference-only or supply an absolute path to the built vk binary.');
const root = await mkdtemp(join(tmpdir(), 'vk-owner-controls-'));
const model = createServer(async (request, response) => {
  model.calls++;
  const closed = once(response, 'close');
  closed.catch(() => {});
  let text = '';
  try {
    for await (const chunk of request.setEncoding('utf8')) text += chunk;
    assert.equal(request.method, 'POST');
    assert.equal(request.url, '/v1/chat/completions');
    model.emit('fixture-request', { messages: JSON.parse(text).messages, closed });
  } catch {
    response.writeHead(503).end();
  }
});
model.calls = 0;
try {
  model.listen(0, '127.0.0.1');
  await once(model, 'listening');
  const harness = 'http://127.0.0.1:' + model.address().port + '/v1/chat/completions';
  await verify(root, 'node', undefined, harness, model);
  if (candidate !== '--reference-only') await verify(root, 'native', candidate, harness, model);
} finally {
  model.closeAllConnections();
  await new Promise(resolve => model.close(resolve));
  await rm(root, { recursive: true, force: true });
}
