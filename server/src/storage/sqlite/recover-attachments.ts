import { createHash } from 'node:crypto';
import {
  closeSync,
  constants,
  copyFileSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';

function digest(path: string) {
  const hash = createHash('sha256');
  const chunk = Buffer.allocUnsafe(65536);
  const fd = openSync(path, 'r');
  try {
    let count;
    while ((count = readSync(fd, chunk, 0, chunk.length, null)) > 0) {
      hash.update(chunk.subarray(0, count));
    }
    return hash.digest('hex');
  } finally {
    closeSync(fd);
  }
}

// The operator supplies a stopped backup of tasks/. Never follow storage_path
// from an archived row or copy unreferenced files into the recovered store.
export function recoverAttachments(db: DatabaseSync, destination: string, taskBackup?: string) {
  const inventory = { copied: 0, withoutHistoricalDigest: 0 };
  const rows = db.prepare(`
    SELECT a.task_id, a.filename, a.size_bytes, a.sha256, t.storage_state
    FROM task_attachments a JOIN tasks t ON t.id=a.task_id
    WHERE a.deleted_at IS NULL
  `);
  for (const row of rows.iterate()) {
    if (!taskBackup)
      throw new Error('Supply the matching offline tasks directory for attachment recovery');
    const tree = row.storage_state === 'archived' ? 'archive-attachments' : 'attachments';
    const id = String(row.task_id);
    const file = String(row.filename);
    if (
      !/^[a-zA-Z0-9_-]+$/.test(id) ||
      !/^[a-zA-Z0-9._-]+$/.test(file) ||
      file === '.' ||
      file === '..'
    )
      throw new Error('Unsupported attachment path');
    const root = resolve(taskBackup);
    const folder = join(root, tree, id);
    for (const dir of [root, join(root, tree), folder]) {
      if (!lstatSync(dir).isDirectory()) throw new Error('Expected a regular attachment directory');
    }
    const source = join(folder, file);
    const metadata = lstatSync(source);
    if (!metadata.isFile() || metadata.size !== row.size_bytes)
      throw new Error('Invalid attachment file or size');
    const expected = digest(source);
    if (row.sha256 === null) inventory.withoutHistoricalDigest++;
    else if (expected !== row.sha256) throw new Error('Attachment digest mismatch');
    const target = join(destination, 'tasks', tree, id);
    mkdirSync(target, { recursive: true, mode: 0o700 });
    const copy = join(target, file);
    copyFileSync(source, copy, constants.COPYFILE_EXCL);
    if (digest(copy) !== expected) throw new Error('Attachment readback failed');
    inventory.copied++;
  }
  return inventory;
}
