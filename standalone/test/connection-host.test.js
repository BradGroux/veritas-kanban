import test from 'node:test';
import assert from 'node:assert/strict';
import { start, credentials } from './support.js';

test('an independent local caller can propose but only an owner creates the exact task once', async (t) => {
  const s = await start();
  t.after(() => s.close());
  const headers = { origin: s.url, 'content-type': 'application/json' };
  let cookie, actor;
  async function member(path, data, status = 200) {
    const res = await fetch(s.url + '/api/' + path, {
      method: data ? 'POST' : 'GET',
      headers: { ...headers, ...(cookie ? { cookie, 'x-veritas-user': actor } : {}) },
      body: data ? JSON.stringify(data) : undefined,
    });
    const result = await res.json();
    if (res.headers.has('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0];
    if (result.actor) actor = result.actor;
    assert.equal(res.status, status, result.error ?? path);
    return result;
  }
  await member('setup', credentials);
  const { workspace, revision, version } = await member('state');
  await member('workspace', {
    workspace,
    revision,
    version,
    action: 'initialize',
    mutation: crypto.randomUUID(),
    project: 'Launch',
  });
  const owner = (command, opts = {}, status) =>
    member('connections/owner', { workspace, version: 1, command, ...opts }, status);
  const policy = {
    caller: 'local example',
    project: '0',
    action: 'task.create',
    edition: '1',
    fields: ['title', 'revision'],
    maxRequests: 2,
    maxConcurrent: 1,
    maxMillis: 15000,
    maxCents: 0,
    expires: Date.now() + 120000,
    approval: true,
  };
  await owner('create', { policy: { ...policy, approval: false } }, 400);
  const grant = await owner('create', { policy });
  const { grantId } = grant;
  let code = grant.code;
  async function caller(command, opts = {}, status = 200) {
    const res = await fetch(s.url + '/api/connections/caller', {
      method: 'POST',
      headers: { ...headers, 'x-veritas-caller': code },
      body: JSON.stringify({ workspace, version: 1, command, ...opts }),
    });
    const result = await res.json();
    assert.equal(res.status, status, result.error ?? command);
    return result;
  }
  await caller('discover', {}, 403);
  await owner('resume', { grantId });
  const caps = await caller('discover');
  assert.deepEqual(caps.caller, ['task.create']);
  const request = {
    project: caps.project,
    action: caps.caller[0],
    edition: '1',
    key: 'check',
    fields: { revision: String(caps.revision), title: 'Check the upgrade offer' },
  };
  const pending = await caller('submit', { request });
  assert.equal(pending.status, 'pending approval');
  assert.equal((await member('state')).shared.tasks.length, 0);
  const job = pending.id;
  const preview = await owner('preview', { grantId, job });
  assert.equal(preview.title, request.fields.title);
  await owner('pauseAll');
  await owner('accept', { grantId, job, revision: preview.revision }, 409);
  await owner('resumeAll');
  const approved = await owner('accept', { grantId, job, revision: preview.revision });
  assert.equal(approved.status, 'succeeded');
  assert.deepEqual(await caller('submit', { request }), approved);
  assert.deepEqual(await caller('status', { job }), approved);
  assert.deepEqual((await caller('history')).receipts, [approved]);
  assert.deepEqual(
    (await member('state')).shared.tasks.map((t) => t.title),
    [preview.title]
  );
  await s.restart();
  await caller('status', { job }, 401);
  const rotated = await owner('rotate', { grantId });
  await owner('resume', { grantId });
  await caller('status', { job }, 401);
  code = rotated.code;
  assert.deepEqual(await caller('status', { job }), approved);
  await owner('revoke', { grantId });
  await caller('status', { job }, 401);
});
