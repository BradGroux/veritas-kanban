// All launches use the fixed rehearsal store. Never open a user's board.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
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

export function verifySwitches(apps, commit, build, exercise) {
  assert.match(commit, /^[a-f0-9]{40}$/);
  assert.ok(Number.isSafeInteger(build) && build > 1);
  const { previous, direct, store, brew } = apps;
  assert.ok(Number.isSafeInteger(previous.build) && previous.build > 0 && previous.build < build);
  for (const app of [direct, store, brew]) {
    assert.equal(app.commit, commit, 'Wrong source revision');
    assert.equal(app.build, build, 'Wrong build number');
  }
  assert.equal(new Set([previous, direct, store, brew].map(a => a.binary)).size, 4,
    'Use distinct installations');

  // Seed each destination with the opposite appearance before its first resume.
  // A stale copy can have the same task name and priority.
  const transfer = (source, dark, ...destinations) => {
    exercise(source, dark, false);
    for (const destination of destinations) exercise(destination, dark, true);
  };
  transfer(store, true);
  transfer(direct, true);
  transfer(previous, false, store, direct);
  transfer(brew, true, direct, store);
  transfer(direct, false, store, brew);
  transfer(store, true, direct, brew, previous);
}

if (import.meta.main) {
  assert.equal(process.argv.length, 7,
    'Supply the build number and previous, direct, installed TestFlight and Homebrew app paths');
  const [number, ...paths] = process.argv.slice(2);
  const revision = run('git', ['rev-parse', 'HEAD'], { cwd: fileURLToPath(new URL('..', import.meta.url)) });
  const names = ['previous', 'direct', 'store', 'brew'];
  const read = (name, i) => inspect(realpathSync(paths[i]), name === 'store');
  const apps = Object.fromEntries(names.map((name, i) => [name, read(name, i)]));
  run('diff', ['-qr', paths[1], paths[3]]);
  console.log('Checking build', number, revision);
  verifySwitches(apps, revision, Number(number), (app, dark, resume) => {
    const name = names.find(key => apps[key] === app);
    launch(app, dark, resume);
    assert.deepEqual(read(name, names.indexOf(name)), app, 'Installation changed during rehearsal');
    console.log(name, app.build, dark ? 'dark' : 'light', resume ? 'resumed' : 'created');
  });
}
