// All launches use the fixed rehearsal store. Never open a user's board.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { statSync } from 'node:fs';
import { resolve } from 'node:path';

const run = (command, args, options = {}) =>
  execFileSync(command, args, { encoding: 'utf8', timeout: 90000, ...options }).trim();

function inspect(path, beta) {
  const app = resolve(path);
  const contents = app + '/Contents';
  const identity = beta
    ? 'certificate leaf[field.1.2.840.113635.100.6.1.25.1] exists and entitlement["com.apple.developer.team-identifier"] = "RLBHD62MPW"'
    : 'certificate leaf[field.1.2.840.113635.100.6.1.13] exists and certificate leaf[subject.OU] = "RLBHD62MPW"';
  run('codesign', [
    '--verify',
    '--deep',
    '--strict',
    '--all-architectures',
    '-R',
    '=anchor apple generic and identifier "io.digitalmeld.veritas.mac" and ' + identity,
    app,
  ]);
  const entitlements = run('codesign', ['-d', '--entitlements', '-', '--xml', app]);
  for (const key of ['com.apple.security.app-sandbox', ...(beta ? ['beta-reports-active'] : [])]) {
    assert.equal(
      run('plutil', ['-extract', key.replaceAll('.', '\\.'), 'raw', '-'], { input: entitlements }),
      'true'
    );
  }
  if (beta) assert.ok(statSync(contents + '/_MASReceipt/receipt').size);
  const read = (key) => run('plutil', ['-extract', key, 'raw', contents + '/Info.plist']);
  return {
    binary: contents + '/MacOS/VeritasMac',
    build: Number(read('CFBundleVersion')),
    commit: read('VeritasSourceRevision'),
  };
}

function launch(app, dark, resume = false) {
  const args = ['--rehearse-release'];
  if (dark) args.push('--dark');
  if (resume) args.push('--resume-rehearsal');
  const output = run(app.binary, args, {
    env: { PATH: process.env.PATH, HOME: process.env.HOME },
    maxBuffer: 64 * 1024 * 1024,
  });
  const rows = output.split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(rows.pop(), { done: true });
  assert.ok(
    rows.some((row) => row.state === (resume ? 'relaunch' : 'create-task') && row.dark === dark)
  );
}

assert.equal(
  process.argv.length,
  5,
  'Supply previous direct, current direct and installed TestFlight app paths'
);
const previous = inspect(process.argv[2], false);
const direct = inspect(process.argv[3], false);
const store = inspect(process.argv[4], true);
assert.ok(previous.build < direct.build);
assert.equal(direct.build, store.build);
assert.equal(direct.commit, store.commit);
console.log('Checking build', direct.build, direct.commit);
// A stale destination with the same fixed task title must fail the appearance check.
launch(store, true);
launch(previous, false);
launch(store, false, true);
console.log('Direct build', previous.build, '→ TestFlight passed');
launch(store, true);
launch(direct, true, true);
console.log('TestFlight → direct passed');
launch(direct, false);
launch(store, false, true);
console.log('Direct → TestFlight passed');
