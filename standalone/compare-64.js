// Run only against an offline SQLite copy. Never follow the path in a manifest.
import { DatabaseSync } from 'node:sqlite';
import { lstatSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { openBundle, tables } from './migration-check.js';

class Difference extends Error {}

function compareTable(db, name, bundle, scope) {
  const { rows } = bundle.readTable(name);
  // Match the workspace selection in 6.4 SqlitePortabilityService.
  let where = '';
  if (scope !== undefined) {
    if (name === 'workspaces') where = ' WHERE id = ?';
    else if (name === 'users')
      where = ' WHERE id IN (SELECT user_id FROM workspace_memberships WHERE workspace_id = ?)';
    else if (db.prepare("SELECT 1 FROM pragma_table_info(?) WHERE name='workspace_id'").get(name))
      where = ' WHERE workspace_id = ?';
    else {
      if (rows.length) throw new Difference('Unexpected global records in ' + name);
      return;
    }
  }
  // Count duplicates independently of file order. Only the fixed table list
  // supplies SQL identifiers. No values or row digests leave this process.
  const query = db.prepare('SELECT * FROM "' + name + '"' + where);
  const fields = query.columns().map((c) => c.name);
  const mismatch = new Difference('Source mismatch in ' + name);
  const copies = new Map();
  for (const row of rows) {
    if (
      !row ||
      typeof row !== 'object' ||
      Array.isArray(row) ||
      Object.keys(row).length !== fields.length ||
      !fields.every((f) => Object.hasOwn(row, f))
    )
      throw mismatch;
    const key = JSON.stringify(fields.map((f) => row[f]));
    copies.set(key, (copies.get(key) ?? 0) + 1);
  }
  for (const row of query.iterate(...(where ? [scope] : []))) {
    const key = JSON.stringify(
      fields.map((f) =>
        row[f] instanceof Uint8Array ? { $binary: Buffer.from(row[f]).toString('base64') } : row[f]
      )
    );
    const count = copies.get(key);
    if (!count) throw mismatch;
    if (count === 1) copies.delete(key);
    else copies.set(key, count - 1);
  }
  if (copies.size) throw mismatch;
}

export function compareSource(file, full, ...scoped) {
  if (
    !lstatSync(file).isFile() ||
    ['-wal', '-shm', '-journal'].some((suffix) =>
      lstatSync(file + suffix, { throwIfNoEntry: false })
    )
  )
    throw new Difference('Use a closed, standalone SQLite copy without journal files.');
  const db = new DatabaseSync(pathToFileURL(file).href + '?immutable=1', { readOnly: true });
  try {
    if (
      db.prepare('PRAGMA integrity_check').get().integrity_check !== 'ok' ||
      db.prepare('PRAGMA foreign_key_check').get()
    )
      throw new Difference('Source integrity check failed.');
    const pending = new Set(
      db
        .prepare('SELECT id FROM workspaces')
        .all()
        .map((r) => r.id)
    );
    const source = openBundle(full);
    if (source.manifest.scope.type !== 'database')
      throw new Difference('Supply the database-wide export first.');
    for (const name of tables) compareTable(db, name, source);
    for (const dir of scoped) {
      const bundle = openBundle(dir);
      const { type, workspaceId } = bundle.manifest.scope;
      if (type !== 'workspace' || !pending.delete(workspaceId))
        throw new Difference('Unexpected or duplicate workspace export.');
      for (const name of tables) compareTable(db, name, bundle, workspaceId);
    }
    if (pending.size) throw new Difference('Missing workspace exports: ' + pending.size);
    const outsideExport = Object.create(null);
    for (const { name } of db
      .prepare(
        "SELECT name FROM pragma_table_list WHERE schema='main' AND type IN ('table','virtual') ORDER BY name"
      )
      .all()) {
      if (tables.includes(name) || name.startsWith('sqlite_')) continue;
      outsideExport[name] = db
        .prepare('SELECT count(*) AS n FROM "' + name.replaceAll('"', '""') + '"')
        .get().n;
    }
    return { workspaces: scoped.length, tablesPerExport: tables.length, outsideExport };
  } finally {
    db.close();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    if (process.argv.length < 5)
      throw new Difference(
        'Usage: node compare-64.js OFFLINE_SQLITE FULL_EXPORT WORKSPACE_EXPORT...'
      );
    console.log(JSON.stringify(compareSource(...process.argv.slice(2)), null, 2));
  } catch (error) {
    console.error(
      error instanceof Difference
        ? error.message
        : 'Cannot verify the offline database and exports. Check the 6.4 schema, manifests and files.'
    );
    process.exitCode = 1;
  }
}
