// A checkpoint references only frames from fully verified steps. No credentials,
// browser state, typed values or plan files are needed to rebuild the movie.
import { readRegular } from './regular-file.js';
import { mkdir, mkdtemp, readFile, readdir, rename, rm, lstat, writeFile } from 'node:fs/promises';
import { join, basename } from 'node:path';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { encode } from './demo-media.js';
const idPattern = /^take-[a-zA-Z0-9]{6}$/;
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const metadata = z.strictObject({
  version: z.literal(1),
  source: z.strictObject({
    edition: z.string().regex(/^[a-f0-9]{64}$/),
    revision: z.string().regex(/^[a-f0-9]{64}$/),
    viewport: z.string().regex(/^\d+ × \d+ × (light|dark)$/),
  }).optional(),
  total: z.int().min(1).max(100),
  frames: z.array(z.number().nonnegative()).min(1).max(30000),
  end: z.number().positive(),
  hashes: z.array(z.string().regex(/^[a-f0-9]{64}$/)).max(30000),
  chapters: z
    .array(z.strictObject({ caption: z.string().max(1000), time: z.number().nonnegative() }))
    .min(1)
    .max(100),
});
async function privateFolder(path) {
  const stat = await lstat(path);
  if (
    !stat.isDirectory() ||
    (process.getuid && (stat.uid !== process.getuid() || stat.mode & 0o077))
  )
    throw Error('Use a private recovery folder.');
}
export function recoveryShelf(root, parent) {
  const folder = async (id) => {
    if (!idPattern.test(id)) throw Error('Choose a recovery copy.');
    await privateFolder(root);
    const path = join(root, id);
    await privateFolder(path);
    return path;
  };
  async function load(id) {
    const path = await folder(id);
    const m = metadata.parse(JSON.parse(await readFile(join(path, 'checkpoint.json'), 'utf8')));
    if (
      m.frames.length !== m.hashes.length ||
      m.chapters.length > m.total ||
      m.end < m.frames.at(-1) ||
      m.end - m.frames[0] > 86400000 ||
      m.frames.some((v, i) => i && v < m.frames[i - 1]) ||
      m.chapters.some((c, i) => i && c.time <= m.chapters[i - 1].time)
    )
      throw Error('Invalid checkpoint.');
    return m;
  }
  async function list() {
    let rows;
    try {
      await privateFolder(root);
      rows = await readdir(root);
    } catch (e) {
      if (e.code === 'ENOENT') return [];
      throw e;
    }
    const items = [];
    for (const id of rows.filter((name) => idPattern.test(name))) {
      try {
        const path = await folder(id);
        const pid = Number(await readFile(join(path, 'owner'), 'utf8').catch(() => 0));
        if (Number.isSafeInteger(pid) && pid > 0) {
          try {
            process.kill(pid, 0);
            continue;
          } catch (e) {
            if (e.code !== 'ESRCH') continue;
          }
        }
        const { chapters, total } = await load(id);
        items.push({
          id,
          steps: chapters.length,
          total,
          date: (await lstat(join(path, 'checkpoint.json'))).mtimeMs,
        });
      } catch {
        items.push({ id, steps: 0 });
      }
    }
    return items;
  }
  async function begin(identity) {
    await mkdir(root, { recursive: true, mode: 0o700 });
    await privateFolder(root);
    const dir = await mkdtemp(join(root, 'take-'));
    await writeFile(join(dir, 'owner'), String(process.pid), { mode: 0o600 });
    let count = 0;
    return {
      dir,
      id: basename(dir),
      async checkpoint(frames, hashes, chapters, total) {
        const m = {
          version: 1,
          source: identity && {
            edition: identity.edition,
            revision: identity.revision,
            viewport: identity.viewport,
          },
          total,
          frames,
          hashes,
          end: performance.now(),
          chapters: chapters.map(({ caption, time }) => ({ caption, time })),
        };
        const part = join(dir, 'pending');
        await writeFile(part, JSON.stringify(m), { mode: 0o600, flush: true });
        await rename(part, join(dir, 'checkpoint.json'));
        count = frames.length;
      },
      async finish() {
        if (!count) return rm(dir, { recursive: true, force: true });
        for (const f of await readdir(dir)) {
          if (
            f === 'owner' ||
            f === 'checkpoint.json' ||
            (/^\d+\.jpg$/.test(f) && Number.parseInt(f) < count)
          )
            continue;
          await rm(join(dir, f), { force: true });
        }
        await rm(join(dir, 'owner'), { force: true });
      },
    };
  }
  async function claim(id) {
    const path = await folder(id);
    const owner = join(path, 'owner');
    const pid = Number(
      await readFile(owner, 'utf8').catch((e) => {
        if (e.code !== 'ENOENT') throw e;
        return 0;
      })
    );
    if (pid) {
      try {
        process.kill(pid, 0);
        throw Error('This recording is in use.');
      } catch (e) {
        if (e.code !== 'ESRCH') throw e;
      }
      await rm(owner);
    }
    await writeFile(owner, String(process.pid), { flag: 'wx', mode: 0o600 });
    return path;
  }
  async function discard(id) {
    const path = await claim(id);
    try {
      await rm(path, { recursive: true, force: true });
    } finally {
      await rm(join(path, 'owner'), { force: true });
    }
  }
  async function recover(id, signal) {
    const path = await claim(id);
    let out,
      scratch,
      complete = false;
    try {
      const m = await load(id);
      scratch = await mkdtemp(join(path, 'encode-'));
      for (const [i, hash] of m.hashes.entries()) {
        signal?.throwIfAborted();
        const file = join(path, i + '.jpg');
        const bytes = await readRegular(file).catch(() => null);
        if (!bytes || digest(bytes) !== hash)
          throw Error('A saved frame changed. Keep the original plan and rehearse again.');
        await writeFile(join(scratch, i + '.jpg'), bytes);
      }
      const media = await encode(scratch, m.frames, m.chapters, signal, m.end);
      signal?.throwIfAborted();
      out = await mkdtemp(join(parent, '.veritas-recovering-'));
      const destination = join(parent, 'recovered-draft-' + out.slice(-6));
      for (const [name, body] of [
        ['draft.mp4', media.video],
        ['steps.txt', media.walkthrough],
        ['captions.vtt', media.captions],
        [
          'README.txt',
          'Recovered draft. ' +
            m.chapters.length +
            ' of ' +
            m.total +
            ' steps. Rehearse again before recording a complete take.' +
            (m.source ? '\nApp fingerprint ' + m.source.revision + '\nPlan edition ' +
              m.source.edition + '\nScreen ' + m.source.viewport : ''),
        ],
      ]) {
        signal?.throwIfAborted();
        await writeFile(join(out, name), body, { mode: 0o600, flush: true });
      }
      signal?.throwIfAborted();
      await rename(out, destination);
      out = destination;
      complete = true;
    } catch (e) {
      if (out) await rm(out, { recursive: true, force: true });
      throw e;
    } finally {
      try {
        if (complete) await rm(path, { recursive: true, force: true });
        else if (scratch) await rm(scratch, { recursive: true, force: true });
      } finally {
        await rm(join(path, 'owner'), { force: true });
      }
    }
    return out;
  }
  return { begin, list, discard, recover };
}
