// Run only on a signed build from this checkout. Each task still requires native approval.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { constants, copyFileSync, cpSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { checkInstalled, codexPairing } from '../runner/installed.mjs';
import { profiles } from '../runner/providers.mjs';
import { verifyAssignments } from './coding-results.mjs';
import { inspect } from './inspect-signed.mjs';

const [channel, app, selected] = process.argv.slice(2);
assert.ok(['direct', 'testflight'].includes(channel));
assert.ok(['--all', '--chatgpt'].includes(selected) || profiles.includes(selected));
const git = (...args) =>
  execFileSync('git', args, { cwd: import.meta.dirname, encoding: 'utf8' }).trim();
const signed = inspect(app, channel === 'testflight');
assert.equal(signed.commit, git('rev-parse', 'HEAD'));
assert.equal(git('status', '--porcelain'), '');
console.log(channel, signed.build, signed.commit);

const folder = 'Library/Application Scripts/io.digitalmeld.veritas.mac';
const scripts = join(homedir(), folder);
const action = join(scripts, 'veritas-run-rehearsal');
const root = mkdtempSync('/tmp/veritas-coding-');
let modules;
let installed = false;
try {
  execFileSync('/bin/bash', ['../runner/install.sh'], {
    cwd: import.meta.dirname,
    env: { ...process.env, HOME: root },
    timeout: 120000,
  });
  checkInstalled(root);
  const stage = join(root, folder);
  const dir = readdirSync(stage).find(name => /^runner\.[a-zA-Z0-9]{8}$/.test(name));
  assert.ok(dir);
  mkdirSync(scripts, { recursive: true, mode: 0o700 });
  mkdirSync(join(scripts, dir), { mode: 0o700 });
  modules = join(scripts, dir);
  cpSync(join(stage, dir), modules, { recursive: true, verbatimSymlinks: true });
  copyFileSync(join(stage, 'veritas-run'), action, constants.COPYFILE_EXCL);
  installed = true;
  if (selected === '--chatgpt') {
    checkInstalled(homedir(), true);
    const output = execFileSync(signed.binary, ['--rehearse-release', '--live-codex'], {
      timeout: 420000, encoding: 'utf8',
    });
    assert.match(output, /Verified two saved task replies, unchanged task and cancellation. ChatGPT via Codex/);
    console.log(output.trim().split('\n').at(-1));
  }
  const assignments = selected === '--chatgpt' ? [] : selected === '--all' ? profiles : [selected];
  let pairing;
  const passed = verifyAssignments(assignments, (profile) => {
    if (profile === 'codex-sdk') pairing = codexPairing(homedir(), true);
    else checkInstalled(homedir(), true);
    return spawnSync(signed.binary, [
      '--rehearse-release', '--coding-check', '--isolated-action', '--provider=' + profile,
    ], {
      env: { HOME: homedir(), PATH: '/usr/bin:/bin' },
      encoding: 'utf8',
      timeout: 660000,
    });
  }, (result) => {
    console.log(JSON.stringify({ channel, build: signed.build, revision: signed.commit, ...result,
      ...(result.profile === 'codex-sdk' ? { pairing } : {}) }));
  });
  if (!passed) process.exitCode = 1;
} finally {
  if (installed) rmSync(action, { force: true });
  if (modules) rmSync(modules, { recursive: true, force: true });
  rmSync(root, { recursive: true, force: true });
}
