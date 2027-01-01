// Exercise the enrolled native worker boundary with a synthetic response.
// Its lease, consent and receipt protocol differs from RS00's connection grant.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, copyFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { captureWorkspace } from './candidate-invitation.mjs';
import { workspaceFixture } from './identity-support.mjs';

const local = { remote: false };

async function provision(host) {
  const operator = host.client();
  const setup = await operator.call('setup', host.login, local);
  assert.equal(setup.status, 200, 'Worker owner setup');
  const { status, body: state } = await operator.call('state', undefined, local);
  assert.equal(status, 200, 'Read worker workspace');
  const workspace = state.workspace;
  const ready = await operator.call('save', {
    workspace, revision: state.revision, version: state.version, mutation: randomUUID(),
    name: host.login.name, data: {
      ...state.prefs, projects: ['Launch'], types: ['Writing'], tasks: [], messages: [], templates: [],
    },
  }, local);
  assert.equal(ready.status, 200, 'Save active worker project');

  return { operator, workspace };
}

async function projectEnrolled(host, mode) {
  const { operator, workspace } = await provision(host);
  const peer = host.client();
  const packet = (command) => ({ workspace, version: 1, command });
  const api = (command) => operator.call('native/jobs', packet(command), local);
  async function data(reply, label) {
    const value = await reply;
    assert.equal(value.status, 200, label);
    assert.equal(value.body.version, 1, label);
    assert.ok('data' in value.body, label);
    return value.body.data;
  }
  const profile = await data(api({ action: 'capabilities', kind: 'remote' }), 'Discover enrolled protocol');
  const { worker, token } = await data(api({ action: 'enroll', kind: 'remote' }), 'Enroll fixture worker');
  assert.ok(worker && token);
  const step = (command) => peer.call('native/worker', packet(command), {
    ...local, headers: { 'x-veritas-worker': token },
  });
  await data(api({ action: 'pause', paused: false }), 'Enable worker dispatch');

  const request = {
    worker, project: 0, task: null, edition: 1, input: { action: 'checklist.open', text: '- [ ] Check the terms' },
    limits: { maxMillis: 5000, maxBytes: 16000, maxCents: 0 },
  };
  const { consent } = await data(api({ action: 'preview', request }), 'Preview worker work');
  const submit = { action: 'submit', key: randomUUID(), consent, request };
  const denial = await api({ ...submit, request: { ...request, input: { ...request.input, text: 'Changed' } } });
  assert.equal(denial.status, 403, 'Deny a changed worker input after consent');
  assert.equal(await data(step({ action: 'claim', worker }), 'Inspect queue after denial'), null);
  const queued = await data(api(submit), 'Submit approved input once');
  assert.equal(queued.status, 'queued');

  const { lease, request: dispatched } = await data(step({ action: 'claim', worker }), 'Claim approved work');
  assert.ok(isDeepStrictEqual(dispatched, request), 'Dispatch must preserve the approved input');
  assert.equal(lease.run, queued.id);
  await data(step({ action: 'begin', lease }), 'Begin fixture work');
  const lookup = { action: 'status', run: queued.id };
  const running = await data(api(lookup), 'Observe running progress');
  assert.equal(running.status, 'running');

  const output = mode === 'oversize' ? 'é'.repeat(8001) : 'Fixture late reply';
  const outputBytes = Buffer.byteLength(output);
  const finish = { action: 'finish', lease, outcome: { succeeded: { output, cents: 0 } } };
  let terminal, lateStatus;
  if (mode === 'oversize') {
    assert.ok(output.length < profile.maxBytes && outputBytes > profile.maxBytes);
    terminal = await data(step(finish), 'Report oversized result');
    assert.ok(isDeepStrictEqual(terminal, await data(step(finish), 'Replay finish receipt')), 'Finish replay must preserve the terminal receipt');
  } else {
    terminal = await data(api({ action: 'cancel', run: queued.id }), 'Cancel the live lease');
    const late = await step(finish);
    assert.equal(late.status, 403, 'Reject a late result under the cancelled lease');
    lateStatus = late.status;
  }
  assert.equal(terminal.status, 'uncertain');
  assert.equal(terminal.result, null);
  assert.equal(terminal.cents, 0);
  assert.ok(isDeepStrictEqual(terminal, await data(api(lookup), 'Read durable terminal receipt')), 'Lookup must retain the terminal receipt');
  assert.ok(isDeepStrictEqual(terminal, await data(api(submit), 'Replay submitted work')), 'Submit replay must preserve the terminal receipt');
  const attempts = await data(api({ action: 'attempts', run: queued.id }), 'Read the attempt ledger');
  assert.equal(attempts.length, 1);
  const progressBoundToAttempt = [running.attempt, terminal.attempt, attempts[0].id].every(id => id === lease.attempt);
  assert.ok(progressBoundToAttempt);
  assert.equal(await data(step({ action: 'claim', worker }), 'Verify replay created no dispatch'), null);
  return {
    source: 'issue:2482', scenario: 'worker-' + mode, transport: 'enrolled native',
    profile, denialStatus: denial.status, denial: denial.body.error,
    result: terminal.result, status: terminal.status, dispatches: attempts.length, progressBoundToAttempt,
    ...(mode === 'oversize' ? { outputBytes } : { lateStatus }),
    sameReceipt: true,
  };
}

export const projectWorkerOversize = host => projectEnrolled(host, 'oversize');
export const captureWorkerOversize = binary => captureWorkspace(binary, 'oversize', projectWorkerOversize);
export const captureWorkerCancel = binary => captureWorkspace(binary, 'cancel', host => projectEnrolled(host, 'cancel'));

export async function captureLocalWorkerScope(binary) {
  const root = await mkdtemp(join(tmpdir(), 'vk-candidate-checklist-'));
  const checklist = join(root, 'checked.py');
  let host;
  try {
    await copyFile(new URL('../../docs/v7/examples/open_items.py', import.meta.url), checklist);
    host = await workspaceFixture(root, 'checklist', binary);
    await host.start({ teamMode: false, checklist });
    const { operator, workspace } = await provision(host);
    const call = (command, fields = {}) =>
      operator.call('connections/owner', { workspace, version: 1, command, ...fields }, local);
    const installed = await call('workers');
    assert.equal(installed.status, 200);
    const input = { action: 'checklist.open', text: '- [ ] Check the terms\n- [x] Set prices\n* [ ] Check stock' };
    const traces = [];
    const coldReplays = [];
    const other = host.client();
    const second = await other.call('login', host.login, local);
    assert.equal(second.status, 200);
    for (const [worker, scenario] of [['Open items', 'worker-builtin'], ['Checklist reader', 'worker-independent-stdio']]) {
      assert.ok(installed.body.names.includes(worker));
      const added = await call('addWorker', { worker, project: 0, label: 'Launch' });
      assert.equal(added.status, 200, 'Add a reviewed checklist worker');
      const grantId = added.body.grantId;
      assert.ok(grantId, 'Expected a fixture grant');
      assert.equal((await call('resume', { grantId })).status, 200);
      const inspect = () => call('inspect', { grantId });
      const preview = () => call('previewWorker', { grantId, input });
      const approved = await preview();
      assert.equal(approved.status, 200);
      const submit = { grantId, id: approved.body.id, input };
      const changed = await call('runWorker', { ...submit, input: { ...input, text: 'Changed' } });
      assert.equal(changed.status, 409);
      assert.equal((await inspect()).body.used, 0, 'Changed input does not consume a run');
      const original = await call('runWorker', submit);
      assert.equal(original.status, binary ? 200 : 409, 'Try the original reviewed input');
      let attempted = submit;
      let completed = original;
      if (!binary) {
        const fresh = await preview();
        assert.equal(fresh.status, 200);
        attempted = { ...submit, id: fresh.body.id };
        completed = await call('runWorker', attempted);
      }
      assert.equal(completed.status, 200);
      assert.equal(completed.body.job.status, 'succeeded');
      const replay = await call('runWorker', attempted);
      assert.equal(replay.status, binary ? 200 : 409, 'Retry the identical work and consent identifier');
      if (binary) {
        assert.deepEqual(replay.body, { job: completed.body.job });
        assert.equal((await other.call('connections/owner', {
          workspace, version: 1, command: 'runWorker', ...attempted,
        }, local)).status, 409, 'Another owner browser cannot replay the consent');
        assert.equal((await call('runWorker', { ...attempted, input: { ...input, text: 'Changed again' } })).status, 409);
        const forged = await call('runWorker', { ...attempted, id: randomUUID(), _workerConfirmation: {
          fingerprint: approved.body.consent, expires: approved.body.until,
        } });
        assert.equal(forged.status, 409, 'The browser cannot provide its own internal confirmation');
        coldReplays.push({ attempted, receipt: completed.body.job });
      }
      const requests = await call('requests', { grantId });
      assert.equal(requests.status, 200);
      assert.equal(requests.body.entries.length, 1, 'Replay must not dispatch');
      assert.equal(requests.body.entries[0].id, completed.body.job.id);
      assert.equal(completed.body.output, '- [ ] Check the terms\n* [ ] Check stock');
      traces.push({
        source: 'issue:2482', scenario, transport: 'local connection settings',
        profile: approved.body.profile, changed: { status: changed.status, error: changed.body.error },
        originalAfterChanged: { status: original.status, ...(original.body.error && { error: original.body.error }) },
        output: completed.body.output, result: completed.body.job.status,
        replay: { status: replay.status, ...(replay.body.error && { error: replay.body.error }),
          ...(binary && { sameReceipt: true, output: replay.body.output ?? null }) },
        readSameReceipt: true, used: (await inspect()).body.used,
      });
    }
    if (binary) {
      assert.equal((await host.stop('SIGKILL')).signal, 'SIGKILL');
      await host.start({ teamMode: false, checklist });
      for (const [index, { attempted, receipt }] of coldReplays.entries()) {
        const replay = await call('runWorker', attempted);
        assert.equal(replay.status, 200);
        assert.deepEqual(replay.body, { job: receipt });
        traces[index].coldReplay = { status: replay.status, sameReceipt: true };
        assert.equal((await call('pause', { grantId: attempted.grantId })).status, 200);
        assert.equal((await call('runWorker', attempted)).status, 409);
        assert.equal((await call('revoke', { grantId: attempted.grantId })).status, 200);
        assert.equal((await call('runWorker', attempted)).status, 409);
      }
    }
    return traces;
  } finally {
    try { await host?.stop(); } finally { await rm(root, { recursive: true, force: true }); }
  }
}

export const captureReconciliationScope = binary => captureWorkspace(binary, 'reconcile', async host => {
  const { operator, workspace } = await provision(host);
  const policy = {
    caller: 'Fictional caller', project: '0', action: 'review', fields: ['title'], edition: '1',
    expires: Date.now() + 60000, maxRequests: 2, maxConcurrent: 1, maxMillis: 5000,
    maxCents: 5, approval: false,
  };
  const create = (chosen) => operator.call('connections/owner', {
    workspace, version: 1, command: 'create', policy: chosen,
  }, local);
  const determine = (reply) => ({ status: reply.status, error: reply.body.error });
  const review = await create({ ...policy, maxCents: 0 });
  assert.notEqual(review.status, 200, 'The frozen arbitrary review action is unavailable');
  const summary = { ...policy, action: 'project.summary', fields: ['revision'] };
  const paid = await create(summary);
  assert.notEqual(paid.status, 200, 'Caller grants cannot reserve this paid budget');
  const free = await create({ ...summary, maxCents: 0 });
  assert.equal(free.status, 200, 'The supported zero-cost Caller grant is available');
  assert.ok(free.body.grantId);
  return {
    source: 'issue:2467', scenario: 'durable-request-reconciliation',
    scope: 'The direct storage reference creates an arbitrary review grant and spends cents. Native Caller grants are allowlisted and zero cost.',
    review: determine(review), paid: determine(paid), zeroCostGrant: free.status,
  };
});
