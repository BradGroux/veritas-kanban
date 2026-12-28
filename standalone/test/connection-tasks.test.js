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
  const identity = { caller: policy.caller, project: '0', grantId, generation };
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
