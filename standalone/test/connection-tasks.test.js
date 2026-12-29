import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { storage } from '../store.js';
import { connectionTasks } from '../connection-tasks.js';
import { connectionRuns } from '../connection-runs.js';
import { credentials } from './support.js';
import { parseCommand } from '../workspace-api.js';

test('a lost reply after the actual workspace write can be reconciled without creating a second task', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'veritas-task-request-'));
  let store = storage(dir),
    runs;
  t.after(() => {
    runs?.close();
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const { key } = await store.auth('setup', credentials);
  const owner = () => store.session(key);
  const open = () =>
    connectionRuns(dir, store.workspace, (u) => !!u && u.role === 'owner' && owner()?.id === u.id);
  runs = open();
  const { revision, version } = store.read(owner());
  const first = store.write(
    owner(),
    parseCommand({
      action: 'initialize',
      project: 'Launch',
      revision,
      version,
      workspace: store.workspace,
      mutation: crypto.randomUUID(),
    }),
    false,
    'workspace'
  );
  const policy = {
    caller: 'fixture',
    project: '0',
    action: 'task.create',
    edition: '1',
    fields: ['title', 'revision'],
    expires: Date.now() + 60000,
    maxRequests: 3,
    maxConcurrent: 1,
    maxMillis: 10000,
    maxCents: 0,
    approval: true,
  };
  const { grantId, generation } = runs.manage(owner(), 'create', policy);
  runs.manage(owner(), 'resume', grantId);
  const identity = { issuer: owner().id, caller: policy.caller, project: '0', grantId, generation };
  const request = {
    action: policy.action,
    edition: '1',
    project: '0',
    key: 'launch',
    fields: { title: 'Verify upgrade pricing', revision: String(first.revision) },
  };
  const job = runs.submit(identity, request, 0).id;
  const stale = runs.submit(identity, { ...request, key: 'later' }, 0).id;
  let tasks = connectionTasks(
    {
      ...store,
      write(...args) {
        store.write(...args);
        throw Error('Reply lost');
      },
    },
    runs
  );
  const other = runs.submit(identity, { ...request, key: 'other' }, 0).id;
  runs.approveAndStart(grantId, other, owner(), 'Ready');
  assert.throws(() => tasks.accept(owner(), grantId, job, first.revision,'First try'), /Concurrent run/);
  assert.equal(runs.status(identity, job).status, 'pending approval');
  assert.equal(runs.decision(identity, job).decision, null);
  assert.ok(runs.approvals(owner(), {}).entries.some(row => row.id === job));
  runs.advance(grantId, other, 'failed');
  assert.equal(tasks.preview(owner(), grantId, job).destination, 'Launch');
  assert.equal(store.read(owner()).shared.tasks.length, 0);
  assert.throws(() => tasks.accept(owner(), grantId, job, first.revision,'Verified'), /Reply lost/);
  assert.equal(runs.status(identity, job).status, 'uncertain');
  assert.equal(runs.decision(identity, job).decision.reason, 'Verified');
  runs.close();
  store.close();
  store = storage(dir);
  runs = open();
  tasks = connectionTasks(store, runs);
  const receipt = tasks.reconcile(owner(), grantId, job);
  assert.equal(receipt.status, 'succeeded');
  assert.deepEqual(tasks.accept(owner(), grantId, job, first.revision,'Verified'), receipt);
  assert.deepEqual(runs.submit(identity, request, 0), receipt);
  assert.throws(() => tasks.accept(owner(), grantId, stale, first.revision), /new preview/);
  assert.deepEqual(
    store.read(owner()).shared.tasks.map((t) => t.title),
    [request.fields.title]
  );
});

test('approval alone never shares a result and a later decision invalidates access', async () => {
  const {connectionFiles} = await import('../connection-files.js');
  const {reviewEvidence} = await import('../public/review.js');
  const task = {id: 1, p: 0, title: 'Quote', s: 3, decision: 'Approved', output: 'Rate £25', checks: [], events: [], owner:0, reviewer:1, type:0};
  const identity = { expires: Date.now()+120000 };
  const access = (command, selection, previous=null) => connectionFiles(identity,
    {shared:{tasks:[task]}}, {project:'0'}, {id:'receipt',status:'succeeded',result:'VK-1@2'}, command, selection, previous);
  assert.deepEqual(access('files').files, []);
  const decision = [1,'Approved · Confirmed','today','decision',reviewEvidence(task)];
  task.events.push(decision);
  assert.throws(()=>access('attachment'), /No current/);
  const [item]=access('files').files;
  assert.equal(item.output,true);
  assert.equal(item.size,Buffer.byteLength(task.output));
  access('shareFile',item.fingerprint);
  const result=access('attachment').attachment;
  assert.equal(result.name,'VK-1-approved.txt');
  assert.equal(Buffer.from(result.bytes,'base64').toString(),task.output);
  const link=access('attachment.link').url.split('/').at(-1);
  assert.deepEqual(access('attachment.download',link).attachment,result);
  task.s=1;
  assert.throws(()=>access('attachment.download',link), /No current/);
  assert.throws(()=>access('attachment'), /No current/);
  task.s=3;
  task.output='Changed';
  assert.throws(()=>access('attachment.download',link), /No current/);
  assert.throws(()=>access('attachment'), /No current/);
  task.output='Rate £25';
  task.events.push(decision);
  assert.throws(()=>access('attachment.download',link), /No current/);
  assert.throws(()=>access('attachment'), /No current/);
  assert.throws(()=>access('shareFile',item.fingerprint,item.fingerprint), /Files changed/);
});
