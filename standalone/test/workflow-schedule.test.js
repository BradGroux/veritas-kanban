import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { workflowSchedule } from '../workflow-schedule.js';
import { connectionHost } from '../connection-host.js';
import { connectionRuns } from '../connection-runs.js';
import { readPrivate, restorePrivate, validatePrivate } from '../private-backup.js';

test('A scheduled edition resumes after restart and records the human decision once', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'vk-workflow-runs-'));
  const member = { id: randomUUID(), role: 'member' };
  const admin = { id: randomUUID(), role: 'admin' };
  const stranger = { id: randomUUID(), role: 'member' };
  const definition = { name: 'Review launch', trigger: 'manual', edition: 1, steps: [
    { kind: 'wait', seconds: 10, next: 1 },
    { kind: 'approval', label: 'Release owner', next: 2 },
    { kind: 'result', label: 'Reviewed', field: 'title' },
  ] };
  const workflow = { id: randomUUID(), archived: false, editions: [definition] };
  const board = { projects: ['Launch'], tasks: [], workflows: [workflow] };
  const store = { workspace: randomUUID(),
    workflowContext: actor => ({ board, role: [member, admin, stranger].find(user => user.id === actor)?.role }),
  };
  let time = 1798761600000;
  let runs = workflowSchedule(dir, store, () => time);
  try {
    const request = { action: 'schedule', id: randomUUID(), workflow: workflow.id, edition: 1,
      due: time + 60000, project: 0, approver: admin.id, event: { title: 'Check rollout', ready: true, units: 0 } };
    const list = user => runs.handle(user, { action: 'list', workflow: workflow.id });
    const queued = runs.handle(member, request);
    assert.equal(queued.status, 'scheduled');
    assert.deepEqual(runs.handle(member, request), queued);
    assert.throws(() => runs.handle(member, { ...request, due: request.due + 1000 }), /already in use/);
    assert.deepEqual(list(stranger), []);
    runs.tick();
    assert.equal(list(member)[0].status, 'scheduled');
    workflow.editions.push({ ...definition, edition: 2, name: 'Revised launch' });
    runs.close();
    runs = workflowSchedule(dir, store, () => time);
    time = request.due;
    runs.tick();
    assert.equal(list(member)[0].status, 'wait');
    assert.equal(list(member)[0].definition.edition, 1);
    time += 10000;
    runs.tick();
    const waiting = list(member)[0];
    assert.equal(waiting.status, 'approval');
    const approve = { action: 'approve', id: waiting.id, revision: waiting.revision };
    assert.throws(() => runs.handle(member, approve), /assigned owner or admin/);
    const complete = runs.handle(admin, approve);
    assert.equal(complete.status, 'complete');
    assert.equal(complete.run.result, 'Check rollout');
    assert.equal(complete.events.at(-1).actor, admin.id);
    assert.throws(() => runs.handle(admin, approve), /run changed/);
    runs.tick();
    assert.deepEqual(list(member), [complete]);
    const cancellable = runs.handle(member, { ...request, id: randomUUID(), due: time + 10000, edition: 2 });
    const cancel = { action: 'cancel', id: cancellable.id, revision: cancellable.revision };
    assert.throws(() => runs.handle(stranger, cancel));
    assert.equal(runs.handle(member, cancel).status, 'cancelled');
    const rejectable = runs.handle(member, { ...request, id: randomUUID(), due: time + 10000, edition: 2 });
    time += 10000;
    runs.tick();
    time += 10000;
    runs.tick();
    const review = list(member).find(receipt => receipt.id === rejectable.id);
    assert.equal(review.status, 'approval');
    const reject = { action: 'reject', id: review.id, revision: review.revision };
    assert.throws(() => runs.handle(member, reject), /assigned owner or admin/);
    const rejected = runs.handle(admin, reject);
    assert.equal(rejected.status, 'rejected');
    assert.equal(rejected.events.at(-1).actor, admin.id);
    assert.equal(rejected.run.result, undefined);
    const pending = runs.handle(member, { ...request, id: randomUUID(), due: time + 10000, edition: 2 });
    const rows = readPrivate(dir, store.workspace);
    validatePrivate(rows, [member, admin, stranger]);
    const destination = await mkdtemp(join(dir, 'restore-'));
    restorePrivate(destination, store.workspace, rows);
    const restored = workflowSchedule(destination, store, () => time + 20000);
    try {
      restored.tick();
      const receipts = restored.handle(member, { action: 'list', workflow: workflow.id });
      assert.deepEqual(receipts.find(receipt => receipt.id === complete.id), complete);
      const stopped = receipts.find(receipt => receipt.id === pending.id);
      assert.equal(stopped.status, 'cancelled');
      assert.equal(stopped.events.at(-1).action, 'Cancelled on restore');
    } finally { restored.close(); }
  } finally {
    runs.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('Task and agent events start pinned runs once and live steps save a bounded provider receipt', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'vk-event-run-'));
  const owner = { id: randomUUID(), role: 'owner' };
  const task = { id: 7, p: 0, title: 'Check rollout', s: 0, checks: [], bin: '',
    agentNotices: [{ ref: 'older', project: 0, status: 'completed' }] };
  const workflow = trigger => ({
    id: randomUUID(), archived: false, editions: [{ name: trigger, trigger, edition: 1, steps: [
      { kind: 'agent', label: 'Summarize the task title', field: 'title', retries: 1, next: 1 },
      { kind: 'result', label: 'Summary', field: 'reply1' },
    ] }],
  });
  const taskReview = workflow('task');
  const agentReview = workflow('agent');
  const board = { projects: ['Launch'], tasks: [task], workflows: [taskReview, agentReview] };
  const store = { workspace: randomUUID(), workflowContext: () => ({ board, role: owner.role }) };
  const calls = [];
  const provider = {
    id: 'fixture', limit: 2,
    async execute(instructions, input) { calls.push([instructions, input]); return 'Model summary'; },
  };
  let time = 1798761600000;
  const runs = workflowSchedule(dir, store, () => time, provider);
  const arm = workflow => runs.handle(owner, {
    action: 'arm', id: randomUUID(), workflow: workflow.id, edition: 1, liveAgent: true,
    due: time, project: 0, task: 7, event: { title: 'Example', units: 0, ready: true },
  });
  const receipt = workflow => runs.handle(owner, { action: 'list', workflow: workflow.id })[0];
  try {
    arm(taskReview);
    arm(agentReview);
    runs.tick();
    assert.equal(receipt(taskReview).status, 'armed');
    assert.equal(receipt(agentReview).status, 'armed');
    task.title = 'Verify launch checklist';
    time += 15000;
    runs.tick();
    assert.equal(receipt(taskReview).status, 'agent');
    assert.equal(receipt(agentReview).status, 'armed');
    await runs.dispatch();
    assert.equal(receipt(taskReview).run.result, 'Model summary');
    task.agentNotices.push({ ref: 'newer', project: 0, status: 'completed' });
    time += 15000;
    runs.tick();
    await runs.dispatch();
    await runs.dispatch();
    assert.equal(receipt(agentReview).status, 'complete');
    assert.equal(calls.length, 2);
    assert.deepEqual(calls[0], ['Summarize the task title', 'Verify launch checklist']);
    arm(taskReview);
    time += 15000;
    task.title = 'Check budget limit';
    runs.tick();
    await runs.dispatch();
    assert.equal(receipt(taskReview).status, 'failed');
    assert.equal(calls.length, 2);
    validatePrivate(readPrivate(dir, store.workspace), [owner]);
  } finally {
    runs.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('A webhook workflow accepts only a verified receipt and uses it once', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'vk-webhook-run-'));
  const owner = { id: randomUUID(), role: 'owner' };
  const workflow = { id: randomUUID(), archived: false, editions: [{
    name: 'Webhook review', trigger: 'webhook', edition: 1,
    steps: [{ kind: 'result', label: 'Review', field: 'title' }],
  }] };
  const board = { projects: ['Launch'], tasks: [{ id: 7, p: 0, title: 'Approved source', bin: '' }], workflows: [workflow] };
  const store = { workspace: randomUUID(), workflowContext: () => ({ board, role: owner.role }) };
  const runs = workflowSchedule(dir, store, () => 1798761600000);
  try {
    const input = { action: 'webhook', id: randomUUID(), workflow: workflow.id, edition: 1,
      task: 7, project: 0, due: 1798761600000, webhook: { grantId: randomUUID(), job: randomUUID() },
      event: { title: 'Untrusted browser value', units: 0, ready: false } };
    const source = { task: 7, project: 0, fields: { title: 'Approved source', units: 0, ready: false } };
    assert.throws(() => runs.handle(owner, input), /approved webhook receipt/);
    assert.throws(() => runs.handle(owner, { ...input, task: 8 }, source), /approved webhook receipt/);
    const pending = runs.handle(owner, input, source);
    assert.deepEqual(runs.handle(owner, input, source), pending);
    runs.tick();
    const [receipt] = runs.handle(owner, { action: 'list', workflow: workflow.id });
    assert.equal(receipt.run.result, 'Approved source');
    assert.throws(() => runs.handle(owner, { ...input, id: randomUUID() }, source), /already used/);
  } finally {
    runs.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('Webhook watches keep pending approvals, honor connection controls and preserve backup receipts', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'vk-webhook-watch-'));
  t.mock.timers.enable({ apis: ['Date'], now: 1798761600000 });
  const owner = { id: randomUUID(), role: 'owner' };
  const workflow = { id: randomUUID(), archived: false, editions: [{
    name: 'Approved launch', trigger: 'webhook', edition: 1,
    steps: [{ kind: 'result', label: 'Approved task', field: 'title' }],
  }] };
  const board = { projects: ['Launch', 'Other'], archived: [], tasks: [
    { id: 1, p: 0, title: 'First request', s: 0 },
    { id: 2, p: 1, title: 'Outside project', s: 0 },
    { id: 3, p: 0, title: 'Next request', s: 0 },
  ], workflows: [workflow] };
  const store = { workspace: randomUUID(), workflowContext: () => ({ board, role: owner.role }) };
  const grants = connectionRuns(dir, store.workspace, user => user?.role === 'owner');
  const connections = connectionHost(dir, store);
  const runs = workflowSchedule(dir, store, () => Date.now(), undefined, connections.webhookWatch);
  t.after(async () => {
    runs.close();
    connections.close();
    grants.close();
    await rm(dir, { recursive: true, force: true });
  });
  const day = 86400000;
  const add = (duration = 32 * day) => {
    const policy = grants.manage(owner, 'create', {
      caller: 'Webhook fixture', project: '0', action: 'task.create', edition: '1', fields: ['title'],
      source: { type: 'launch.change', map: { title: 'subject' } }, approval: true,
      expires: Date.now() + duration, maxRequests: 20, maxConcurrent: 1, maxMillis: 10000, maxCents: 0,
    });
    return grants.manage(owner, 'resume', policy.grantId);
  };
  const arm = grant => runs.handle(owner, {
    action: 'arm', id: randomUUID(), workflow: workflow.id, edition: 1, due: Date.now(),
    project: 0, watchGrant: grant.grantId, event: { title: 'Example only', units: 0, ready: false },
  }).id;
  const propose = grant => grants.submit({ ...grant, issuer: owner.id }, {
    key: randomUUID(), action: grant.action, project: grant.project, edition: grant.edition,
    fields: { title: 'Original payload' },
  }, 0).id;
  const approve = (grant, job, task) => {
    grants.approveAndStart(grant.grantId, job, owner, 'Checked actual task');
    grants.advance(grant.grantId, job, 'succeeded', owner, 'VK-' + task + '@1');
  };
  const get = id => runs.handle(owner, { action: 'list', workflow: workflow.id }).find(run => run.id === id);
  const tick = (delay = 15000) => { t.mock.timers.tick(delay); runs.tick(); };

  const grant = add();
  approve(grant, propose(grant), 1);
  const pending = propose(grant);
  const watched = arm(grant);
  tick(1);
  assert.equal(get(watched).status, 'armed');
  approve(grant, pending, 2);
  const approved = propose(grant);
  approve(grant, approved, 3);
  grants.manage(owner, 'pauseAll');
  tick();
  assert.equal(get(watched).status, 'armed');
  grants.manage(owner, 'resumeAll');
  grants.manage(owner, 'pause', grant.grantId);
  tick();
  assert.equal(get(watched).status, 'armed');
  grants.manage(owner, 'resume', grant.grantId);
  workflow.editions.push({ ...workflow.editions[0], edition: 2, name: 'Next edition' });
  tick();
  const completed = get(watched);
  assert.equal(completed.status, 'complete');
  assert.equal(completed.definition.edition, 1);
  assert.equal(completed.run.result, 'Next request');
  assert.deepEqual(completed.webhook, { grantId: grant.grantId, job: approved });
  workflow.editions.pop();

  const rotated = arm(grant);
  grants.manage(owner, 'rotate', grant.grantId);
  tick();
  assert.equal(get(rotated).status, 'cancelled');
  const revokedGrant = add(), revoked = arm(revokedGrant);
  grants.manage(owner, 'revoke', revokedGrant.grantId);
  tick();
  assert.equal(get(revoked).status, 'cancelled');
  const expiredConnection = arm(add(5000));
  tick();
  assert.equal(get(expiredConnection).status, 'cancelled');
  const retired = arm(add());
  workflow.archived = true;
  tick();
  assert.equal(get(retired).status, 'cancelled');
  workflow.archived = false;
  const inaccessible = arm(add());
  owner.role = 'admin';
  tick();
  assert.equal(get(inaccessible).status, 'cancelled');
  owner.role = 'owner';
  const expiredWatch = arm(add());
  tick(30 * day);
  assert.equal(get(expiredWatch).status, 'expired');
  validatePrivate(readPrivate(dir, store.workspace), [owner]);
});

test('A lost provider response remains uncertain after restart and is never resent', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'vk-uncertain-agent-'));
  const admin = { id: randomUUID(), role: 'admin' };
  const workflow = { id: randomUUID(), archived: false, editions: [{
    name: 'Review', trigger: 'manual', edition: 1, steps: [
      { kind: 'agent', label: 'Review', field: 'title', retries: 3, next: 1 },
      { kind: 'result', label: 'Output', field: 'reply1' },
    ],
  }] };
  const store = { workspace: randomUUID(), workflowContext: () => ({ board: {
    projects: [], tasks: [], workflows: [workflow],
  }, role: admin.role }) };
  let time = 1798761600000;
  let answer;
  let calls = 0;
  const provider = { id: 'fixture', limit: 3, execute() { calls++; return new Promise(resolve => { answer = resolve; }); } };
  const first = workflowSchedule(dir, store, () => time, provider);
  const second = workflowSchedule(dir, store, () => time, provider);
  try {
    first.handle(admin, { action: 'schedule', id: randomUUID(), workflow: workflow.id, edition: 1,
      due: time, liveAgent: true, event: { title: 'Request', ready: true, units: 0 },
    });
    first.tick();
    const inFlight = first.dispatch();
    time += 120001;
    second.tick();
    await second.dispatch();
    answer('Late reply');
    await inFlight;
    const [receipt] = second.handle(admin, { action: 'list', workflow: workflow.id });
    assert.equal(receipt.status, 'uncertain');
    assert.equal(receipt.run.result, undefined);
    assert.equal(calls, 1);
  } finally {
    first.close();
    second.close();
    await rm(dir, { recursive: true, force: true });
  }
});
