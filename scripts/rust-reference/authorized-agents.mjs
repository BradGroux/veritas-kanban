// Private team lifecycle on a held loopback model. No external provider is configured.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { browser, enroll, start } from './authorized-chat.mjs';
import { privateKey, workspaceFixture, withDeadline } from './identity-support.mjs';
import { certificate, proxy } from './network.mjs';

const controls = '/api/agent/controls';
const engineName = 'Workspace model';
const preview = { action: 'preview', engine: engineName };
const message = 'Private fictional team request';
const request = (settings) => ({
  threadId: randomUUID(),
  requestId: randomUUID(),
  mode: 'start',
  engine: engineName,
  previewRevision: settings.revision,
  providerRevision: settings.providerRevision,
  messages: [{ role: 'user', content: message }],
});

async function exercise(root, engine, binary, cases, model) {
  const fixture = await workspaceFixture(root, engine, binary);
  const plan = await fixture.invoke('plan-team', fixture.planArgs).done;
  assert.equal(plan.code, 0);
  const { workspace } = plan.body;
  const enabled = await fixture.invoke('enroll-team', [...fixture.planArgs, workspace]).done;
  assert.equal(enabled.code, 0);
  const code = await privateKey(fixture, enabled.body.keyFile);
  const service = await start(root, fixture, binary, {
    VERITAS_NATIVE_LOOPBACK_CHAT: '1',
    VERITAS_TEAM_MODEL_NAME: 'fixture-team-agent',
    VERITAS_TEAM_MODEL_URL: 'http://127.0.0.1:' + model.address().port + '/model',
    VERITAS_TEAM_MODEL_MONTHLY_REQUESTS: '10',
  });
  let edge;
  try {
    edge = await proxy(service, await certificate(root, fixture.host), fixture.host);
    const makeBrowser = () => browser(edge, fixture.host, workspace);
    const owner = makeBrowser();
    const recovered = await owner('/api/recover', { ...fixture.login, code });
    assert.ok(recovered.authorized && recovered.cookie && recovered.status === 200);
    const output = [];
    for (const role of new Set(cases.map((slug) => slug.split('|')[1]))) {
      const denied = ['reviewer', 'viewer'].includes(role);
      const { browser: actor } = await enroll(owner, makeBrowser, role);
      const sender = denied ? owner : actor;
      const replies = new Map();
      const before = model.calls;
      const review = await sender(controls, preview);
      assert.equal(review.status, 200);
      assert.ok(Number.isInteger(review.data.revision));
      assert.ok(review.data.providerRevision);
      replies.set(controls, review);
      const initial = request(review.data);
      const incoming = once(model, 'incoming', { signal: AbortSignal.timeout(8000) });
      incoming.catch(() => {});
      const launch = await sender('/api/agent/launch', initial);
      assert.equal(launch.status, 200);
      assert.equal(launch.data.status, 'running');
      const [held] = await withDeadline(incoming, 'Model receives the approved team request');
      replies.set('/api/agent/launch', launch);
      const { attemptId, queueId } = launch.data;
      assert.ok(attemptId && queueId);
      const ticket = {
        attemptId,
        queueId,
        requestId: initial.requestId,
        threadId: initial.threadId,
      };
      if (denied) {
        for (const [path, body] of [
          [controls, preview],
          ['/api/agent/launch', request(review.data)],
          ['/api/agent/status', ticket],
          ['/api/agent/cancel', ticket],
        ]) {
          const reply = await actor(path, body);
          replies.set(path, reply);
        }
      }
      const status = await sender('/api/agent/status', ticket);
      assert.equal(status.data.status, 'running');
      assert.equal(status.data.attemptId, attemptId);
      const cancel = await sender('/api/agent/cancel', ticket);
      assert.equal(cancel.data.status, 'cancelled');
      assert.equal(cancel.data.attemptId, attemptId);
      held.destroy();
      const final = await sender('/api/agent/status', ticket);
      assert.equal(final.data.status, 'cancelled');
      assert.ok(!final.data.reply);
      if (!denied) {
        replies.set('/api/agent/status', status);
        replies.set('/api/agent/cancel', cancel);
      }
      assert.equal(model.calls, before + 1);
      for (const slug of cases.filter((item) => item.split('|')[1] === role)) {
        const path = slug.split('|')[0].slice(5);
        const reply = replies.get(path);
        const error =
          path === controls
            ? 'Local owner required.'
            : 'Agent access is unavailable for this account.';
        const contract =
          reply.authorized &&
          !reply.cookie &&
          reply.mime?.startsWith('application/json') &&
          (denied
            ? reply.status === 403 &&
              reply.data.error === error &&
              Object.keys(reply.data).length === 1
            : reply.status === 200);
        output.push({
          case: slug,
          engine,
          method: 'POST',
          httpStatus: reply.status,
          contract: Boolean(contract),
          fixture: 'authorized-collect.py',
        });
      }
    }
    return output;
  } finally {
    try {
      await edge?.close();
    } finally {
      await service.stop();
    }
  }
}

const [binary, raw] = process.argv.slice(2);
const cases = JSON.parse(raw);
assert.ok(
  cases.every((item) =>
    /^POST \/api\/agent\/(controls|launch|status|cancel)\|(admin|member|reviewer|viewer)\|valid$/.test(
      item
    )
  )
);
const root = await mkdtemp(join(tmpdir(), 'vk-agent-role-'));
const model = createServer(async (req, res) => {
  let text = '';
  for await (const part of req.setEncoding('utf8')) text += part;
  assert.equal(req.url, '/model');
  assert.equal(JSON.parse(text).messages.at(-1).content, message);
  model.calls++;
  model.emit('incoming', res);
});
model.calls = 0;
try {
  model.listen(0, '127.0.0.1');
  await once(model, 'listening');
  const result = [];
  for (const [engine, path] of [
    ['node', undefined],
    ['native', binary],
  ])
    result.push(...(await exercise(root, engine, path, cases, model)));
  console.log(JSON.stringify(result));
} finally {
  model.closeAllConnections();
  model.close();
  await rm(root, { recursive: true, force: true });
}
