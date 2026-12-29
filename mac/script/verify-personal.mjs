// Verify the source and the signed channel before and after each launch.
// The embedded exercise reads generated files in memory. It cannot test system file pickers.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { inspect } from './inspect-signed.mjs';

const bundle = 'io.digitalmeld.veritas.mac';
const version = '7.0.0';
const checks = ['brief', 'self', 'apply', 'planner', 'plan-export', 'plan-import'];
const matrix = ['direct', 'testflight'].flatMap(channel =>
  [false, true].flatMap(dark => [false, true].map(resume => ({ channel, dark, resume })))
);

function candidate(revision, build) {
  assert.match(revision, /^[a-f0-9]{40}$/);
  assert.ok(Number.isSafeInteger(build) && build > 0);
}

export function verifyPersonal(report, revision, build) {
  candidate(revision, build);
  const { rows } = report;
  assert.ok(Array.isArray(rows));
  assert.deepEqual(report, { schema: 'veritas-personal-v1', revision, build, rows });
  assert.equal(rows.length, matrix.length);
  for (const [i, expected] of matrix.entries()) {
    const { history, plan, planBytes } = rows[i];
    assert.deepEqual(rows[i], {
      ...expected, bundle, version, revision, build, history, plan, planBytes, checks,
    });
    for (const digest of [history, plan]) assert.match(digest, /^[a-f0-9]{64}$/);
    assert.ok(Number.isSafeInteger(planBytes) && planBytes > 0 && planBytes <= 1048576);
    if (expected.resume) {
      assert.deepEqual(rows[i], { ...rows[i - 1], resume: true }, 'Changed after relaunch');
    }
  }
}

function signed(app, channel, revision, build) {
  const beta = channel === 'testflight';
  const identity = inspect(app, beta);
  assert.equal(identity.commit, revision);
  assert.equal(identity.build, build);
  const plist = join(app, 'Contents/Info.plist');
  const field = name => execFileSync('plutil', ['-extract', name, 'raw', plist], { encoding: 'utf8' }).trim();
  assert.equal(field('VeritasChannel'), beta ? 'store' : 'direct');
  assert.equal(field('CFBundleIdentifier'), bundle);
  assert.equal(field('CFBundleShortVersionString'), version);
}

if (import.meta.main) {
  const [revision, number, direct, testflight] = process.argv.slice(2);
  const build = Number(number);
  candidate(revision, build);
  assert.ok(direct && testflight && process.argv.length === 6);
  const apps = { direct: resolve(direct), testflight: resolve(testflight) };
  for (const [channel, app] of Object.entries(apps)) signed(app, channel, revision, build);
  const rows = [];
  const temp = mkdtempSync(join(tmpdir(), 'veritas-personal-'));
  try {
    for (const { channel, dark, resume } of matrix) {
      const app = apps[channel];
      const log = join(temp, String(rows.length));
      execFileSync('/usr/bin/open', ['-W', '-n', '-a', app, '--stdout', log,
        '--args', '--rehearse-release', '--verify-personal', '--minimum',
        ...(dark ? ['--dark'] : []), ...(resume ? ['--resume-rehearsal'] : [])],
        { timeout: 120000 });
      const row = JSON.parse(readFileSync(log, 'utf8'));
      signed(app, channel, revision, build);
      rows.push(row);
    }
    const report = { schema: 'veritas-personal-v1', revision, build, rows };
    verifyPersonal(report, revision, build);
    console.log(JSON.stringify(report));
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}
