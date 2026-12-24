import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { spawnSync } from 'node:child_process';
import { compareSource } from '../compare-64.js';
import { tables } from '../migration-check.js';

test('Compare every 6.4 export row with a closed source across multiple workspaces', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'compare 64-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const file = join(root, 'snapshot.sqlite');
  const db = new DatabaseSync(file);
  const global = [
    'app_config_documents',
    'managed_list_items',
    'task_templates',
    'prompt_templates',
    'prompt_versions',
    'prompt_usage',
  ];
  db.exec(`
    CREATE TABLE workspaces(id TEXT);
    INSERT INTO workspaces VALUES ('one'), ('two');
    CREATE TABLE users(id TEXT);
    INSERT INTO users VALUES ('alice'), ('bob'), ('unassigned');
    CREATE TABLE workspace_memberships(user_id TEXT,workspace_id TEXT,status TEXT);
    INSERT INTO workspace_memberships VALUES ('alice','one','disabled'), ('bob','two','active');
    CREATE TABLE device_sessions(id TEXT);
    INSERT INTO device_sessions VALUES ('private-session');
  `);
  for (const name of tables.slice(3)) {
    if (global.includes(name))
      db.exec(`CREATE TABLE ${name}(v TEXT); INSERT INTO ${name} VALUES ('private-global');`);
    else
      db.exec(`CREATE TABLE ${name}(workspace_id TEXT, v BLOB);
      INSERT INTO ${name} VALUES ('one', X'010203'), ('one', X'010203'), ('two', NULL);`);
  }
  const full = join(root, 'full');
  const scopes = ['one', 'two'].map((id) => join(root, id));
  const save = (path, data) => writeFileSync(path, JSON.stringify(data));
  for (const dir of [full, ...scopes]) {
    const id = ['one', 'two'][scopes.indexOf(dir)];
    const scope = id ? { type: 'workspace', workspaceId: id } : { type: 'database' };
    const counts = {};
    mkdirSync(join(dir, 'data/sqlite'), { recursive: true });
    for (const name of tables) {
      const items = db
        .prepare('SELECT * FROM ' + name)
        .all()
        .reverse()
        .filter(
          (row) =>
            !id ||
            (name === 'users'
              ? row.id === (id === 'one' ? 'alice' : 'bob')
              : name === 'workspaces'
                ? row.id === id
                : row.workspace_id === id)
        );
      for (const row of items) if (row.v instanceof Uint8Array) row.v = { $binary: 'AQID' };
      save(join(dir, 'data/sqlite', name + '.json'), items);
      counts[name] = items.length;
    }
    save(join(dir, 'manifest.json'), { formatVersion: 3, scope, tables: counts });
  }
  db.close();
  const original = readFileSync(file);
  const check = (...dirs) =>
    spawnSync(
      process.execPath,
      [join(import.meta.dirname, '../compare-64.js'), file, full, ...dirs],
      { encoding: 'utf8' }
    );
  const ok = check(...scopes);
  assert.equal(ok.status, 0, ok.stderr);
  assert.doesNotMatch(ok.stdout, /private|alice|bob|AQID/);
  const result = JSON.parse(ok.stdout);
  assert.equal(result.workspaces, 2);
  assert.equal(result.tablesPerExport, 40);
  assert.equal(result.outsideExport.device_sessions, 1);
  assert.equal(check(scopes[0]).status, 1);
  assert.equal(check(scopes[0], scopes[0]).status, 1);
  // Replace a value in every nonempty table without changing its row count.
  let mutations = 0;
  for (const dir of [full, ...scopes]) {
    for (const name of tables) {
      const path = join(dir, 'data/sqlite', name + '.json');
      const rows = JSON.parse(readFileSync(path));
      if (!rows.length) continue;
      const changed = structuredClone(rows);
      changed[0][Object.keys(changed[0]).at(-1)] = 'private-replacement';
      save(path, changed);
      assert.throws(() => compareSource(file, full, ...scopes), {
        message: 'Source mismatch in ' + name,
      });
      if (name === 'tasks') {
        const mismatch = check(...scopes);
        assert.equal(mismatch.status, 1);
        assert.match(mismatch.stderr, /tasks/);
        assert.doesNotMatch(mismatch.stderr, /private|alice|bob|AQID/);
      }
      save(path, rows);
      mutations++;
    }
  }
  assert.equal(mutations, 108);
  assert.deepEqual(readFileSync(file), original);
  assert.equal(readdirSync(root).filter((n) => n.startsWith('snapshot')).length, 1);
  for (const suffix of ['-wal', '-shm', '-journal']) {
    writeFileSync(file + suffix, '');
    assert.equal(check(...scopes).status, 1);
    rmSync(file + suffix);
  }
});
