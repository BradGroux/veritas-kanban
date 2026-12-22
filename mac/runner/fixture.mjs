import { mkdtempSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
