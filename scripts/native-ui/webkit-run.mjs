import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import path from 'node:path';
import { fileDigest, modes, packageDigest } from './contract.mjs';
import { schema, checkMatrix, inventory, movies } from './webkit-verify.mjs';
import { team } from './webkit-team.mjs';

const root = path.resolve(import.meta.dirname, '../..');
const app = path.resolve(process.argv[2]),
  out = path.resolve(process.argv[3]);
const run = (cmd, args) => execFileSync(cmd, args, { cwd: root, encoding: 'utf8' }).trim();
const git = (...args) => run('git', args);
const revision = () => git('rev-parse', 'HEAD');
const commit = revision();
const plist = (key) => run('plutil', ['-extract', key, 'raw', app + '/Contents/Info.plist']);
const version = plist('CFBundleShortVersionString');
const clean = () => {
  assert.equal(git('status', '--porcelain'), '', 'dirty checkout');
  assert.equal(commit, revision());
  assert.equal(commit, plist('VeritasSourceRevision'));
  run('codesign', [
    '--verify',
    '--strict',
    '-R',
    '=anchor apple generic and certificate leaf[subject.OU] = "RLBHD62MPW"',
    app,
  ]);
};
clean();
await mkdir(out);
const identity = {
  capture: crypto.randomUUID(),
  commit,
  version,
  schema,
  packageDigest: await packageDigest(app),
};
const entries = [];
process.chdir(path.join(root, 'standalone'));
for (const mode of modes) {
  console.log(mode.id);
  await mkdir(path.join(out, mode.id));
  async function capture(env = {}, resume = false) {
    const args = ['--rehearse-release'];
    if (mode.theme === 'dark') args.push('--dark');
    if (mode.id.endsWith('minimum')) args.push('--minimum');
    if (resume) args.push('--resume-rehearsal');
    const { stdout } = await promisify(execFile)(app + '/Contents/MacOS/VeritasMac', args, {
      env: { PATH: process.env.PATH, HOME: process.env.HOME, ...env },
      timeout: 90000,
      maxBuffer: 64 * 1024 * 1024,
    }).catch((e) => {
      throw Error(
        'WebKit run failed ' +
          e.code +
          ' ' +
          e.stdout
            ?.split('\n')
            .find((l) => l && !l.startsWith('{'))
            ?.slice(0, 120)
      );
    });
    const rows = stdout
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l));
    assert.deepEqual(rows.pop(), { done: true });
    for (const { image, state, ...data } of rows) {
      const id = mode.id + '/' + state;
      assert.match(state, /^[a-z-]+$/);
      const file = path.join(out, id + '.png');
      await writeFile(file, Buffer.from(image, 'base64'), { flag: 'wx' });
      entries.push({ capture: identity.capture, ...data, id, sha256: await fileDigest(file) });
    }
  }
  await capture();
  await capture({}, true);
  await team(capture);
}
const report = { ...identity, entries, completedAt: new Date().toISOString() };
checkMatrix(report, identity);
const native = path.join(out, 'native.json');

const media = { docs: await inventory(root) };
const frames = [
  'create-task',
  'board',
  'left-rail',
  'right-rail',
  'task-drawer',
  'task-expanded',
  'route-activity',
];
const input = path.join(out, 'frames.txt');
await writeFile(
  input,
  frames.map((name) => 'file light-normal/' + name + '.png\nduration 2\n').join('') +
    'file light-normal/route-activity.png\n'
);
for (const ext of movies) {
  const file = path.join(out, 'pagination.' + ext);
  const options =
    ext === 'gif'
      ? ['-vf', 'fps=2,scale=1020:-2:flags=lanczos,split[a][b];[a]palettegen[p];[b][p]paletteuse']
      : ['-vf', 'fps=12', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', '-movflags', '+faststart'];
  run('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'concat', '-i', input, ...options, file]);
  media[ext] = await fileDigest(file);
}
report.movies = Object.fromEntries(movies.map((ext) => [ext, media[ext]]));
await writeFile(native, JSON.stringify(report, null, 2));
media.native = await fileDigest(native);
clean();
assert.equal(identity.packageDigest, await packageDigest(app));
await writeFile(path.join(out, 'media.json'), JSON.stringify(media, null, 2));
