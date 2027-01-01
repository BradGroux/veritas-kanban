// A separate installed CLI receives only a worker enrollment. This fixture
// models the local end of a private forward, without claiming two-host evidence.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { expect, workspaceFixture } from './identity-support.mjs';

const binary = process.argv[2];
assert.ok(binary && isAbsolute(binary));
const root = await mkdtemp(join(tmpdir(), 'vk-enrolled-'));
const installed = join(root, 'vk');
const calls = [];
let fixture, relay, cancel, alter;
try {
  await cp(binary, installed);
  fixture = await workspaceFixture(root, 'host', binary);
  await fixture.start({ teamMode: false });
  const owner = fixture.client();
  const local = async (path, data) =>
    expect(await owner.call(path, data, { remote: false }), 200, path);
  await local('setup', fixture.login);
  const { workspace, revision, version } = await local('state');
  await local('workspace', {
    workspace,
    revision,
    version,
    mutation: randomUUID(),
    action: 'initialize',
    project: 'Test',
  });
  const jobs = async (command) =>
    (await local('native/jobs', { workspace, version: 1, command })).data;
  const { worker, token } = await jobs({ action: 'enroll', kind: 'remote' });
  const grant = { workspace, worker, token };
  await jobs({ action: 'pause', paused: false });
  relay = createServer(async (req, res) => {
    assert.equal(req.url, '/api/native/worker');
    assert.equal(req.method, 'POST');
    assert.equal(req.headers.cookie, undefined);
    assert.equal(req.headers['x-veritas-user'], undefined);
    assert.equal(req.headers.authorization, undefined);
    assert.ok(req.headers['x-veritas-worker'] === token);
    const chunks = [];
    for await (const part of req) chunks.push(part);
    const body = Buffer.concat(chunks);
    const { command } = JSON.parse(body);
    calls.push(command.action);
    if (cancel && command.action === 'active') await jobs({ action: 'cancel', run: cancel });
    const response = await fetch(fixture.origin + req.url, {
      method: 'POST',
      headers: {
        origin: fixture.origin,
        'content-type': 'application/json',
        'x-veritas-worker': token,
      },
      body,
    });
    const reply = await response.json();
    if (alter && command.action === 'finish') reply.data.result = 'Changed result';
    res.writeHead(response.status, { 'content-type': 'application/json' }).end(JSON.stringify(reply));
  });
  relay.listen(0, '127.0.0.1');
  await once(relay, 'listening');
  const invoke = async (data = grant, ok = true, env = {}) => {
    const child = spawn(installed, ['worker', 'once', '--stdin'], {
      cwd: root,
      timeout: 10000,
      env: { PATH: '', PORT: String(relay.address().port), ...env },
    });
    let stdout = '',
      stderr = '';
    child.stdout.on('data', (part) => (stdout += part));
    child.stderr.on('data', (part) => (stderr += part));
    child.stdin.end(JSON.stringify(data));
    const [status] = await once(child, 'close');
    assert.ok(![token, 'Check this'].some((value) => (stdout + stderr).includes(value)));
    assert.equal(status, ok ? 0 : 1, stderr);
    if (!ok) {
      assert.equal(stdout, '');
      return;
    }
    return JSON.parse(stdout);
  };
  const submit = async (maxBytes) => {
    const request = {
      worker,
      project: 0,
      edition: 1,
      input: { action: 'checklist.open', text: '- [x] Done\n- [ ] Check this' },
      limits: { maxMillis: 5000, maxBytes, maxCents: 0 },
    };
    const { consent } = await jobs({ action: 'preview', request });
    return (await jobs({ action: 'submit', request, consent, key: randomUUID() })).id;
  };
  await invoke({ ...grant, program: 'forbidden' }, false);
  await invoke(grant, false, { VERITAS_TEAM_HOST: 'board.fixture.ts.net' });
  assert.deepEqual(calls, []);
  const run = await submit(128);
  const done = await invoke();
  assert.deepEqual(calls, ['claim', 'begin', 'active', 'finish']);
  assert.equal(done.status, 'succeeded');
  const status = await jobs({ action: 'status', run });
  assert.equal(status.result, '- [ ] Check this');
  assert.deepEqual(done, { run, attempt: status.attempt, status: 'succeeded' });
  assert.deepEqual(await invoke(), { status: 'idle' });
  const limited = await submit(1);
  assert.equal((await invoke()).status, 'uncertain');
  assert.equal((await jobs({ action: 'status', run: limited })).status, 'uncertain');
  alter = true;
  const changed = await submit(128);
  await invoke(grant, false);
  assert.equal((await jobs({ action: 'status', run: changed })).result, '- [ ] Check this');
  assert.deepEqual(calls.slice(-4), ['claim', 'begin', 'active', 'finish']);
  alter = false;
  cancel = await submit(128);
  await invoke(grant, false);
  assert.deepEqual(calls.slice(-3), ['claim', 'begin', 'active']);
  assert.equal((await jobs({ action: 'status', run: cancel })).status, 'uncertain');
  await jobs({ action: 'revoke', worker });
  await invoke(grant, false);
  console.log(
    'PASS isolated enrolled worker, bounded output, cancelled lease, revocation and private response'
  );
} finally {
  relay?.closeAllConnections();
  relay?.close();
  await fixture?.stop();
  await rm(root, { recursive: true, force: true });
}
