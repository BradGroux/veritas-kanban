import { mkdtempSync, writeFileSync } from 'node:fs';
import { execFile, execFileSync } from 'node:child_process';
import { realpath, rm } from 'node:fs/promises';
import { promisify } from 'node:util';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { confined } from './confine.mjs';
export function fixture() {
  const repository = mkdtempSync(join(tmpdir(), 'veritas-acceptance-'));
  writeFileSync(
    join(repository, 'price.cjs'),
    'module.exports = (price, quantity) => price + quantity;\n'
  );
  writeFileSync(
    join(repository, 'price.test.cjs'),
    "const test=require('node:test');const assert=require('node:assert/strict');const total=require('./price.cjs');test('multiple units',()=>assert.equal(total(125,3),375));test('empty order',()=>assert.equal(total(125,0),0))\n"
  );
  for (const args of [
    ['init', '-q'],
    ['add', '.'],
    [
      '-c',
      'user.name=QA',
      '-c',
      'user.email=qa@example.invalid',
      '-c',
      'commit.gpgsign=false',
      '-c',
      'core.hooksPath=/dev/null',
      'commit',
      '-qm',
      'Initial',
    ],
  ])
    execFileSync('/usr/bin/git', args, { cwd: repository });
  return {
    repository,
    title: 'Fix the order total',
    description: 'In price.cjs multiply unit price by quantity. Do not change the tests.',
    test: 'node',
  };
}

// Only replay a patch in a fresh rehearsal repository, never a caller's checkout.
export async function verifyFixture(profile, run, env, signal) {
  const repository = await realpath(fixture().repository);
  const options = { cwd: repository, env, timeout: 15000, stdio: 'pipe' };
  const git = (...args) => execFileSync('/usr/bin/git', args, options).toString().trimEnd();
  try {
    const revision = git('rev-parse', 'HEAD');
    const result = await run(repository, revision);
    signal.throwIfAborted();
    if (
      result.profile !== profile ||
      result.revision !== revision ||
      result.exit !== 0 ||
      result.command !== 'node --test'
    )
      throw Error('The test evidence does not match the rehearsal assignment.');
    if (git('rev-parse', 'HEAD') !== revision || git('status', '--porcelain'))
      throw Error('The original rehearsal repository changed.');
    try {
      execFileSync('/usr/bin/git', ['apply', '--index', '-'], { ...options, input: result.diff });
      if (git('diff', '--cached', '--name-only') !== 'price.cjs') throw Error('Unexpected files');
      const [cmd, args] = confined(process.execPath, ['--test', 'price.test.cjs'],
        { base: repository, home: homedir(), searchPath: env.PATH });
      await promisify(execFile)(cmd, args, {
        ...options,
        env: { ...env, HOME: repository, TMPDIR: repository },
        signal,
        killSignal: 'SIGKILL',
      });
    } catch {
      signal.throwIfAborted();
      throw Error('The test patch must change only price.cjs and pass the original tests.');
    }
    return result;
  } finally {
    await rm(repository, { recursive: true, force: true });
  }
}
