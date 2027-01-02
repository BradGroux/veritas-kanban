// Check how signed-in coding clients behave when a run is cancelled, times out or has no sign-in.
// Uses real provider accounts and disposable repositories. Usage: node live-recovery.mjs ID [ID...]
// Set VERITAS_LIVE_TOOLS to a folder of client executables to use them in place of installed ones.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, symlink } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { fixture } from './fixture.mjs';
import { dispatch, profiles, providerCommand } from './providers.mjs';
import { execute } from './run.mjs';

const WORKING = 4000;
const LIMIT = 180000;
const tools = process.env.VERITAS_LIVE_TOOLS;
const locate = (cmd) => tools && existsSync(join(tools, cmd)) ? join(tools, cmd) : cmd;

async function attempt(profile, signal, started = () => {}) {
  const job = { ...fixture(), profile };
  const git = (...args) =>
    execFileSync('/usr/bin/git', args, { cwd: job.repository, encoding: 'utf8' }).trim();
  const groups = [];
  const began = Date.now();
  const outcome = { seconds: 0 };
  try {
    const revision = git('rev-parse', 'HEAD');
    try {
      const result = await execute(job, () => {}, signal, (context) => {
        const launch = (cmd, ...args) => {
          const child = context.launch(locate(cmd), ...args);
          if (child.pid) groups.push(child.pid);
          return child;
        };
        // The SDK starts its own process, so it is covered by the abort signal alone.
        const run = (cmd, args, input, extra) => new Promise((yes, no) => {
          const child = launch(cmd, args, extra);
          child.stdout.resume();
          child.on('error', () => no(Error('Could not start ' + cmd + '. Check installation.')));
          child.on('close', (code) => code === 0 ? yes()
            : no(Error(cmd + ' failed. Check provider authentication and version.')));
          child.stdin.end(input || undefined);
        });
        started();
        return dispatch({ ...context, launch, run });
      });
      execFileSync('/usr/bin/git', ['apply', '--check', '-'], { cwd: job.repository, input: result.diff });
      outcome.result = result.exit === 0 ? 'patch' : 'failed tests';
    } catch (error) {
      outcome.result = 'stopped';
      outcome.message = error.message.split('\n')[0].slice(0, 160);
    }
    outcome.seconds = Math.round((Date.now() - began) / 100) / 10;
    assert.equal(git('rev-parse', 'HEAD'), revision, 'The original commit changed');
    assert.equal(git('status', '--porcelain'), '', 'The original files changed');
    // A client can leave a short helper behind after it exits. Nothing may outlast a few seconds.
    const alive = (pid) => {
      try {
        process.kill(-pid, 0);
        return true;
      } catch {
        return false;
      }
    };
    for (let wait = 0; wait < 10 && groups.some(alive); wait++) await pause(500);
    outcome.leftRunning = groups.filter(alive).length;
    return outcome;
  } finally {
    await rm(job.repository, { recursive: true, force: true });
  }
}

// Same client, but with an empty home folder that holds no sign-in.
async function signedOut(profile) {
  const home = await mkdtemp(join(tmpdir(), 'veritas-signed-out-'));
  try {
    for (const folder of ['.local/bin', '.grok/bin', '.npm-global/bin']) {
      const names = await readdir(join(homedir(), folder)).catch(() => []);
      await mkdir(join(home, folder), { recursive: true });
      if (names.includes(providerCommand(profile)))
        await symlink(join(homedir(), folder, providerCommand(profile)), join(home, folder, providerCommand(profile)));
    }
    const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), '--once', profile], {
      env: { HOME: home, PATH: process.env.PATH, TMPDIR: tmpdir(), ...(tools ? { VERITAS_LIVE_TOOLS: tools } : {}) }, encoding: 'utf8', timeout: 60000,
    });
    return JSON.parse(child.stdout.trim().split('\n').at(-1) || '{"result":"no answer"}');
  } finally {
    await rm(home, { recursive: true, force: true });
  }
}

async function check(profile) {
  const checks = {};
  checks.request = await attempt(profile, AbortSignal.timeout(LIMIT));
  const cancel = new AbortController();
  checks.cancel = await attempt(profile, cancel.signal, () => setTimeout(() => cancel.abort(), WORKING));
  checks.timeout = await attempt(profile, AbortSignal.timeout(WORKING));
  checks.signedOut = await signedOut(profile);
  checks.reconnect = await attempt(profile, AbortSignal.timeout(LIMIT));
  const prompt = ['cancel', 'timeout'].every((name) => checks[name].seconds < 30);
  const passed = prompt && checks.request.result === 'patch' && checks.reconnect.result === 'patch' &&
    ['cancel', 'timeout', 'signedOut'].every((name) => checks[name].result === 'stopped') &&
    Object.values(checks).every((item) => item.leftRunning === 0);
  return { profile, passed, checks };
}

if (process.argv[2] === '--once') {
  console.log(JSON.stringify(await attempt(process.argv[3], AbortSignal.timeout(40000))));
} else {
  const selected = process.argv.slice(2);
  assert.ok(selected.length && selected.every((id) => profiles.includes(id)), 'Choose one or more provider IDs');
  for (const profile of selected) {
    const result = await check(profile);
    console.log(JSON.stringify(result));
    if (!result.passed) process.exitCode = 1;
  }
}
