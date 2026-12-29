import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { lstat, readFile, realpath } from 'node:fs/promises';
import path from 'node:path';
import { fileDigest, modes, packageDigest, requiredEntries, seededCases } from './contract.mjs';

export const schema = 'veritas-webkit/1';
export const movies = ['mp4', 'gif'];
export function checkMatrix(report, expected, now = Date.now()) {
  for (const key of ['schema', 'version', 'commit', 'packageDigest'])
    assert.equal(report[key], expected[key], key);
  assert.equal(report.schema, schema);
  const age = now - Date.parse(report.completedAt);
  assert.ok(age >= 0 && age < 86400000, 'stale capture');
  assert.deepEqual(
    report.entries.map((e) => e.id).sort(),
    [...requiredEntries].sort(),
    'missing or duplicate scenario'
  );
  assert.ok(report.capture);
  assert.equal(
    new Set(report.entries.map((e) => e.sha256)).size,
    requiredEntries.length,
    'repeated screenshot'
  );
  for (const row of report.entries) {
    assert.equal(row.capture, report.capture, 'mixed sessions');
    const [id, state] = row.id.split('/');
    const mode = modes.find((m) => m.id === id);
    assert.equal(row.w, mode.width);
    assert.equal(row.h, mode.height);
    assert.equal(row.dark, mode.theme === 'dark');
    assert.ok(row.heading?.trim(), 'missing heading');
    assert.match(row.sha256, /^[a-f0-9]{64}$/);
    if (state === 'route-activity')
      assert.deepEqual(
        row.seeds.toSorted(),
        seededCases.map(([name]) => name).sort(),
        'seeded failures'
      );
  }
}
async function regular(root, name) {
  const file = path.resolve(root, name);
  assert.ok(
    file.startsWith(root + path.sep) &&
      (await realpath(file)) === file &&
      (await lstat(file)).isFile(),
    'unsafe file'
  );
  return file;
}
export function decode(file) {
  execFileSync(
    'ffmpeg',
    ['-nostdin', '-v', 'error', '-xerror', '-i', file, '-map', '0:v:0', '-f', 'null', '-'],
    { timeout: 60000 }
  );
}
const mediaFile = /\.(mp4|gif|png|webm|jpe?g|webp|mov)$/i;
// Support destinations, embedded help and CLI examples also change the instructions people see.
const embeddedGuidance = new Set([
  '.github/ISSUE_TEMPLATE/config.yml',
  'standalone/vk.js',
  ...['app', 'brand', 'brief-editor', 'diagnostics', 'settings'].map(name => 'standalone/public/' + name + '.js'),
]);
export function publicationFiles(root) {
  return execFileSync('git', ['ls-files', '-z'], {
    cwd: root,
    encoding: 'utf8',
  })
    .split('\0')
    .filter((name) =>
      /^(docs|site|standalone\/examples)\//.test(name) ||
      /\.(md|mdx|rst|html|svg|icns|ico)$/i.test(name) || mediaFile.test(name) ||
      /(^|[/-])license$/i.test(name) || name === 'standalone/example-connection.js' ||
      embeddedGuidance.has(name)
    );
}
export async function inventory(root) {
  const files = publicationFiles(root);
  const list = {};
  for (const name of files) {
    const file = await regular(root, name);
    if (mediaFile.test(name)) decode(file);
    list[name] = await fileDigest(file);
  }
  assert.ok(files.includes('docs/v7/demos/github-review.gif'));
  return list;
}
export async function verifyWebKit({ root, app, version, commit, native, media }) {
  const directory = await realpath(path.dirname(native));
  const file = await regular(directory, 'native.json');
  assert.equal(path.resolve(native), file);
  const report = JSON.parse(await readFile(file, 'utf8'));
  checkMatrix(report, { schema, version, commit, packageDigest: await packageDigest(app) });
  for (const row of report.entries) {
    const image = await regular(directory, row.id + '.png');
    assert.equal(await fileDigest(image), row.sha256, row.id);
    const bytes = await readFile(image);
    assert.equal(bytes.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.equal(bytes.readUInt32BE(16), row.w);
    assert.equal(bytes.readUInt32BE(20), row.h);
    decode(image);
  }
  if (media) {
    const manifest = await regular(directory, 'media.json');
    assert.equal(path.resolve(media), manifest);
    const data = JSON.parse(await readFile(manifest, 'utf8'));
    assert.equal(data.native, await fileDigest(file), 'mixed media and native capture');
    assert.deepEqual(data.docs, await inventory(root), 'documentation changed');
    for (const ext of movies) {
      const demo = await regular(directory, 'pagination.' + ext);
      assert.equal(data[ext], report.movies[ext], 'mixed demo');
      assert.equal(data[ext], await fileDigest(demo));
      decode(demo);
    }
  }
  return [];
}
