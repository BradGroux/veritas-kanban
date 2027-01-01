import { DatabaseSync } from 'node:sqlite';
import { statfsSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { clipGuide } from './public/clip-guide.js';

const base = { workspace: z.string(), task: z.int().nonnegative() };
const link = { ...base, id: z.string().regex(/^[a-f0-9]{64}$/) };
const request = z.discriminatedUnion('action', [
  z.strictObject({ ...base, action: z.literal('list') }),
  z.strictObject({
    ...base,
    action: z.literal('save'),
    type: z.enum(['video/mp4', 'video/webm']),
    data: z.base64().min(4).max(5592408),
    guide: z.unknown().optional(),
  }),
  z.strictObject({
    ...link,
    action: z.literal('link'),
    source: z.int().nonnegative(),
    start: z.number().nonnegative().optional(),
  }),
  z.strictObject({ ...link, action: z.enum(['play', 'seek', 'export', 'unlink']) }),
]);
function requireState(ok, message, status = 400) {
  if (!ok) throw Object.assign(Error(message), { status });
}
// This database belongs to one installation. It is never serialized with a board save.
export function teamRecordings(dir, workspace) {
  const db = openRecordings(dir, workspace);
  function available() {
    const disk = statfsSync(dir);
    return Math.max(
      0,
      Math.min(
        disk.bavail * disk.bsize - 16 * 1048576,
        1024 * 1048576 - db.prepare('SELECT coalesce(sum(length(video)),0) AS n FROM clips').get().n
      )
    );
  }
  function handle(user, input, verify, recordingJob) {
    const d = request.parse(input);
    const { task, action } = d;
    requireState(d.workspace === workspace, 'Unknown workspace.', 404);
    verify(task);
    if (action === 'list') {
      const items = db.prepare('SELECT id,guide FROM links WHERE task=? ORDER BY rowid').all(task);
      return {
        available: available(),
        items: items.map(({ id, guide }) => ({
          id,
          task,
          ...(guide ? { guide: JSON.parse(guide) } : {}),
        })),
      };
    }
    if (!['save', 'link', 'unlink'].includes(action)) {
      const row = db
        .prepare(
          'SELECT ' +
            (action === 'seek' ? 'type' : 'type,video') +
            ' FROM links JOIN clips USING(id) WHERE task=? AND id=?'
        )
        .get(task, d.id);
      requireState(row, 'Recording unavailable.', 404);
      return action === 'seek'
        ? { ok: true, type: row.type }
        : { type: row.type, data: Buffer.from(row.video).toString('base64') };
    }
    requireState(['owner', 'admin', 'member'].includes(user.role), 'You need edit access.', 403);
    if (action === 'link') verify(d.source);
    db.exec('BEGIN IMMEDIATE');
    try {
      let id = d.id;
      let changed = false;
      if (action === 'link') {
        const original = db
          .prepare('SELECT guide FROM links WHERE task=? AND id=?')
          .get(d.source, id);
        requireState(original, 'Recording unavailable.', 404);
        const material = original.guide ? JSON.parse(original.guide) : null;
        requireState(
          d.start === undefined || material?.steps.some((s) => s.time === d.start),
          'Choose a chapter.'
        );
        const guide = material
          ? JSON.stringify(clipGuide({ ...material, start: d.start }, id))
          : null;
        const prior = db.prepare('SELECT guide FROM links WHERE task=? AND id=?').get(task, id);
        requireState(
          !prior || prior.guide === guide,
          'This task already has a different link. Check the existing guide.',
          409
        );
        if (!prior) {
          db.prepare('INSERT INTO links VALUES(?,?,?)').run(task, id, guide);
          changed = true;
        }
      } else if (action === 'save') {
        const video = Buffer.from(d.data, 'base64');
        requireState(video.length <= 4194304, 'Choose a video up to 4 MiB.', 413);
        requireState(
          d.type === 'video/mp4'
            ? video.toString('ascii', 4, 8) === 'ftyp'
            : video.subarray(0, 4).toString('hex') === '1a45dfa3',
          'Choose an MP4 or WebM video.'
        );
        id = createHash('sha256').update(video).digest('hex');
        let guide = null;
        if (d.guide !== undefined) {
          try {
            guide = JSON.stringify(clipGuide(d.guide, id));
          } catch {
            requireState(false, 'Choose the matching guide.json.');
          }
        }
        if (!db.prepare('SELECT 1 FROM clips WHERE id=?').get(id)) {
          requireState(available() >= video.length, 'Free space on the server and try again.', 507);
          db.prepare('INSERT INTO clips VALUES(?,?,?)').run(id, d.type, video);
        }
        const prior = db.prepare('SELECT guide FROM links WHERE task=? AND id=?').get(task, id);
        requireState(
          !prior?.guide || !guide || guide === prior.guide,
          'This recording already has a different guide.',
          409
        );
        if (!prior || (!prior.guide && guide)) {
          db.prepare('INSERT OR REPLACE INTO links VALUES(?,?,?)').run(task, id, guide);
          changed = true;
        }
      } else {
        changed = !!db.prepare('DELETE FROM links WHERE task=? AND id=?').run(task, id).changes;
        if (changed)
          db.prepare(
            'DELETE FROM clips WHERE id=? AND NOT EXISTS (SELECT 1 FROM links WHERE id=?)'
          ).run(id, id);
      }
      if (changed)
        db.prepare('INSERT INTO history VALUES(?,?,?,?,?)').run(
          user.id,
          action === 'link' ? 'save' : action,
          task,
          id,
          Date.now()
        );
      if (recordingJob && action === 'save')
        db.prepare('INSERT INTO recording_jobs(job,task,id) VALUES(?,?,?)').run(recordingJob, task, id);
      db.exec('COMMIT');
      return { id, task };
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  const recorded = job => db.prepare('SELECT task,id FROM recording_jobs WHERE job=?').get(job);
  return { handle, recorded, close: () => db.close() };
}

export function openRecordings(dir, workspace) {
  const db = new DatabaseSync(join(dir, 'recordings-' + workspace + '.sqlite'));
  db.exec(`
 CREATE TABLE IF NOT EXISTS clips(id TEXT PRIMARY KEY,type TEXT NOT NULL,video BLOB NOT NULL);
 CREATE TABLE IF NOT EXISTS links(task INTEGER,id TEXT REFERENCES clips(id),guide TEXT,PRIMARY KEY(task,id));
 CREATE INDEX IF NOT EXISTS by_video ON links(id);
 CREATE TABLE IF NOT EXISTS recording_jobs(job TEXT PRIMARY KEY,task INTEGER,id TEXT);
 CREATE TABLE IF NOT EXISTS history(actor TEXT,action TEXT,task INTEGER,id TEXT,at INTEGER);
 `);
  return db;
}
