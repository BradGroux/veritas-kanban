import assert from 'node:assert/strict';
import { spawn, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { start, credentials } from '../../standalone/test/support.js';
import { storage } from '../../standalone/store.js';
import { inspect } from './inspect-signed.mjs';
import { seedLaunch } from './launch-fixture.mjs';

const [channel, path, dest] = process.argv.slice(2);
assert.ok(['debug', 'direct', 'testflight'].includes(channel) && path && dest);
const app = resolve(path);
const out = resolve(dest);
mkdirSync(out, { mode: 0o700 });
process.chdir(fileURLToPath(new URL('../../standalone/', import.meta.url)));
const revision = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
if (channel !== 'debug') {
  assert.equal(inspect(app, channel === 'testflight').commit, revision);
  assert.equal(execFileSync('git', ['status', '--porcelain']).length, 0);
}
const pages = [
  'board',
  'engineering',
  'review',
  'skills',
  'dashboard',
  'calendar',
  'library',
  'list',
  'progress',
  'time',
];
const server = await start();
try {
  const db = storage(server.dir);
  try {
    const token = await seedLaunch(db, credentials);
    const proc = spawn(
      app + '/Contents/MacOS/VeritasMac',
      ['--rehearse-release', '--store-gallery'],
      {
        env: {
          PATH: process.env.PATH,
          HOME: process.env.HOME,
          VK_REHEARSAL_PORT: new URL(server.url).port,
          VK_REHEARSAL_SESSION: token,
        },
        stdio: ['ignore', 'pipe', 'inherit'],
        timeout: 90000,
      }
    );
    const closed = once(proc, 'close');
    const images = [];
    let finished = false;
    try {
      for await (const line of createInterface({ input: proc.stdout })) {
        if (!line.startsWith('{')) throw Error(line);
        const row = JSON.parse(line);
        if (row.done) {
          finished = true;
          continue;
        }
        assert.equal(row.state, pages[images.length]);
        assert.ok(Number.isSafeInteger(row.window) && row.window > 0);
        const name = String(images.length + 1).padStart(2, '0') + '-' + row.state + '.png';
        const file = resolve(out, name);
        execFileSync('/usr/sbin/screencapture', ['-x', '-o', '-l', String(row.window), file]);
        const data = readFileSync(file);
        assert.deepEqual([data.readUInt32BE(16), data.readUInt32BE(20)], [2880, 1800]);
        // Inspect the content below the title bar. A valid window can still have an empty WebKit surface.
        const gray = execFileSync('ffmpeg', [
          '-v',
          'error',
          '-i',
          file,
          '-vf',
          'crop=iw:ih-140:0:140,scale=200:-1',
          '-pix_fmt',
          'gray',
          '-f',
          'rawvideo',
          '-',
        ]);
        assert.ok(Math.max(...gray) - Math.min(...gray) > 60, 'Blank capture ' + name);
        const sha256 = createHash('sha256').update(data).digest('hex');
        assert.ok(!images.some((item) => item.sha256 === sha256), 'Duplicate capture ' + name);
        assert.equal(row.dark, images.length >= 6, 'Unexpected board appearance');
        assert.ok(['light', 'dark'].includes(row.nativeAppearance), 'Unknown native appearance');
        images.push({ name, sha256, boardAppearance: row.dark ? 'dark' : 'light',
          nativeAppearance: row.nativeAppearance });
        console.log(name);
      }
      assert.deepEqual(await closed, [0, null]);
      assert.ok(finished && images.length === pages.length);
      writeFileSync(
        resolve(out, 'gallery.json'),
        JSON.stringify({ channel, revision, images }, null, 2)
      );
    } finally {
      if (proc.exitCode === null) proc.kill();
    }
  } finally {
    db.close();
  }
} finally {
  await server.close();
}
