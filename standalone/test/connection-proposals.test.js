import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { openProposals, previewChange } from '../connection-proposals.js';
test('compare both sides and apply only once with current permission', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const scope = {
    workspace: 'team',
    connection: 'tracker',
    project: 'launch',
    direction: 'import',
  };
  const record = (version, title) => ({ id: 'order', version, fields: { title } });
  const data = {
    ...scope,
    base: record('1', 'Old'),
    current: record('2', 'Local'),
    incoming: record('3', 'Other'),
  };
  const access = { ...scope, expires: Date.now() + 60000, read: true, paused: false };
  let current = data.current,
    source = data.incoming;
  db.exec('CREATE TABLE updates(id TEXT PRIMARY KEY)');
  const open = () =>
    openProposals(
      db,
      'team',
      () => access,
      () => current,
      (db, p) => {
        db.prepare('INSERT INTO updates VALUES(?)').run(p.key);
        return 'ok';
      },
      () => source
    );
  const { preview, decide } = open();
  assert.throws(() => preview({ ...data, workspace: 'another' }));
  const p = preview(data);
  assert.equal(p.status, 'conflict');
  assert.deepEqual(
    p.changes.map((c) => [c.before, c.local, c.proposed]),
    [['Old', 'Local', 'Other']]
  );
  assert.throws(() => decide(p.key, 'accept'));
  access.write = true;
  access.human = true;
  current = record('4', 'Newer');
  assert.throws(() => decide(p.key, 'accept'), /changed/);
  current = data.current;
  access.paused = true;
  assert.throws(() => decide(p.key, 'accept'));
  access.paused = false;
  assert.throws(() => decide(p.key, 'standing'), /person/);
  const done = decide(p.key, 'accept');
  assert.deepEqual(open().decide(p.key, 'accept'), done);
  assert.equal(db.prepare('SELECT count(*) AS n FROM updates').get().n, 1);
  const create = preview({ ...data, current: null, base: null });
  assert.equal(create.status, 'create');
  decide(create.key, 'cancel');
  assert.equal(decide(create.key, 'accept').state, 'cancelled');
  assert.equal(previewChange({ ...data, incoming: data.base }).status, 'skip');
  assert.equal(previewChange({ ...data, direction: 'export' }).source, 'team');
  access.grant = { id: 'one', expires: access.expires, action: 'label.update', limit: 1 };
  current = data.base;
  const change = (fields) => {
    source = { id: 'order', version: '4', fields };
    return preview({ ...data, current, incoming: source });
  };
  assert.throws(() => decide(change({ owner: 'other' }).key, 'standing'), /person/);
  assert.throws(() => decide(change({ approval: 'approved' }).key, 'accept'), /human/);
  const edit = change({ label: 'launch' });
  assert.equal(decide(edit.key, 'standing').state, 'applied');
  assert.throws(() => open().decide(change({ label: 'test' }).key, 'standing'), /limit/);
  access.expires = 1;
  assert.throws(() => preview(data));
});

test('reconnect preserves competing changes and failed commits do not spend consent', (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const scope = { workspace: 'team', project: 'shop', connection: 'orders', direction: 'export' };
  const expires = Date.now() + 60000;
  const rights = {
    ...scope,
    read: true,
    write: true,
    paused: false,
    human: true,
    expires,
    grant: { id: 'saved', limit: 1, action: 'label.update', expires },
  };
  const record = (version, label) => ({ id: '1', version, fields: { label } });
  const base = record('1', 'planned');
  let source = record('2', 'ready'),
    fail = true;
  db.exec('CREATE TABLE outbox (id TEXT PRIMARY KEY)');
  const open = () =>
    openProposals(
      db,
      'team',
      () => rights,
      () => base,
      (tx, item) => {
        tx.prepare('INSERT INTO outbox VALUES (?)').run(item.key);
        if (fail) throw Error('Offline');
        return 'queued';
      },
      () => source
    );
  const input = { ...scope, base, current: base };
  const a = open().preview({ ...input, incoming: source });
  source = record('3', 'delayed');
  const b = open().preview({ ...input, incoming: source });
  rights.paused = true;
  assert.throws(() => open().pending(scope), /permissions/);
  assert.throws(() => open().decide(b.key, 'standing'), /permissions/);
  rights.paused = false;
  const first = open().pending(scope, '', 1);
  assert.deepEqual(
    [...first, ...open().pending(scope, first[0].key)].map((p) => p.key),
    [a.key, b.key]
  );
  assert.throws(() => open().pending({ ...scope, project: 'elsewhere' }), /permissions/);
  assert.throws(() => open().decide(a.key, 'accept'), /Source changed/);
  assert.throws(() => open().decide(b.key, 'standing'), /Offline/);
  assert.equal(db.prepare('SELECT count(*) n FROM outbox').get().n, 0);
  fail = false;
  const receipt = open().decide(b.key, 'standing');
  assert.deepEqual(open().decide(b.key, 'standing'), receipt);
  assert.equal(db.prepare('SELECT count(*) n FROM outbox').get().n, 1);
  assert.deepEqual(open().pending(scope), [a]);
  rights.write = false;
  assert.throws(() => open().decide(a.key, 'cancel'), /permissions/);
  rights.write = true;
  assert.equal(open().decide(a.key, 'cancel').state, 'cancelled');
  assert.deepEqual(open().pending(scope), []);
});

test('pending pages keep newly arrived changes after a decision and reject a different scope', t=>{
  const db=new DatabaseSync(':memory:');
  t.after(()=>db.close());
  const scope={workspace:'team',project:'launch',connection:'tracker',direction:'import'};
  const open=()=>openProposals(db,'team',p=>({
    ...scope,project:p.project,paused:false,human:true,read:true,write:true,expires:Date.now()+10000
  }));
  const input=version=>({...scope,current:null,base:null,incoming:{id:'item',version:String(version),fields:{title:'Launch'}}});
  const requests=Array.from({length:6},(_,i)=>input(i))
    .sort((a,b)=>previewChange(b).key.localeCompare(previewChange(a).key));
  const first=open().preview(requests[0]);
  assert.deepEqual(open().pending(scope,'',1),[first]);
  open().decide(first.key,'cancel');
  const rest=requests.slice(1).map(request=>open().preview(request));
  const page=open().pending(scope,first.key,2);
  assert.deepEqual([...page,...open().pending(scope,page.at(-1).key)],rest);
  assert.throws(()=>open().pending({...scope,project:'other'},first.key),/Refresh/);
});
