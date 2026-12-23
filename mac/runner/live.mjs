import { fixture } from './fixture.mjs';
import { execute } from './run.mjs';
import { profiles } from './providers.mjs';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';

const installed = process.argv[2] === '--installed';
const selected = process.argv[installed ? 3 : 2];
assert.ok(profiles.includes(selected) || selected === '--all', 'Choose a provider ID or --all');

async function throughAction(job) {
  const action = join(
    process.env.VERITAS_TEST_ACTION_HOME || homedir(),
    'Library/Application Scripts/io.digitalmeld.veritas.mac/veritas-run'
  );
  const child = spawn(action, [], { stdio: ['pipe', 'pipe', 'ignore'] });
  const closed = once(child, 'close');
  let output = '';
  child.stdout.setEncoding('utf8').on('data', (part) => {
    output += part;
  });
  // The action uses EOF for cancellation. Keep stdin open until it replies.
  child.stdin.on('error', () => {});
  child.stdin.write(JSON.stringify(job) + '\n');
  const timer = setTimeout(() => child.stdin.end(), 155000);
  try {
    const [exit] = await closed;
    assert.equal(exit, 0, 'Action exited unexpectedly');
    const reply = JSON.parse(output.trim().split('\n').at(-1));
    if (reply.error) throw Error(reply.error);
    return reply.result;
  } finally {
    clearTimeout(timer);
    child.stdin.destroy();
  }
}

for (const profile of selected === '--all' ? profiles : [selected]) {
  const job = { ...fixture(), profile };
  const cwd = job.repository;
  const git = (...args) => execFileSync('/usr/bin/git', args, { cwd, encoding: 'utf8' }).trim();
  try {
    const revision = git('rev-parse', 'HEAD');
    const r = installed
      ? await throughAction(job)
      : await execute(job, console.log, AbortSignal.timeout(120000));
    assert.equal(r.profile, profile);
    assert.equal(r.revision, revision);
    assert.equal(r.exit, 0);
    assert.equal(git('rev-parse', 'HEAD'), revision);
    assert.equal(git('status', '--porcelain'), '');
    // Apply only in this disposable fixture. Verify against the original test.
    execFileSync('/usr/bin/git', ['apply', '--index', '-'], { cwd, input: r.diff });
    assert.equal(git('diff', '--cached', '--name-only'), 'price.cjs');
    execFileSync(process.execPath, ['--test'], { cwd, timeout: 15000, stdio: 'pipe' });
    console.log(profile, r.command, 'passed', revision);
  } catch (error) {
    console.error(profile, 'failed', error.message.split('\n')[0].slice(0, 160));
    process.exitCode = 1;
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}
