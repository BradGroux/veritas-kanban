import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { inspect } from './inspect-signed.mjs';

const [channel, path, revision] = process.argv.slice(2);
assert.ok(['debug', 'direct', 'testflight'].includes(channel) && path);
const app = resolve(path);
const binary = app + '/Contents/MacOS/VeritasMac';
if (channel !== 'debug') {
  assert.match(revision ?? '', /^[a-f0-9]{40}$/);
  const signed = inspect(app, channel === 'testflight');
  assert.equal(signed.commit, revision);
  console.log(channel, signed.build, signed.commit);
}
const env = { ...process.env };
delete env.VK_REHEARSAL_PORT;
delete env.VK_REHEARSAL_SESSION;
for (const [index, expected] of [
  'Saved separate project views',
  'Restored last project and switched to Compact',
  'Restored Home and preserved project overrides',
  'Opened Launch notes in Results from Home',
].entries()) {
  const args = ['--rehearse-release', '--project-restart'];
  if (process.argv.includes('--dark')) args.push('--dark');
  if (index) args.push('--resume-rehearsal');
  if (index === 3) args.push('--project-link');
  const matrix = index === 3 && process.argv.includes('--all-project-links');
  if (matrix) args.push('--all-project-links');
  const output = execFileSync(binary, args, { env, encoding: 'utf8', timeout: matrix ? 600000 : 60000 });
  const rows = output.trim().split('\n').map(JSON.parse);
  if (matrix) {
    assert.deepEqual(rows.shift(), { links: 855 });
    console.log('Verified 855 native task links across all nine presets.');
  }
  assert.equal(rows.length, 2);
  assert.equal(rows[0].state, expected);
  assert.equal(rows[1].done, true);
  console.log(expected);
}
