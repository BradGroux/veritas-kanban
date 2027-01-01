import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { inspect } from './inspect-signed.mjs';

const [channel, path, revision] = process.argv.slice(2);
assert.ok(['direct', 'testflight'].includes(channel) && path,
  'Use direct or testflight, an app path and the expected source revision.');
assert.match(revision ?? '', /^[a-f0-9]{40}$/);
const app = resolve(path);
const beta = channel === 'testflight';
const plist = join(app, 'Contents/Info.plist');
const read = key => execFileSync('plutil', ['-extract', key, 'raw', plist], { encoding: 'utf8' }).trim();
assert.equal(read('VeritasChannel'), beta ? 'store' : 'direct', 'Wrong distribution channel');
if (beta && !hasReceipt()) {
  throw Error('Install the matching TestFlight build. A Store submission package cannot run this check.');
}
function hasReceipt() {
  try {
    return statSync(join(app, 'Contents/_MASReceipt/receipt')).size > 0;
  } catch (error) {
    if (error.code === 'ENOENT') return false;
    throw error;
  }
}
const signed = inspect(app, beta);
assert.equal(signed.commit, revision, 'Installed app is from a different source revision');
const checks = [
  'Appearance', 'My Work', 'Inbox', 'Library', 'Reports', 'Settings', 'New Task', 'Saved task',
  'New Task from task detail', 'Preserve open draft', 'Library from Board only', 'Reports from Board only',
  'Ask AI', ...['Open Task Link…', 'Connect to Local Server…', 'Connect to Team…', 'Erase Personal Board…']
    .flatMap(label => [label, label + ' cancel']),
  'Disconnect OpenAI', 'VERITAS Support', 'Privacy Policy', 'Personal Board',
  'Update command availability', 'Board retained',
];
const temp = mkdtempSync(join(tmpdir(), 'veritas-commands-'));
try {
  for (const dark of [false, true]) {
    const log = join(temp, dark ? 'dark' : 'light');
    execFileSync('/usr/bin/open', ['-W', '-n', '-a', app, '--stdout', log,
      '--args', '--rehearse-release', '--verify-commands', '--minimum', ...(dark ? ['--dark'] : [])],
      { timeout: 120000 });
    const rows = readFileSync(log, 'utf8').trim().split('\n').map(JSON.parse);
    assert.deepEqual(rows.map(row => row.command), checks);
    assert.ok(rows.every(row => row.passed === true && row.dark === dark));
    assert.deepEqual(inspect(app, beta), signed, 'The installed app changed during the check');
    console.log(JSON.stringify({ channel, revision, build: signed.build, dark, checks }));
  }
} finally {
  rmSync(temp, { recursive: true, force: true });
}
