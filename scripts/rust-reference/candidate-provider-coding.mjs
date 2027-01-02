// Submit a synthetic Mac worker reply through native coding review. The local
// fixture creates its own patch and checks; no provider binary or account is used.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';

const original = 'module.exports = (price, quantity) => price + quantity;\n';
const test = `const test = require('node:test');
const assert = require('node:assert/strict');
const total = require('./price.cjs');
test('multiple units', () => assert.equal(total(125, 3), 375));
test('empty order', () => assert.equal(total(125, 0), 0));
`;

export async function captureCodingScope(binary) {
  assert.ok(isAbsolute(binary));
  const root = await mkdtemp(join(await realpath(tmpdir()), 'vk-candidate-coding-'));
  const repository = join(root, 'repository');
  const scratch = join(root, 'scratch');
  const env = {
    HOME: root, PATH: '/usr/bin:/bin', LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_AUTHOR_DATE: '2026-01-01T12:00:00Z', GIT_COMMITTER_DATE: '2026-01-01T12:00:00Z',
  };
  function exec(executable, args, cwd, input) {
    const reply = spawnSync(executable, args, {
      cwd, env, encoding: 'utf8', input, timeout: 15000, maxBuffer: 131072, killSignal: 'SIGKILL',
    });
    assert.equal(reply.error, undefined, 'Fixture command must finish');
    assert.equal(reply.signal, null, 'Fixture command must exit normally');
    return reply;
  }
  const git = (cwd, ...args) => {
    const child = exec('/usr/bin/git', ['-c', 'core.hooksPath=/dev/null',
      '-c', 'commit.gpgsign=false', '-c', 'user.name=Fixture',
      '-c', 'user.email=fixture@example.invalid', ...args], cwd);
    assert.equal(child.status, 0, 'Temporary fixture Git command');
    return child.stdout;
  };
  const call = (args, input, expected = 0) => {
    const child = exec(binary, ['worker', 'coding', ...args], root, JSON.stringify(input));
    assert.equal(child.status, expected, 'Native coding ' + args[0]);
    return child.status === 0 ? JSON.parse(child.stdout) : { status: child.status, error: child.stderr.trim() };
  };
  try {
    await mkdir(repository, { mode: 0o700 });
    await mkdir(scratch, { mode: 0o700 });
    await writeFile(join(repository, 'price.cjs'), original);
    await writeFile(join(repository, 'price.test.cjs'), test);
    git(repository, 'init', '-q');
    git(repository, 'add', '--', 'price.cjs', 'price.test.cjs');
    git(repository, 'commit', '-qm', 'Fixture');
    const revision = git(repository, 'rev-parse', 'HEAD').trim();
    const assignment = {
      repository, attempt: randomUUID(), workspace: randomUUID(), actor: randomUUID(), task: 7,
      expectedRevision: revision, profile: 'codex-sdk', verification: 'diff-check',
      title: 'Fix the order total', description: 'Multiply price and quantity.', allowedPaths: ['price.cjs'],
    };
    const stale = call(['preflight'], { ...assignment, expectedRevision: '0'.repeat(40) }, 1);
    const oversize = call(['preflight'], { ...assignment, title: 'x'.repeat(16001), description: '' }, 1);
    const rows = [];
    for (const [mode, body, exit] of [
      ['failed', 'module.exports = () => 0;\n', 1],
      ['verified', 'module.exports = (price, quantity) => price * quantity;\n', 0],
    ]) {
      const request = { ...assignment, attempt: randomUUID() };
      const review = call(['preflight'], request);
      assert.equal(review.revision, revision);
      assert.equal(review.actionCommand, 'node --test');
      assert.equal(call(['authorize', scratch], { assignment: request, review }).authorized, true);

      const isolated = join(root, mode);
      git(repository, 'worktree', 'add', '--quiet', '--detach', isolated, revision);
      let diff, checks;
      try {
        await writeFile(join(isolated, 'price.cjs'), body);
        diff = git(isolated, 'diff', '--', 'price.cjs');
        checks = exec(process.execPath, ['--test', '--test-reporter=tap', 'price.test.cjs'], isolated);
        assert.equal(checks.status, exit);
      } finally {
        git(repository, 'worktree', 'remove', '--force', isolated);
      }
      const reply = { result: { attempt: request.attempt, profile: request.profile,
        revision, command: review.actionCommand, diff, exit: checks.status, log: checks.stdout } };
      const evidence = call(['run-mac', scratch, request.attempt], reply);
      assert.equal(evidence.outcome, mode);
      assert.equal(evidence.macCheck.patchDigest, createHash('sha256').update(diff).digest('hex'));
      assert.equal(evidence.macCheck.exit, checks.status);
      assert.equal(evidence.diff, diff);
      const durable = call(['inspect', scratch, request.attempt]);
      assert.equal(durable.digest, evidence.digest);
      const unapproved = call(['apply', scratch, request.attempt, durable.digest], undefined, 1);
      assert.equal(git(repository, 'status', '--porcelain'), '');
      assert.equal(await readFile(join(repository, 'price.cjs'), 'utf8'), original);
      rows.push({ status: evidence.outcome, command: evidence.macCheck.command, exit: evidence.macCheck.exit,
        sameRevision: durable.revision === revision, patch: evidence.diff,
        verification: evidence.log, persisted: true, unapproved });
    }
    return {
      source: 'issue:2439', scenario: 'mac-action-isolated-assignment',
      scope: 'The native operator uses a reviewed SDK result envelope and durable evidence. The fixture does not launch a Mac SDK action or use a live provider.',
      stale, oversize, rows, originalUnchanged: true,
    };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

// The optional Mac action still owns codex-cli. Exercise its shipping entry
// point with an inert provider and compare the resulting patch and test exit
// to the same edit through the independent native operator boundary.
export async function captureCoding(binary) {
  const { codingProvider } = await import('./worker-providers.mjs');
  const root = await mkdtemp(join(await realpath(tmpdir()), 'vk-action-candidate-'));
  try {
    const action = await codingProvider(root);
    const review = await captureCodingScope(binary);
    const results = action.events.filter(event => Number.isInteger(event.status));
    assert.equal(results.length, 2);
    assert.equal(review.rows.length, results.length);
    for (const [index, row] of review.rows.entries()) {
      const observed = results[index];
      assert.equal(row.command, observed.command);
      assert.equal(row.exit, observed.status);
      assert.ok(row.sameRevision && observed.sameRevision && row.persisted);
      assert.equal(row.patch, observed.patch);
    }
    action.events.push(
      { operation: 'native preflight stale revision', ...review.stale },
      { operation: 'native preflight oversized input', ...review.oversize },
      ...review.rows.map(({ verification, ...row }) => ({
        operation: 'native review and deny unapproved apply', ...row, originalUnchanged: review.originalUnchanged,
      })),
    );
    return [action];
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}
