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
  let current = data.current;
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
      }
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
  const change = (fields) =>
    preview({ ...data, current, incoming: { id: 'order', version: '4', fields } });
  assert.throws(() => decide(change({ owner: 'other' }).key, 'standing'), /person/);
  assert.throws(() => decide(change({ approval: 'approved' }).key, 'accept'), /human/);
  const edit = change({ label: 'launch' });
  assert.equal(decide(edit.key, 'standing').state, 'applied');
  assert.throws(() => open().decide(change({ label: 'test' }).key, 'standing'), /limit/);
  access.expires = 1;
  assert.throws(() => preview(data));
});
