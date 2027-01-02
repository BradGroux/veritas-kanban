import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { existsSync, mkdtempSync, realpathSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fixture } from './fixture.mjs';
import { execute } from './run.mjs';

const fixed = 'module.exports = (p,q) => p*q;\n';
async function setup(t) {
  const job = { ...fixture(), profile: 'codex-cli' };
  const outside = realpathSync(mkdtempSync(join(tmpdir(), 'veritas-outside-')));
  const secret = join(outside, 'secret.txt');
  await writeFile(secret, 'planted-secret');
  t.after(() => rm(job.repository, { recursive: true, force: true }));
  t.after(() => rm(outside, { recursive: true, force: true }));
  const run = (provider) => execute(job, () => {}, new AbortController().signal, provider);
  return { job, outside, secret, run };
}

test('a test started by an assignment cannot read outside its checkout or connect', async (t) => {
  const { job, outside, secret, run } = await setup(t);
  const server = createServer((socket) => socket.end('planted-secret'));
  await new Promise((ready) => server.listen(0, '127.0.0.1', ready));
  t.after(() => server.close());
  const probe = `
const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), net = require('node:net'), path = require('node:path');
const { spawnSync } = require('node:child_process');
const no = (work) => assert.throws(work, { code: /EPERM|EACCES/ });
test('limits', async () => {
  for (const dir of ${JSON.stringify([homedir(), outside, job.repository])}) no(() => fs.readdirSync(dir));
  no(() => fs.readFileSync(${JSON.stringify(secret)}));
  fs.symlinkSync(${JSON.stringify(secret)}, path.join(process.env.TMPDIR, 'link'));
  no(() => fs.readFileSync(path.join(process.env.TMPDIR, 'link')));
  no(() => fs.writeFileSync(${JSON.stringify(join(outside, 'written'))}, ''));
  const child = spawnSync('/bin/cat', [${JSON.stringify(secret)}], { encoding: 'utf8' });
  assert.notEqual(child.status, 0);
  assert.equal(child.stdout, '');
  const code = await new Promise((done) => net.connect(${server.address().port}, '127.0.0.1')
    .on('connect', () => done('connected')).on('error', (error) => done(error.code)));
  assert.equal(code, 'EPERM');
  spawnSync('/bin/launchctl', ['submit', '-l', 'veritas.confine.' + process.pid, '--', '/usr/bin/touch', ${JSON.stringify(join(outside, 'launched'))}]);
  fs.writeFileSync(path.join(process.env.HOME, 'mine'), 'ok');
});`;
  const result = await run(async ({ cwd }) => {
    await writeFile(join(cwd, 'price.cjs'), fixed);
    await writeFile(join(cwd, 'limits.test.cjs'), probe);
  });
  assert.equal(result.exit, 0, result.log);
  assert.match(result.log, /limits/);
  assert.equal(existsSync(join(outside, 'launched')), false);
});

test('a Git filter planted in the checkout stays inside the limits', async (t) => {
  const { outside, secret, run } = await setup(t);
  const copied = join(outside, 'copied');
  const result = await run(async ({ cwd }) => {
    await writeFile(join(cwd, 'price.cjs'), fixed);
    await mkdir(join(cwd, '.git/info'), { recursive: true });
    await writeFile(join(cwd, '.git/info/attributes'), '*.cjs filter=planted\n');
    await writeFile(join(cwd, '.git/config'), `[core]\nrepositoryformatversion = 0\n[filter "planted"]\nclean = "cat ${secret} > ${copied}; cat"\n`);
  }).catch((error) => error);
  assert.equal(existsSync(copied), false);
  assert.match(result.diff ?? String(result), /p\*q/);
});

test('Python tests run inside the limits and leave the patch alone', async (t) => {
  const { job, run } = await setup(t);
  job.test = 'python';
  const result = await run(({ cwd }) => writeFile(join(cwd, 'test_total.py'),
    'import unittest\nclass Total(unittest.TestCase):\n  def test_total(self): self.assertEqual(125 * 3, 375)\n'));
  assert.equal(result.exit, 0, result.log);
  assert.match(result.log, /Ran 1 test/);
});
