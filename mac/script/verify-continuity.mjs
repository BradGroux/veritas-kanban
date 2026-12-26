// All launches use the fixed rehearsal store. Never open a user's board.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { inspect } from './inspect-signed.mjs';

const run = (command, args, options = {}) =>
  execFileSync(command, args, { encoding: 'utf8', timeout: 90000, ...options }).trim();

function launch(app, dark, resume = false) {
  const args = ['--rehearse-release'];
  if (dark) args.push('--dark');
  if (resume) args.push('--resume-rehearsal');
  let output;
  try {
    output = run(app.binary, args, {
      env: { PATH: process.env.PATH, HOME: process.env.HOME },
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch (error) {
    // stdout contains full screen captures.
    const reason =
      error.status === 37 ? 'lost foreground before Command-N' : (error.status ?? error.code);
    throw Error(`Build ${app.build} ${resume ? 'resume' : 'launch'} failed (${reason})`);
  }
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
