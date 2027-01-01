// Stream one bounded row at a time. A team can store more video than fits in a JS string.
import {
  openSync,
  closeSync,
  readSync,
  writeFileSync,
  fsyncSync,
  existsSync,
  unlinkSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { openRecordings } from './team-recordings.js';
import { clipGuide } from './public/clip-guide.js';
import { z } from 'zod';
const prefix = '{"recordings":[\n';
const footer = 'null],\n';
const tables = ['clips', 'links', 'history'];
const id = z.string().regex(/^[a-f0-9]{64}$/);
const task = z.int().nonnegative();
const schema = z.discriminatedUnion('table', [
  z.strictObject({
    table: z.literal('clips'),
    id,
    type: z.enum(['video/mp4', 'video/webm']),
    video: z.base64().max(5592408),
  }),
  z.strictObject({ table: z.literal('links'), task, id, guide: z.string().nullable() }),
  z.strictObject({
    table: z.literal('history'),
    actor: z.uuid(),
    action: z.enum(['save', 'unlink']),
    task,
    id,
    at: z.int().nonnegative(),
  }),
]);
function check(ok) {
  if (!ok) throw Error('Invalid or incomplete recording backup.');
}
function* rows(db) {
  for (const table of tables) {
    for (const row of db.prepare('SELECT * FROM ' + table + ' ORDER BY rowid').iterate()) {
      if (table === 'clips') row.video = Buffer.from(row.video).toString('base64');
      yield { table, ...row };
    }
  }
}
function audit(db) {
  const clips = new Set(),
    links = new Set(),
    used = new Set(),
    hash = createHash('sha256');
  let bytes = 0,
    history = 0;
  return {
    add(row) {
      check(schema.safeParse(row).success);
      hash.update(JSON.stringify(row)).update('\n');
      if (row.table === 'clips') {
        const video = Buffer.from(row.video, 'base64');
        bytes += video.length;
        check(
          bytes <= 1073741824 &&
            video.length > 0 &&
            video.length <= 4194304 &&
            !clips.has(row.id) &&
            createHash('sha256').update(video).digest('hex') === row.id
        );
        clips.add(row.id);
        db?.prepare('INSERT INTO clips VALUES(?,?,?)').run(row.id, row.type, video);
      } else if (row.table === 'links') {
        const key = row.task + '/' + row.id;
        check(clips.has(row.id) && !links.has(key));
        links.add(key);
        used.add(row.id);
        if (row.guide !== null) clipGuide(JSON.parse(row.guide), row.id);
        db?.prepare('INSERT INTO links VALUES(?,?,?)').run(row.task, row.id, row.guide);
      } else {
        history++;
        db?.prepare('INSERT INTO history VALUES(?,?,?,?,?)').run(
          row.actor,
          row.action,
          row.task,
          row.id,
          row.at
        );
      }
    },
    finish() {
      check(used.size === clips.size);
      return { clips: clips.size, links: links.size, history, bytes, sha256: hash.digest('hex') };
    },
  };
}
export function saveRecordings(dir, file, payload, manifest) {
  const source = join(dir, 'recordings-' + payload.workspace + '.sqlite');
  if (!existsSync(source)) return;
  const db = new DatabaseSync(source, { readOnly: true });
  try {
    db.exec('BEGIN');
    check(db.prepare('PRAGMA quick_check').get().quick_check === 'ok');
    if (!tables.some((name) => db.prepare('SELECT 1 FROM ' + name + ' LIMIT 1').get())) return;
    const fd = openSync(file, 'wx', 0o600);
    let complete = false;
    try {
      const a = audit();
      writeFileSync(fd, prefix);
      for (const row of rows(db)) {
        a.add(row);
        writeFileSync(fd, JSON.stringify(row) + ',\n');
      }
      const meta = manifest(payload, a.finish());
      writeFileSync(fd, footer + JSON.stringify({ manifest: meta, payload }).slice(1));
      fsyncSync(fd);
      closeSync(fd);
      complete = true;
      const result = readRecordings(file);
      check(
        isDeepStrictEqual(result.bundle, { manifest: meta, payload }) &&
          isDeepStrictEqual(result.media, meta.recordings)
      );
      return meta;
    } catch (e) {
      if (!complete) closeSync(fd);
      unlinkSync(file);
      throw e;
    }
  } finally {
    db.close();
  }
}
function* lines(fd) {
  const block = Buffer.alloc(65536);
  let parts = [],
    n;
  while ((n = readSync(fd, block, 0, block.length, null))) {
    let start = 0;
    for (let i = 0; i < n; i++)
      if (block[i] === 10) {
        parts.push(block.subarray(start, i));
        yield Buffer.concat(parts).toString('utf8') + '\n';
        parts = [];
        start = i + 1;
      }
    if (start < n) parts.push(Buffer.from(block.subarray(start, n)));
  }
  if (parts.length) yield Buffer.concat(parts).toString('utf8');
}
export function readRecordings(file, db) {
  const fd = openSync(file, 'r');
  try {
    const head = Buffer.alloc(prefix.length);
    if (readSync(fd, head) !== head.length || head.toString() !== prefix) return;
    const a = audit(db);
    const stream = lines(fd);
    for (const line of stream) {
      if (line === footer) {
        const json = stream.next().value;
        check(json && stream.next().done);
        return { bundle: JSON.parse('{' + json), media: a.finish() };
      }
      check(line.endsWith(',\n'));
      a.add(JSON.parse(line.slice(0, -2)));
    }
    check(false);
  } finally {
    closeSync(fd);
  }
}
export function restoreRecordings(file, dir, payload, meta) {
  const db = openRecordings(dir, payload.workspace);
  try {
    db.exec('BEGIN IMMEDIATE');
    const result = readRecordings(file, db);
    check(
      isDeepStrictEqual(result?.media, meta.recordings) &&
        isDeepStrictEqual(result.bundle, { manifest: meta, payload })
    );
    db.exec('COMMIT');
  } finally {
    db.close();
  }
  const reopened = new DatabaseSync(join(dir, 'recordings-' + payload.workspace + '.sqlite'), {
    readOnly: true,
  });
  try {
    const a = audit();
    for (const row of rows(reopened)) a.add(row);
    check(isDeepStrictEqual(a.finish(), meta.recordings));
  } finally {
    reopened.close();
  }
}
