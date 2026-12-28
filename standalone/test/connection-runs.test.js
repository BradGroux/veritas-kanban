import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { connectionRuns } from '../connection-runs.js';

function setup(t, changes = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'veritas-receipt-'));
  const stores = new Set();
  t.after(() => {
    for (const store of stores) store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  let time = 100;
  const open = (workspace = 'team') => {
    const store = connectionRuns(
      dir,
      workspace,
      (a) => a === 'owner',
      () => time
    );
    stores.add(store);
    return store;
  };
  const db = open();
  const policy = {
    caller: 'external',
    project: 'launch',
    action: 'review',
    edition: '1',
    fields: ['title', 'body'],
    expires: 1000,
    maxRequests: 3,
    maxConcurrent: 1,
    maxMillis: 100,
    maxCents: 5,
    approval: false,
    ...changes,
  };
  const manage = (command, value) => db.manage('owner', command, value);
  const { grantId, generation } = manage('create', policy);
  const identity = { grantId, generation, caller: policy.caller, project: policy.project };
  const request = {
    key: 'first',
    project: policy.project,
    edition: policy.edition,
    action: policy.action,
    fields: { title: 'Check price', body: 'Include tax' },
  };
  return { db, open, dir, manage, policy, identity, request, grantId, tick: (v) => (time += v) };
}
test('disabled by default, scoped, paused, rotated, revoked and never silently resumed', (t) => {
  const { db, open, manage, identity, request, grantId, tick } = setup(t);
  assert.throws(() => db.manage('member', 'resume', grantId), /owner/);
  assert.throws(() => db.submit(identity, request, 0), /paused/);
  manage('resume', grantId);
  assert.throws(() => open('elsewhere').submit(identity, request, 0), /unavailable/);
  assert.throws(() => db.submit({ ...identity, caller: 'another' }, request, 0), /unavailable/);
  for (const change of [
    { fields: { private: 'data' } },
    { edition: '2' },
    { action: 'write' },
    { project: 'other' },
  ])
    assert.throws(() => db.submit(identity, { ...request, ...change }, 0), /Review/);
  const a = db.submit(identity, request, 0);
  manage('pauseAll');
  assert.throws(() => db.advance(grantId, a.id, 'start'), /paused/);
  manage('pause', grantId);
  manage('resumeAll');
  assert.throws(() => db.advance(grantId, a.id, 'start'), /paused/);
  const next = manage('rotate', grantId);
  assert.equal(next.state, 'paused');
  assert.throws(() => db.status(identity, a.id), /unavailable/);
  identity.generation = next.generation;
  manage('resume', grantId);
  assert.equal(db.submit(identity, request, 0).id, a.id);
  tick(901);
  assert.throws(() => db.advance(grantId, a.id, 'start'), /expired/);
  manage('revoke', grantId);
  assert.throws(() => manage('resume', grantId), /revoked/);
  assert.throws(() => db.history(identity), /unavailable/);
});
test('deduplicate a lost reply, reserve once, reconcile timed out effects after restart', (t) => {
  const { db, open, manage, identity, request, grantId, tick } = setup(t);
  manage('resume', grantId);
  const a = db.submit(identity, request, 4);
  const peer = open();
  assert.deepEqual(
    peer.submit(identity, { ...request, fields: { body: 'Include tax', title: 'Check price' } }, 4),
    a
  );
  assert.throws(() => peer.submit(identity, { ...request, fields: {} }, 4), /changed/);
  const second = { ...request, key: 'second' };
  assert.throws(() => db.submit(identity, second, 2), /Spending/);
  const b = db.submit(identity, second, 1);
  assert.equal(manage('inspect', grantId).cents, 5);
  db.advance(grantId, a.id, 'start');
  assert.equal(manage('pauseAll').active, 1);
  manage('resumeAll');
  assert.throws(() => peer.advance(grantId, b.id, 'start'), /Concurrent/);
  tick(101);
  const restarted = open();
  assert.equal(restarted.submit(identity, request, 4).status, 'uncertain');
  assert.throws(() => restarted.advance(grantId, a.id, 'start'), /queued/);
  assert.throws(() => restarted.advance(grantId, a.id, 'succeeded', 'owner'), /evidence/);
  restarted.advance(grantId, a.id, 'succeeded', 'owner', 'task-7');
  assert.equal(peer.submit(identity, request, 4).result, 'task-7');
  db.advance(grantId, b.id, 'start');
  db.advance(grantId, b.id, 'failed');
  assert.equal(db.history(identity, undefined, 1)[0].id, b.id);
  assert.equal(db.history(identity, b.seq, 1)[0].id, a.id);
  db.submit(identity, { ...request, key: 'third' }, 0);
  assert.throws(() => db.submit(identity, { ...request, key: 'fourth' }, 0), /Request limit/);
});
test('approval and cancellation require the owner', (t) => {
  const { db, manage, identity, request, grantId } = setup(t, { approval: true });
  manage('resume', grantId);
  const a = db.submit(identity, request, 0);
  assert.equal(a.status, 'pending approval');
  assert.throws(() => db.advance(grantId, a.id, 'approve', 'external'), /Owner/);
  assert.equal(db.advance(grantId, a.id, 'approve', 'owner').status, 'queued');
  assert.equal(db.advance(grantId, a.id, 'cancel', 'owner').status, 'cancelled');
  assert.equal(db.submit(identity, request, 0).status, 'cancelled');
});

import { Worker } from 'node:worker_threads';
import { once } from 'node:events';
test('two simultaneous clients, a restart and a lost response leave one reservation', async (t) => {
  const { dir, manage, grantId, identity, request } = setup(t);
  manage('resume', grantId);
  const source = `
    import {workerData,parentPort} from 'node:worker_threads';
    import {connectionRuns} from '${new URL('../connection-runs.js', import.meta.url)}';
    const { dir,identity,request }=workerData;
    const db=connectionRuns(dir,'team',()=>false,()=>100);
    parentPort.once('message',()=>{
      const job=db.submit(identity,request,3);
      db.close();
      parentPort.postMessage(job.id);
    });
    parentPort.postMessage('ready');`;
  const workers = [0, 1].map(
    () =>
      new Worker(new URL('data:text/javascript,' + encodeURIComponent(source)), {
        workerData: { dir, identity, request },
      })
  );
  t.after(() => Promise.all(workers.map((w) => w.terminate())));
  await Promise.all(workers.map((w) => once(w, 'message')));
  const responses = workers.map((w) => once(w, 'message'));
  for (const worker of workers) worker.postMessage('go');
  const [[a], [b]] = await Promise.all(responses);
  assert.equal(a, b);
  const reopened = connectionRuns(
    dir,
    'team',
    () => false,
    () => 100
  );
  try {
    assert.equal(reopened.submit(identity, request, 3).id, a);
    assert.equal(reopened.history(identity).length, 1);
    assert.equal(manage('inspect', grantId).cents, 3);
  } finally {
    reopened.close();
  }
});
