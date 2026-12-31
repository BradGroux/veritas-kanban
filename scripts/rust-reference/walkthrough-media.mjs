// Prepare private review copies. This never modifies a published asset.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { verifyPilot } from '../../standalone/test/pilot.js';

const root = fileURLToPath(new URL('../../', import.meta.url));
const clips = [
  'first-task',
  'offline-pricing',
  'skills',
  'phone',
  'submit-review',
  'approval',
  'version-history',
  'request-changes',
  'resubmit',
  'accept-revision',
  'decisions',
];
const hash = async (path) => {
  assert.ok((await lstat(path)).isFile(), 'Expected a regular file');
  return createHash('sha256')
    .update(await readFile(path))
    .digest('hex');
};
const run = (command, args) =>
  execFileSync(command, args, {
    timeout: 120000,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
const ffmpeg = (...args) => run('ffmpeg', ['-nostdin', '-v', 'error', '-xerror', '-n', ...args]);
const json = async (file) => JSON.parse(await readFile(file, 'utf8'));

async function render(name, folder, out, expected) {
  const github = name === 'github-review';
  const files = (await readdir(folder)).filter((f) => !github || f.endsWith('.png')).sort();
  assert.ok(files.length >= 2, name + ' has no interaction');
  if (github) assert.equal(files.length, 18);
  const frames = [];
  for (const [i, file] of files.entries()) {
    const next = github ? String(i + 1).padStart(2, '0') : String(i).padStart(5, '0');
    assert.equal(file, next + '.png', name + ' has a gap');
    frames.push({ name: file, sha256: await hash(join(folder, file)) });
  }
  if (github) assert.deepEqual(frames, expected);
  assert.ok(new Set(frames.map((f) => f.sha256)).size > 1, name + ' has a static frame sequence');
  const input = join(folder, github ? '%02d.png' : '%05d.png');
  const mp4 = join(out, name + '.mp4');
  ffmpeg(
    '-framerate',
    github ? '1/3' : '8',
    '-start_number',
    github ? '1' : '0',
    '-i',
    input,
    '-an',
    '-vf',
    'pad=ceil(iw/2)*2:ceil(ih/2)*2',
    '-pix_fmt',
    'yuv420p',
    '-threads',
    '2',
    '-c:v',
    'libx264',
    '-crf',
    '16',
    '-movflags',
    '+faststart',
    mp4
  );
  const streams = JSON.parse(
    run('ffprobe', [
      '-v',
      'error',
      '-count_frames',
      '-show_entries',
      'stream=codec_type,width,height,nb_read_frames,duration',
      '-of',
      'json',
      mp4,
    ])
  ).streams;
  assert.equal(streams.length, 1);
  assert.equal(streams[0].codec_type, 'video');
  assert.equal(Number(streams[0].nb_read_frames), frames.length);
  const outputs = { [name + '.mp4']: await hash(mp4) };
  if (github || clips.indexOf(name) < 4) {
    const gif = join(out, name + '.gif');
    ffmpeg(
      '-i',
      mp4,
      '-filter_complex',
      '[0:v]split[x][y];[x]palettegen=stats_mode=diff[p];[y][p]paletteuse=dither=bayer:diff_mode=rectangle',
      '-loop',
      '0',
      '-final_delay',
      github ? '300' : '13',
      gif
    );
    ffmpeg('-i', gif, '-f', 'null', '-');
    outputs[name + '.gif'] = await hash(gif);
  }
  for (const frame of frames) assert.equal(await hash(join(folder, frame.name)), frame.sha256);
  return { name, frames, stream: streams[0], outputs };
}

async function prepare() {
  const [binary, dir] = process.argv.slice(2);
  assert.ok(
    binary && isAbsolute(binary) && dir && isAbsolute(dir),
    'Supply absolute paths to vk and the private capture directory'
  );
  const source = await realpath(dir);
  assert.ok(
    relative(root, source).startsWith('../'),
    'Use a private directory outside the checkout'
  );
  const out = join(source, 'review');
  process.env.VERITAS_TEST_NATIVE = binary;
  process.chdir(join(root, 'standalone'));
  const pilot = await verifyPilot(join(source, 'screens'));
  const github = await json(join(source, 'github', 'capture.json'));
  assert.equal(github.source.engine, 'native');
  assert.equal(github.source.executable, await hash(binary));
  assert.equal(github.source.script, await hash('test/github-journey.test.js'));
  assert.equal(github.source.support, await hash('test/support.js'));
  const walk = await json(join(source, 'screens', 'walkthrough.json'));
  assert.equal(walk.chrome, github.browser);
  const paths = await readdir(join(source, 'clips'));
  assert.deepEqual(paths.sort(), [...clips, 'skill-detail.png', 'phone-task.png'].sort());
  await mkdir(out, { mode: 0o700 });
  const movies = [];
  for (const name of [...clips, 'github-review']) {
    const folder = name === 'github-review' ? join(source, 'github') : join(source, 'clips', name);
    assert.equal(await realpath(folder), folder);
    movies.push(await render(name, folder, out, github.frames));
  }
  const stills = {};
  for (const name of ['skill-detail.png', 'phone-task.png']) {
    const path = join(source, 'clips', name);
    stills[name] = await hash(path);
    ffmpeg('-i', path, '-f', 'null', '-');
  }
  const manifest = {
    release: 'HOLD',
    visualReview: 'pending',
    captions: 'pending',
    pilot,
    github: github.source,
    browser: github.browser,
    walkthrough: await hash(join(source, 'screens', 'walkthrough.json')),
    stills,
    movies,
  };
  await writeFile(join(out, 'manifest.json'), JSON.stringify(manifest, null, 2), {
    flag: 'wx',
    mode: 0o600,
  });
  console.log(
    movies.length +
      ' private videos, ' +
      movies.reduce((n, m) => n + m.frames.length, 0) +
      ' source frames. Release remains on hold.'
  );
}
await prepare();
