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
test('disconnect cancels waiting requests only and preserves receipts across connections', (t) => {
  const { db, open, manage, identity, request, grantId, policy } = setup(t, { approval: true });
  const { grantId: sibling } = manage('create', policy);
  manage('resume', sibling);
  const unrelated = db.submit({ ...identity, grantId: sibling }, request, 0);
  manage('resume', grantId);
  const submit = key => db.submit(identity, { ...request, key }, 0).id;
  const running = submit('running');
  const queued = submit('queued');
  const waiting = submit('waiting');
  for (const job of [running, queued]) db.advance(grantId, job, 'approve', 'owner');
  db.advance(grantId, running, 'start');
  manage('pause', grantId);
  const states = store => Object.fromEntries(
    store.requests('owner', grantId).entries.map(row => [row.id, row.status])
  );
  assert.deepEqual(states(db), { [running]: 'running', [queued]: 'queued', [waiting]: 'pending approval' });
  manage('revoke', grantId);
  const peer = open();
  assert.deepEqual(states(peer), { [running]: 'running', [queued]: 'cancelled', [waiting]: 'cancelled' });
  assert.deepEqual(peer.status({ ...identity, grantId: sibling }, unrelated.id), unrelated);
  assert.throws(() => db.submit(identity, request, 0), /unavailable/);
  assert.throws(() => db.advance(grantId, queued, 'start'));
  assert.throws(() => db.advance(grantId, waiting, 'approve', 'owner'));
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
  const rerun = db.submit(identity, {...request, key:'deliberate-second-run'}, 0);
  assert.notEqual(rerun.id,a.id);
  assert.equal(rerun.status,'pending approval');
  assert.throws(()=>db.advance(grantId, rerun.id, 'start'), /approval|queued|start|transition/i);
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

test('a down subscriber resumes in order, honors throttling and isolates failed notifications', (t) => {
  const { db, open, manage, identity, grantId, tick, policy } = setup(t, {
    action: 'events.read',
    expires: 990000,
    fields: ['task'],
    subscription: { epoch: crypto.randomUUID(), cursor: 0, events: ['task.created'], history: [] },
  });
  manage('resume', grantId);
  const read = (stream, pending) =>
    pending
      ? true
      : {
          seq: stream.cursor + 1,
          types: ['task.created'],
          task: 1,
          revision: 1,
          at: 50,
          origin: 'human',
          attempts: 0,
          next: 0,
          firstFailure: null,
          status: 'pending',
        };
  const poll = (input = { command: 'next' }) => db.poll(identity, read, input, 'fixture');
  const event = JSON.parse(poll().body);
  const later = { command: 'ack', attempt: 1, event: event.id, retryAfterMs: 30000 };
  assert.equal(poll(later).status, 'pending');
  tick(100);
  assert.equal(poll(later).status, 'pending');
  assert.equal(poll().retryAfterMs, 29900);
  const sibling = manage('create', {...policy,caller:'independent',fields:[]});
  manage('resume', sibling.grantId);
  const destination = {
    caller:'independent', project:policy.project, generation:sibling.generation, grantId:sibling.grantId,
  };
  const receive = (input={command:'next'}) => db.poll(destination, read, input, 'other fixture');
  const first = JSON.parse(receive().body);
  assert.deepEqual(first.fields,{});
  assert.equal(first.id,event.id);
  assert.notEqual(first.receipt,event.receipt);
  const confirmed = receive({command:'ack',event:first.id,attempt:1});
  assert.equal(confirmed.status,'delivered');
  assert.equal(poll().retryAfterMs,29900);
  assert.throws(()=>receive({command:'next',cursor:'old'}),/current cursor/);
  const rotated = manage('rotate', sibling.grantId);
  manage('resume', sibling.grantId);
  assert.throws(()=>receive(), /unavailable/);
  destination.generation = rotated.generation;
  const following = JSON.parse(receive({command:'next',cursor:confirmed.cursor}).body);
  assert.equal(following.id,policy.subscription.epoch+'.2');
  assert.equal(receive({command:'ack',event:first.id,attempt:1}).cursor,confirmed.cursor);
  assert.throws(()=>receive({command:'ack',event:following.id,attempt:2}),/current delivery/);
  manage('revoke',sibling.grantId);
  assert.throws(()=>receive(),/unavailable/);
  assert.deepEqual(open().manage('owner','inspect',sibling.grantId).subscription.history.map(r=>r.status),
    ['delivered','pending']);
  assert.equal(open().poll(identity, read, { command: 'next' }, 'fixture').retryAfterMs, 29900);
  for (let i = 2; i <= 4; i++) {
    tick(125000);
    const next = JSON.parse(poll().body);
    assert.equal(next.id, event.id);
    assert.equal(next.attempt, i);
  }
  tick(125000);
  assert.equal(poll().status, 'quarantined');
  const second = JSON.parse(poll().body);
  assert.notEqual(second.id, event.id);
  assert.throws(() => db.resend('owner', grantId, 1, 4), /Refresh/);
  const ack = poll({ command: 'ack', event: second.id, attempt: 1 });
  assert.throws(() => db.resend('member', grantId, 1, 4), /Owner/);
  db.resend('owner', grantId, 1, 4);
  const retry = JSON.parse(poll().body);
  assert.equal(retry.id, event.id);
  assert.equal(poll({ command: 'ack', event: event.id, attempt: 5 }).cursor, ack.cursor);
  assert.equal(manage('inspect', grantId).used, 2);
});

import { DatabaseSync } from 'node:sqlite';
import { journalPage, startStream } from '../connection-events.js';
import { readPrivate, restorePrivate, validatePrivate } from '../private-backup.js';
test('nested journal pages exclude other projects, moves and archives before a retry', (t) => {
  const sql = new DatabaseSync(':memory:');
  t.after(() => sql.close());
  sql.exec(
    'CREATE TABLE journal(seq INTEGER PRIMARY KEY,revision INTEGER,task INTEGER,at INTEGER,origin TEXT,created INTEGER,delta TEXT);CREATE TABLE stream(epoch TEXT);CREATE INDEX journal_task ON journal(task,seq);'
  );
  sql.prepare('INSERT INTO stream VALUES(?)').run(crypto.randomUUID());
  const stream = startStream(sql, ['review.changed', 'task.completed', 'review.requested']);
  const board = {
    tasks: [
      { id: 1, p: 0 },
      { id: 2, p: 1 },
      { id: 3, p: 0, bin: 'archive' },
    ],
  };
  const add = (id, change) =>
    sql
      .prepare('INSERT INTO journal(revision,task,at,origin,created,delta) VALUES(1,?,2,?,0,?)')
      .run(id, 'human', JSON.stringify(change));
  for (let i = 0; i < 101; i++) add(2, { s: [2, 3] });
  add(3, { s: [2, 3] });
  add(1, { s: [1, 2] });
  assert.equal(journalPage(sql, stream, board, '0'), true);
  assert.equal(stream.cursor, 100);
  const event = journalPage(sql, stream, board, '0');
  assert.deepEqual(event.types, ['review.requested']);
  add(1, { p: [0, 1] });
  add(1, { p: [1, 0] });
  assert.equal(journalPage(sql, stream, board, '0', event), false);
  add(1, { s: [2, 3] });
  assert.deepEqual(journalPage(sql, stream, board, '0').types, [
    'task.completed',
    'review.changed',
  ]);
  sql.prepare('UPDATE stream SET epoch=?').run(crypto.randomUUID());
  assert.throws(() => journalPage(sql, stream, board, '0'), /restored/);
});
test('operator backup preserves delivery attempts and pauses the restored subscriber', (t) => {
  const { dir, db, manage, identity, grantId } = setup(t, {
    action: 'events.read',
    fields: ['revision'],
    project: '0',
    subscription: { epoch: crypto.randomUUID(), cursor: 0, events: ['task.created'], history: [] },
  });
  manage('resume', grantId);
  db.poll(
    identity,
    () => ({
      seq: 1,
      types: ['task.created'],
      task: 1,
      revision: 1,
      at: 50,
      origin: 'human',
      attempts: 0,
      next: 0,
      firstFailure: null,
      status: 'pending',
    }),
    { command: 'next' },
    'not-saved'
  );
  const snapshot = readPrivate(dir, 'team');
  validatePrivate(snapshot, []);
  assert.ok(!JSON.stringify(snapshot).includes('not-saved'));
  const dest = mkdtempSync(join(tmpdir(), 'vk-recovery-'));
  t.after(() => rmSync(dest, { recursive: true, force: true }));
  restorePrivate(dest, 'team', snapshot);
  const copy = readPrivate(dest, 'team');
  validatePrivate(copy, []);
  assert.equal(copy.connection_policies[0].state, 'paused');
  assert.equal(JSON.parse(copy.connection_policies[0].policy).subscription.history[0].attempts, 1);
});

import { previewAttempt, startAttempt } from '../review-attempt.js';
test('read-only attempts pin consent, budget, deadline and receipt across two queue handles', (t) => {
  const { db, manage, grantId, tick, open } = setup(t, {
    action: 'review.read',
    fields: ['payload', 'binding'],
  });
  const peer = open();
  const profile = {
    qualified: true,
    role: 'reviewer',
    identity: 'external',
    model: 'Fixture',
    estimateCents: 3,
  };
  const data = {
    round: crypto.randomUUID(),
    revision: '1',
    question: 'Check the price',
    checks: [{ key: 'rate', title: 'Monthly', internal: 'private' }],
    output: 'Ten',
    context: 'Notes',
    deadline: 140,
  };
  const current = () => previewAttempt(manage('inspect', grantId), profile, data);
  assert.ok(current().manual);
  manage('resume', grantId);
  const preview = current();
  assert.doesNotMatch(preview.request.fields.payload, /Notes|private/);
  assert.throws(
    () =>
      startAttempt(
        db,
        () => previewAttempt(manage('inspect', grantId), profile, data, true),
        preview.consent,
        100
      ),
    /destination/
  );
  profile.model = 'Other';
  assert.throws(() => startAttempt(db, current, preview.consent, 100), /destination/);
  profile.estimateCents = null;
  assert.throws(() => startAttempt(db, current, current().consent, 100), /unknown/);
  assert.equal(manage('inspect', grantId).used, 0);
  profile.estimateCents = 3;
  const first = startAttempt(db, current, current().consent, 100);
  assert.equal(first.job.deadline, 140);
  assert.equal(first.packet.output, 'Ten');
  assert.equal(startAttempt(peer, current, current().consent, 100).packet, undefined);
  assert.equal(manage('inspect', grantId).used, 1);
  data.round = crypto.randomUUID();
  data.deadline = 200;
  assert.throws(() => startAttempt(peer, current, current().consent, 100), /Spending/);
  profile.estimateCents = 1;
  assert.throws(() => startAttempt(peer, current, current().consent, 100), /Concurrent/);
  tick(41);
  data.deadline = 201;
  assert.throws(() => startAttempt(peer, current, current().consent, 141), /changed input/);
  data.deadline = 200;
  assert.equal(db.advance(grantId, first.job.id, 'succeeded').status, 'uncertain');
  assert.throws(() => startAttempt(peer, current, current().consent, 141), /Concurrent/);
  db.advance(grantId, first.job.id, 'failed', 'owner', 'No finding received');
  const second = startAttempt(peer, current, current().consent, 141);
  assert.ok(second.packet);
  const reopened = open();
  const list = reopened.requests('owner',grantId).entries;
  const failed = list.find(job=>job.id===first.job.id);
  assert.equal(failed.status,'failed');
  assert.equal(failed.cents,3);
  assert.deepEqual(reopened.history(current().identity),list);
  assert.doesNotMatch(JSON.stringify(list),/No finding received|Notes|Ten|Check the price/);
  manage('pause', grantId);
  assert.ok(current().manual);
});

import { migrateHistory, record, entry, unpack } from '../journal.js';
import { reviewEvidence } from '../public/review.js';
import { types } from '../public/subscriptions.js';
test('subscriptions announce a new blocker once and only current gallery editions, without content', (t) => {
  const sql = new DatabaseSync(':memory:');
  t.after(() => sql.close());
  migrateHistory(sql);
  sql.exec('ALTER TABLE journal ADD COLUMN origin TEXT');
  const stream = startStream(sql, Object.keys(types));
  const user = { id: crypto.randomUUID(), role: 'owner' };
  const accounts = [user, { id: crypto.randomUUID(), role: 'member' }];
  const board = {
    tasks: [{ id: 7, p: 0, s: 1, owner: 0, reviewer: 1, checks: [], events: [] }],
    gallery: [],
  };
  const task = board.tasks[0];
  let previous = structuredClone(board),
    revision = 0;
  function save() {
    record(sql, previous, board, user, ++revision, 100);
    previous = structuredClone(board);
  }
  const read = (pending) => journalPage(sql, stream, board, '0', pending, accounts);
  task.briefs=[{kind:'draft',edition:1,values:{promise:'Private promise'}}];
  save();
  assert.equal(read(),false);
  task.briefs.push({kind:'submit',edition:1});
  save();
  const request=read();
  assert.deepEqual(request.types,['approval.requested']);
  assert.ok(read(request));
  assert.doesNotMatch(JSON.stringify(request),/Private promise/);
  task.briefs.push({kind:'return',edition:1,reason:'Private reply'});
  save();
  assert.equal(read(request),false);
  task.briefs.push({kind:'draft',edition:2});
  save();
  task.briefs.push({kind:'submit',edition:2});
  save();
  assert.equal(read(request),false);
  const revised=read();
  assert.ok(revised.seq>request.seq);
  assert.deepEqual(revised.types,['approval.requested']);
  stream.cursor=revised.seq;
  for(const status of ['failed','completed']){
    (task.agentNotices??=[]).push({status,project:0,ref:'private'});
    save();
    const shared=read();
    assert.deepEqual(shared.types,['agent.'+status]);
    assert.doesNotMatch(JSON.stringify(shared),/private/i);
    stream.cursor=shared.seq;
    assert.equal(read(),false);
  }
  task.block = 'Private reason';
  save();
  task.block = 'Another reason';
  save();
  const blocked = read();
  assert.deepEqual(blocked.types, ['project.blocked']);
  stream.cursor = blocked.seq;
  assert.equal(read(), false);
  task.block = '';
  task.s = 3;
  task.decision = 'Approved';
  for (const output of ['Guide', 'Steps\n\nRecording · ' + 'f'.repeat(64)]) {
    if (task.output) task.versions = [task.output];
    task.output = output;
    const edition = task.events.length;
    task.events.push([
      1,
      'Approved',
      'now',
      'decision',
      reviewEvidence(task),
      { product: edition + 1 },
    ]);
    save();
    stream.cursor = sql.prepare('SELECT max(seq) AS n FROM journal').get().n;
    const item = {
      actor: user.id,
      at: 10,
      audience: 'Sales',
      collection: 'Support',
      edition,
      project: 0,
      task: 7,
      withdraw: false,
    };
    board.gallery.push(item);
    save();
    const ready = read();
    assert.deepEqual(ready.types, [edition ? 'demo.ready' : 'document.ready']);
    assert.equal(read(ready), true);
    if(edition){
      const replacement=structuredClone(task);
      replacement.id=8;
      replacement.events[edition][4]=reviewEvidence(replacement);
      board.tasks.push(replacement);
      save();
      stream.cursor=sql.prepare('SELECT max(seq) AS n FROM journal').get().n;
      board.gallery.push({...item,task:8,replaces:board.gallery.length-1});
      save();
      assert.equal(read(ready),false);
      const notice=read();
      assert.deepEqual(notice.types,['demo.ready']);
      stream.cursor=notice.seq;
      assert.equal(read(),false);
      continue;
    }
    board.gallery.push({ ...item, withdraw: true });
    save();
    assert.equal(read(ready), false);
    assert.equal(read(), false);
  }
  for (const row of sql.prepare('SELECT * FROM journal').all()) {
    entry.parse(unpack(row));
    assert.doesNotMatch(row.delta, /reason|Guide|Recording|Sales/);
  }
});

test('standing event consent survives restart with the same limit and stops at expiry', t => {
  const {db, open, manage, identity, grantId, tick} = setup(t, {
    action:'events.read', maxRequests:1, fields:['task'], approval:true,
    subscription:{epoch:crypto.randomUUID(),cursor:0,events:['task.created'],history:[]},
  });
  manage('resume',grantId);
  const read = stream => ({
    seq:stream.cursor+1,types:['task.created'],task:1,revision:1,at:99,origin:'human',
    attempts:0,next:0,firstFailure:null,status:'pending'
  });
  const next = {command:'next'};
  const event = JSON.parse(db.poll(identity,read,next,'fixture').body);
  const reopened = open();
  const ack = {command:'ack',event:event.id,attempt:event.attempt};
  assert.equal(reopened.poll(identity,read,ack,'fixture').status,'delivered');
  assert.throws(()=>reopened.poll(identity,read,next,'fixture'),/Notification limit/);
  assert.throws(()=>db.poll({...identity,project:'other'},read,next,'fixture'),/unavailable/);
  assert.equal(manage('inspect',grantId).subscription.history.length,1);
  tick(900);
  assert.throws(()=>db.poll(identity,read,ack,'fixture'),/expired/);
});

test('assigned owner alone decides a proposal across competing replies, expiry and lost access', t => {
  const {db,dir,identity,grantId,request,manage,tick} = setup(t, {approval:true});
  const assigned = {role:'owner',id:crypto.randomUUID()};
  const other = {role:'owner',id:crypto.randomUUID()};
  identity.issuer = assigned.id;
  manage('resume',grantId);
  const peer=connectionRuns(dir,'team',user=>user.role==='owner',()=>100);
  t.after(()=>peer.close());
  const {id}=db.submit(identity,request,0);
  assert.equal(peer.approvals(other,{}).entries.length,0);
  assert.equal(peer.approvals(assigned,{}).entries[0].id,id);
  for(const choice of ['reject','return'])
    assert.throws(()=>peer.advance(grantId,id,'cancel',other,null,{choice,reason:'No'}),/Assigned/);
  assert.throws(()=>peer.approveAndStart(grantId,id,other,'Yes'),/Assigned/);
  assert.throws(()=>peer.approveAndStart(grantId,id,{...assigned,role:'removed'},'Yes'),/unanswered/);
  assert.equal(peer.approveAndStart(grantId,id,assigned,'Checked').status,'running');
  assert.throws(()=>peer.advance(grantId,id,'cancel',assigned,null,{choice:'reject',reason:'Late'}),/unanswered/);
  assert.equal(db.decision(identity,id).decision.reason,'Checked');
  const second=db.submit(identity,{...request,key:'second'},0);
  tick(1000);
  assert.throws(()=>db.approveAndStart(grantId,second.id,assigned,'Expired'),/expired|unanswered|unavailable/i);
});

test('demo receipt after restart follows the saved media transaction and never records again', async t => {
  const { demoJobs } = await import('../connection-demo.js');
  const { teamRecordings } = await import('../team-recordings.js');
  const fields = { task: '1', revision: '5', scene: 'review', theme: 'light' };
  const { dir, db, open, manage, identity, request, grantId, tick } =
    setup(t, { action: 'demo.record', fields: Object.keys(fields) });
  manage('resume', grantId);
  const workspace = 'team';
  const actor = { id: crypto.randomUUID(), role: 'owner' };
  const video = Buffer.alloc(1024);
  video.write('ftyp', 4);
  const save = { workspace, task: 1, action: 'save', type: 'video/mp4', data: video.toString('base64') };
  for (const committed of [false, true]) {
    const input = { ...request, fields, key: String(committed) };
    const job = db.submit(identity, input, 0).id;
    db.advance(grantId, job, 'start');
    const media = teamRecordings(dir, workspace);
    try {
      if (committed) media.handle(actor, save, () => {}, job);
      else assert.throws(() => media.handle(actor, save, () => { throw Error('stale'); }, job), /stale/);
    } finally {
      media.close();
    }
    tick(101);
    const reopened = open();
    reopened.expire();
    const jobs = demoJobs(dir, { workspace }, reopened);
    const receipt = jobs.reconcile('owner', grantId, job);
    assert.equal(receipt.status, committed ? 'succeeded' : 'failed');
    assert.equal(receipt.result, committed ? 'VK-1@5' : 'No recording saved');
    assert.throws(() => jobs.reconcile('owner', grantId, job), /finish/);
    assert.equal(db.submit(identity, input, 0).id, job);
  }
});
