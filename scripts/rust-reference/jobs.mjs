import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { expect, workspaceFixture } from './identity-support.mjs';

const binary = process.argv[2];
assert.ok(binary && isAbsolute(binary));
const root = await mkdtemp(join(tmpdir(), 'veritas-jobs-'));
let fixture;
try {
  fixture = await workspaceFixture(root, 'supervision', binary);
  const local = { remote: false };
  const start = () => fixture.start({ teamMode: false });
  const interrupt = async () => {
    assert.equal((await fixture.stop('SIGKILL')).signal, 'SIGKILL');
    await start();
  };
  await start();
  const owner = fixture.client(), peer = fixture.client(), relay = fixture.client();
  const observed = new Map();
  const call = async (client, path, request, status = 200, headers) => {
    const response = await client.call(path, request, { ...local, headers });
    const action = request?.command?.action;
    const body = expect(response, status, path + ' ' + (action ?? ''));
    if (response.status === 200 && path === 'native/jobs' && action === 'submit' && body.data?.status === 'queued')
      observed.set('POST /api/native/jobs|owner|valid', response.status);
    if (response.status === 200 && path === 'native/worker' && action === 'claim' && body.data?.lease?.run)
      observed.set('POST /api/native/worker|worker-grant|valid', response.status);
    return body;
  };
  await call(owner, 'setup', fixture.login);
  const { code } = await call(owner, 'invite', { label: 'Second' });
  await call(peer, 'join', { code, username: 'helper', name: 'Fixture helper', password: 'Fictional member phrase 433' });
  const { workspace, revision, version } = await call(owner, 'state');
  await call(owner, 'workspace', { workspace, revision, version, mutation: randomUUID(),
    action: 'initialize', project: 'Fictional project' });
  const envelope = command => ({ workspace, version: 1, command });
  const jobs = (command, status, client = owner) => call(client, 'native/jobs', envelope(command), status).then(r => r.data);
  const enroll = kind => ({ action: 'enroll', kind });
  await jobs(enroll('remote'), 403, peer);
  await jobs({ ...enroll('builtin'), program: 'unapproved' }, 400);
  await call(owner, 'native/jobs', { ...envelope(enroll('remote')), version: 0 }, 400);
  const stdio = request => spawnSync(binary, ['worker', 'stdio'], {
    cwd: root, env: { PATH: '' }, input: JSON.stringify(request), encoding: 'utf8', timeout: 3000,
  });
  assert.deepEqual(JSON.parse(stdio({ command: 'discover' }).stdout),
    await jobs({ action: 'capabilities', kind: 'builtin' }));
  assert.equal(stdio({ command: 'shell' }).status, 1);
  const input = { action: 'checklist.open', text: '- [x] Done\n- [ ] Next' };
  const execute = () => JSON.parse(stdio({ command: 'execute', attempt: randomUUID(), input }).stdout).output;
  const submit = async (worker, maxMillis = 5000) => {
    const request = { worker, project: 0, edition: 1, input, limits: { maxMillis, maxBytes: 256, maxCents: 0 } };
    const preview = await jobs({ action: 'preview', request });
    assert.equal(preview.cents, 0);
    const command = { action: 'submit', consent: preview.consent, key: randomUUID(), request };
    const receipt = await jobs(command);
    assert.equal(receipt.status, 'queued');
    assert.deepEqual(await jobs(command), receipt);
    return receipt.id;
  };
  const status = run => jobs({ action: 'status', run }).then(result => result.status);
  const localWorker = await jobs(enroll('builtin'));
  const pump = { action: 'pump', kind: 'builtin', worker: localWorker.worker };
  await jobs({ action: 'pause', paused: false });
  const beforeLaunch = await submit(pump.worker);
  await interrupt();
  const completed = await jobs(pump);
  assert.equal(completed.id, beforeLaunch);
  assert.equal(completed.result, '- [ ] Next');
  assert.equal(await jobs(pump), null);
  const { worker, token } = await jobs(enroll('remote'));
  const headers = { 'x-veritas-worker': token };
  const send = (command, expected) => call(relay, 'native/worker', envelope(command), expected, headers).then(r => r.data);
  const claim = { action: 'claim', worker };
  await call(owner, 'native/worker', envelope(claim), 403, headers);
  await call(relay, 'native/worker', envelope(claim), 401);
  await call(relay, 'native/jobs', envelope(enroll('remote')), 403, headers);
  const finish = lease => ({ action: 'finish', lease, outcome: { succeeded: { output: execute(), cents: 0 } } });
  for (const afterEffect of [false, true]) {
    const run = await submit(worker, 1000);
    const { lease } = await send(claim);
    await send({ action: 'begin', lease });
    const report = afterEffect ? finish(lease) : undefined;
    await interrupt();
    await sleep(Math.max(0, lease.deadline - Date.now() + 10));
    assert.equal(await status(run), 'uncertain');
    if (report) await send(report, 403);
    assert.equal(await send(claim), null);
    const resolution = afterEffect ? { confirmed: { evidence: 'Output checked' } } :
      { cancelled: { evidence: 'Owner stopped this attempt' } };
    assert.equal((await jobs({ action: 'reconcile', run, resolution })).status, afterEffect ? 'succeeded' : 'cancelled');
  }
  const run = await submit(worker);
  const { lease } = await send(claim);
  await send({ action: 'begin', lease });
  const report = finish(lease);
  const done = await send(report);
  assert.deepEqual(await send(report), done);
  await interrupt();
  assert.equal(await status(run), 'succeeded');
  const cancelled = await submit(worker);
  await jobs({ action: 'cancel', run: cancelled });
  assert.equal(await send(claim), null);
  const transferred = await submit(worker);
  const { lease: initial } = await send(claim);
  const recipient = await jobs(enroll('remote'));
  const request = await jobs({ action: 'request-handoff', run: transferred, recipient: recipient.worker });
  assert.equal(request.state, 'pending');
  const respond = (command, expected = 200) => call(relay, 'native/worker', envelope(command), expected,
    { 'x-veritas-worker': recipient.token }).then(r => r.data);
  const accept = { action: 'answer-handoff', handoff: request.id, worker: recipient.worker, accept: true };
  assert.equal(request.requestedBy, owner.session.actor);
  assert.deepEqual(await send({ action: 'pending-handoffs', worker }), []);
  assert.deepEqual(await respond({ action: 'pending-handoffs', worker: recipient.worker }), [request]);
  await send(accept, 403);
  assert.equal((await respond(accept)).state, 'accepted');
  await send({ action: 'begin', lease: initial }, 403);
  const { lease: next } = await respond({ action: 'claim', worker: recipient.worker });
  assert.equal(next.run, transferred);
  await respond({ action: 'begin', lease: next });
  await respond(finish(next));
  assert.equal((await jobs({ action: 'attempts', run: transferred })).length, 2);
  const returning = await submit(worker);
  const { lease: previous } = await send(claim);
  assert.equal(previous.run, returning);
  const propose = () => jobs({ action: 'request-handoff', run: returning, recipient: pump.worker });
  const answer = { action: 'answer-local-handoff', worker: pump.worker, kind: pump.kind,
    handoff: (await propose()).id, accept: false };
  await jobs(answer, 403, peer);
  await jobs({ ...answer, kind: 'remote', worker }, 400);
  await jobs({ ...answer, worker }, 403);
  await jobs({ ...answer, kind: 'python' }, 403);
  assert.equal((await jobs(answer)).state, 'denied');
  assert.equal(await jobs(pump), null);
  const take = { ...answer, handoff: (await propose()).id, accept: true };
  const accepted = await jobs(take);
  assert.equal(accepted.state, 'accepted');
  assert.deepEqual(await jobs(take), accepted);
  await send({ action: 'begin', lease: previous }, 403);
  const restored = await jobs(pump);
  assert.equal(restored.id, returning);
  assert.equal(restored.result, '- [ ] Next');
  assert.equal(await jobs(pump), null);
  await jobs({ action: 'revoke', worker });
  await send(claim, 403);
  assert.equal((await jobs({ action: 'history', limit: 20 })).length, 7);
  if (process.argv[3]) {
    const rows = JSON.parse(process.argv[3]).map(slug => {
      assert.ok(observed.has(slug), 'Missing native job or lease evidence');
      return { case: slug, method: 'POST', engine: 'native', httpStatus: observed.get(slug),
               contract: true, fixture: 'jobs.mjs' };
    });
    console.log(JSON.stringify(rows));
  } else console.log('Verified enrollment, consent, scoped transport, four host interruptions, reconciliation, replay, scoped handoff, cancellation and revocation.');
} finally {
  await fixture?.stop();
  await rm(root, { recursive: true, force: true });
}
