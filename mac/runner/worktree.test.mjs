import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, copyFile, rm, writeFile } from 'node:fs/promises';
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

const head = (root) => git(root, 'rev-parse', 'HEAD').trim();
function linkedProject(t, detached) {
  const job = project(t);
  const linked = job.repository + ' linked';
  git(
    job.repository,
    'worktree',
    'add',
    '-q',
    ...(detached ? ['--detach'] : ['-b', 'feature']),
    linked,
    'HEAD'
  );
  t.after(() => rm(linked, { recursive: true, force: true }));
  git(
    linked,
    '-c',
    'user.name=QA',
    '-c',
    'user.email=qa@example.invalid',
    '-c',
    'commit.gpgsign=false',
    '-c',
    'core.hooksPath=/dev/null',
    'commit',
    '--allow-empty',
    '-qm',
    'Selected commit'
  );
  return { job, linked };
}
for (const kind of ['primary', 'branch', 'detached'])
  test(kind + ' checkout uses the selected revision across all profiles', async (t) => {
    const { job, linked } = linkedProject(t, kind === 'detached');
    const repository = kind === 'primary' ? job.repository : linked;
    const before = [head(job.repository), head(linked)];
    assert.notEqual(...before);
    const expectedRevision = head(repository);
    for (const profile of profiles) {
      const result = await execute(
        { ...job, repository, profile, expectedRevision },
        () => {},
        new AbortController().signal,
        async ({ cwd }) => {
          assert.equal(head(cwd), expectedRevision);
          assert.equal(git(cwd, 'branch', '--show-current'), '');
          assert.equal(git(cwd, 'remote'), '');
          await writeFile(join(cwd, 'price.cjs'), 'module.exports = (p,q) => p*q;\n');
        }
      );
      assert.equal(result.exit, 0);
      assert.equal(result.revision, expectedRevision);
      assert.match(result.diff, /p\*q/);
    }
    assert.deepEqual([head(job.repository), head(linked)], before);
    for (const dir of [linked, job.repository]) assert.equal(git(dir, 'status', '--porcelain'), '');
  });

test('reject copied registration, stale approval and dirty worktree before dispatch', async (t) => {
  const { job, linked } = linkedProject(t, true);
  const copy = join(job.repository, 'copy');
  await mkdir(copy);
  await copyFile(join(linked, '.git'), join(copy, '.git'));
  const run = (repository, expectedRevision) =>
    execute(
      { ...job, repository, profile: 'codex-cli', expectedRevision },
      () => {},
      new AbortController().signal,
      () => assert.fail('unexpected dispatch')
    );
  await assert.rejects(run(copy), /unregistered/);
  await assert.rejects(run(linked, head(job.repository)), /changed after review/);
  await writeFile(join(linked, 'new'), 'change');
  await assert.rejects(run(linked), /unsaved changes/);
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
