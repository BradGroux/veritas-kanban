import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import {
  cpSync, linkSync, mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';

test('offline 6.4 rollback checks sidecars, attachments and file independence privately', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'vk-restore-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, 'source');
  const copy = join(root, 'copy');
  mkdirSync(join(source, 'archive'), { recursive: true });
  const db = new DatabaseSync(join(source, 'board.sqlite'));
  db.exec("CREATE TABLE history(value); INSERT INTO history VALUES('private-record')");
  db.close();
  const attachment = 'archive/private-attachment';
  writeFileSync(join(source, attachment), 'original');
  writeFileSync(join(source, 'private-config'), 'private-record');
  cpSync(source, copy, { recursive: true });
  function check(pass, target = copy) {
    const result = spawnSync(process.execPath, [
      join(import.meta.dirname, 'compare-64-restore.mjs'), source, target,
    ], { encoding: 'utf8' });
    assert.doesNotMatch(result.stdout + result.stderr, /private-|original|vk-restore-/);
    assert.equal(result.status, pass ? 0 : 1);
    if (pass) assert.deepEqual(JSON.parse(result.stdout), { matchedFiles: 3 });
    else assert.equal(result.stdout, '');
  }
  check(true);
  check(false, source);
  check(false, join(source, 'archive'));
  writeFileSync(join(copy, 'board.sqlite-wal'), 'extra');
  check(false);
  rmSync(join(copy, 'board.sqlite-wal'));
  const path = join(copy, attachment);
  writeFileSync(path, 'modified');
  check(false);
  writeFileSync(path, 'original');
  renameSync(path, path + '.renamed');
  check(false);
  rmSync(path + '.renamed');
  check(false);
  symlinkSync(join(source, attachment), path);
  check(false);
  rmSync(path);
  linkSync(join(source, attachment), path);
  check(false);
});
