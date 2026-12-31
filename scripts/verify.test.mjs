import test from 'node:test';
import assert from 'node:assert/strict';
import { cpSync, mkdirSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { propose, schedule, prefix } from './verify/plan.mjs';
import { compatible } from './verify/history.mjs';
import { growth } from './verify/review.mjs';
import { summarize } from './verify/hosted.mjs';

const files = ['access.test.js', 'browser-fixture.test.js', 'owner.test.js', 'other.test.js'];
test('changed tests, fixed coverage, missing evidence and unknown changes', () => {
  const proposal = propose(files, [prefix + files[2]]);
  assert.deepEqual(proposal.selected, files.slice(0, 3));
  for (const paths of [
    [],
    ['unknown'],
    ['standalone/public/app.js'],
    [prefix + 'missing.test.js'],
    [prefix + files[2], 'standalone/package-lock.json'],
  ])
    assert.deepEqual(propose(files, paths).selected, files);
  assert.equal(propose(files.slice(1), [prefix + files[2]]).mode, 'full');
  const results = Object.fromEntries(files.map((f, i) => [f, { ms: 10 * i, failed: i === 1 }]));
  const rows = [{ results, start: 42, complete: true, key: 'test' }];
  assert.equal(compatible(rows, 'test', files, 43).length, 1);
  assert.deepEqual(compatible(rows, 'test', files, 31 * 86400000), []);
  assert.deepEqual(compatible(rows, 'changed', files, 43), []);
  assert.deepEqual(compatible(rows, 'test', files.slice(1), 43), []);
  assert.deepEqual(
    schedule(files, rows, proposal).map((r) => r.file),
    [files[1], files[2], files[0], files[3]]
  );
});

test('test growth includes support, renamed and deleted paths; hosted totals include retries', () => {
  assert.equal(
    growth(
      '0\t3\tstandalone/test/a.js\0' +
        '5\t0\tscripts/new.test.mjs\0' +
        '2\t0\tmac/Tests/A.swift\0' +
        '9\t0\tmain.js\0'
    ).delta,
    4
  );
  assert.throws(() => growth('-\t-\tstandalone/test/a.js'));
  const row = summarize([
    {
      attempts: 2,
      jobs: [
        { result: 'cancelled', seconds: 20, value: 0.012, provisionedVcpuSeconds: 80 },
        { seconds: 45, value: 0.008, cache: 'hit', provisionedVcpuSeconds: 180 },
      ],
      result: 'success',
      feedback: 90,
      wait: 4,
    },
  ]);
  assert.equal(row.cancelledSeconds, 20);
  assert.equal(row.seconds, 65);
  assert.equal(row.provisionedVcpuSeconds, 260);
  assert.equal(row.retries, 1);
  assert.equal(row.cacheHits, 1);
  assert.equal(row.listValuePer100, 2);
});

test('a fixture regression is proposed before execution and a missed failure still fails the run', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'verify-suite-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const env = {
    PATH: process.env.PATH,
    HOME: cwd,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Fixture',
    GIT_AUTHOR_EMAIL: 'fixture@example.test',
    GIT_COMMITTER_NAME: 'Fixture',
    GIT_COMMITTER_EMAIL: 'fixture@example.test',
  };
  function call(command, args, expected = 0) {
    const p = spawnSync(command, args, { cwd, env, encoding: 'utf8' });
    assert.equal(p.status, expected, p.stdout + p.stderr);
    return p;
  }
  const git = (...args) => call('git', args);
  const cli = (name, ...args) =>
    call(process.execPath, ['scripts/verify/' + name + '.mjs', ...args]).stdout;
  const commit = () => {
    git('add', '.');
    git('commit', '-qm', 'fixture');
  };
  const write = (name, s) => writeFileSync(join(cwd, name), s);
  git('init', '-q');
  cpSync(new URL('verify/', import.meta.url), join(cwd, 'scripts/verify'), { recursive: true });
  for (const sub of ['test', 'public', 'node_modules/playwright'])
    mkdirSync(join(cwd, 'standalone', sub), { recursive: true });
  write('standalone/package-lock.json', '{}');
  write('standalone/node_modules/playwright/package.json', '{}');
  const input = 'standalone/public/fixture.txt';
  write(input, 'good');
  for (const file of files) write(prefix + file, "require('node:test')('" + file + "',()=>{});");
  write(
    prefix + files[2],
    `const fs=require('node:fs');
    require('node:test')('read',()=>require('node:assert').equal(fs.readFileSync('public/fixture.txt','utf8'),'good'));`
  );
  commit();
  assert.match(cli('run'), /pass 4/);
  write(input, 'bad');
  commit();
  const plan = () => JSON.parse(cli('run', '--plan')).proposal;
  assert.deepEqual(plan().selected, files.slice(0, 3));
  const fail = () => call(process.execPath, ['scripts/verify/run.mjs', '--tap'], 1);
  const result = fail();
  assert.match(result.stderr, /First failure: read/);
  assert.match(result.stdout, /# tests 4/);
  assert.equal(JSON.parse(cli('review')).reused, false);
  assert.equal(JSON.parse(cli('review')).reused, true);
  write(input, 'good');
  assert.equal(plan().mode, 'full');
  git('mv', input, input + '.new');
  commit();
  assert.equal(plan().mode, 'full');
  write(prefix + files[2], "require('node:test')('owner',()=>{});");
  write(prefix + files[3], "require('node:test')('other',()=>{throw Error('unrelated')});");
  commit();
  write(prefix + files[2], "require('node:test')('changed',()=>{});");
  commit();
  assert.match(fail().stderr, /Shadow missed failures/);
  assert.equal(JSON.parse(cli('run', '--full', '--plan')).proposal.mode, 'full');
  write(prefix + files[2], '// growth\n'.repeat(200));
  git('add', '.');
  assert.match(
    call(process.execPath, ['scripts/verify/review.mjs', '--staged'], 1).stderr,
    /Net test growth/
  );
  env.VERITAS_TEST_GROWTH_REASON = 'new boundary';
  cli('review', '--staged');
});
