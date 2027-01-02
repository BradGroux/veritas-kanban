import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { checkHostScope, hostSandbox, hostScope, observe } from './authorized-team.mjs';

test('only the four team owner host actions require the separate sandbox', () => {
  for (const path of ['backups', 'git', 'pi/check', 'tailscale']) {
    assert.ok(hostScope(`POST /api/${path}|team-owner|team-scope`));
    assert.equal(hostScope(`POST /api/${path}|owner|valid`), false);
    assert.equal(hostScope(`GET /api/${path}|team-owner|team-scope`), false);
  }
  assert.equal(hostScope('POST /api/agent/monitor|team-owner|team-scope'), false);
});

test('team Git, Pi and Tailscale require a valid workspace and explicit HTTPS denial', async () => {
  for (const [path, error] of [['git', 'Local owner required.'], ['pi/check', 'Local owner required.'],
    ['tailscale', 'Check from the host as owner.']]) {
    const trust = { authorized: true, status: 403, body: { error } };
    const call = async (reply) => checkHostScope({ call: (...args) => {
      assert.equal(args[0], path);
      assert.deepEqual(args[2], { 'x-veritas-workspace': 'fictional-team' });
      return reply;
    } }, null, 'native', path, 'fictional-team');
    assert.equal(await call(trust), true);
    assert.equal(await call({ ...trust, authorized: false }), false);
    assert.equal(await call({ ...trust, body: { error: 'Unknown workspace.' } }), false);
    assert.equal(await call({ ...trust, status: 200 }), false);
  }
});

test('team owner backup needs a private copy under the fixture directory', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'vk-team-host-test-'));
  try {
    const owner = { call: async (action, body) => {
      assert.equal(action, 'backups');
      assert.deepEqual(body, { verify: true });
      return { authorized: true, status: 200, body: { last: '2025-01-06', error: false, restoredAt: null } };
    } };
    assert.equal(await checkHostScope(owner, { dir }, 'native', 'backups', 'fictional-team'), false);
    await mkdir(join(dir, 'automatic-backups'), { mode: 0o700 });
    await writeFile(join(dir, 'automatic-backups', '2025-01-06.vknative'), 'fixture archive', { mode: 0o600 });
    assert.equal(await checkHostScope(owner, { dir }, 'native', 'backups', 'fictional-team'), true);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('macOS blocks the sentinel and verifies isolation before team startup', { skip: process.platform !== 'darwin' }, async () => {
  const policy = await hostSandbox();
  assert.match(policy, /process-exec/);
  const proof = spawnSync('/usr/bin/sandbox-exec', ['-p', policy, process.execPath,
    '-e', "process.stdout.write(require('node:child_process').spawnSync('/usr/bin/true').error?.code || '')"],
  { encoding: 'utf8', timeout: 5000 });
  assert.equal(proof.status, 0);
  assert.match(proof.stdout, /^(EACCES|EPERM)$/);
  await assert.rejects(observe('/unused', ['POST /api/tailscale|team-owner|team-scope']), /outside its process sandbox/);
});
