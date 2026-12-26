import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { fixture } from './fixture.mjs';
import { profiles } from './providers.mjs';
import { execute } from './run.mjs';

const git = (cwd, ...args) => execFileSync('/usr/bin/git', args, { cwd, encoding: 'utf8' });
function project(t) {
  const job = fixture();
  t.after(() => rm(job.repository, { recursive: true, force: true }));
  return job;
}

test('each coding profile distinguishes the primary checkout from a linked worktree', async (t) => {
  const job = project(t);
  const linked = job.repository + '-linked';
  git(job.repository, 'worktree', 'add', '-q', '--detach', linked, 'HEAD');
  t.after(() => rm(linked, { recursive: true, force: true }));
  const reason =
    'The repository is a linked Git worktree. Choose a clean standalone clone at the intended commit.';
  for (const profile of profiles) {
    let calls = 0;
    const run = (repository) =>
      execute(
        { ...job, repository, profile },
        () => {},
        new AbortController().signal,
        async () => {
          calls++;
          throw Error('stub reached');
        }
      );
    await assert.rejects(run(job.repository), /stub reached/);
    await assert.rejects(run(linked), { message: reason });
    assert.equal(calls, 1);
  }
  // Exercise the same one-line JSON error filter used by the native bridge.
  const child = spawn(process.execPath, ['run.mjs'], { cwd: import.meta.dirname });
  t.after(() => child.kill());
  const closed = once(child, 'close');
  child.stdin.write(JSON.stringify({ ...job, repository: linked, profile: 'codex-cli' }) + '\n');
  const output = await Array.fromAsync(child.stdout);
  assert.equal((await closed)[0], 0);
  assert.deepEqual(JSON.parse(Buffer.concat(output)), { error: reason });
  for (const dir of [linked, job.repository]) assert.equal(git(dir, 'status', '--porcelain'), '');
});

test('other folder errors never suggest a linked worktree', async (t) => {
  const job = project(t);
  const repository = join(job.repository, 'subfolder');
  await mkdir(repository);
  const run = () =>
    execute(
      { ...job, repository, profile: 'codex-cli' },
      () => {},
      new AbortController().signal,
      () => assert.fail('unexpected dispatch')
    );
  await assert.rejects(run(), /Choose a Git repository root/);
  await writeFile(join(repository, '.git'), 'invalid');
  await assert.rejects(run(), /invalid or inaccessible Git metadata/);
  await rm(join(repository, '.git'));
  git(repository, 'init', '-q', '--separate-git-dir', join(job.repository, 'metadata'));
  await assert.rejects(run(), /standalone .git directory/);
  await rm(join(repository, '.git'));
  git(repository, 'init', '-q');
  await assert.rejects(run(), /initial commit/);
});
