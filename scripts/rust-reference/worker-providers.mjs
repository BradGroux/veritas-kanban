import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execute, providerSettings } from '../../mac/runner/run.mjs';
import { piProfile } from '../../standalone/pi.js';
import { reportStatus } from '../../standalone/rex-monitor.js';

const original = 'module.exports = (price, quantity) => price + quantity;\n';
const edited = 'module.exports = (price, quantity) => price * quantity;\n';

// The coding provider is an injected function, using a temporary Git repository.
// Git has a fixed fixture clock. Keep the patch and test exit code, but leave out
// temp paths, test timings and the prompt. Test names are retained as observations.
export async function codingProvider(dir) {
  await writeFile(join(dir, 'price.cjs'), original);
  await writeFile(join(dir, 'price.test.cjs'), `
    const test = require('node:test');
    const assert = require('node:assert/strict');
    const total = require('./price.cjs');
    test('multiple units', () => assert.equal(total(125, 3), 375));
    test('empty order', () => assert.equal(total(125, 0), 0));
  `);
  const git = (...args) => execFileSync('/usr/bin/git', [
    '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false',
    '-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.invalid', ...args,
  ], {
    cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    env: { HOME: dir, PATH: '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_AUTHOR_DATE: '2026-01-01T12:00:00Z', GIT_COMMITTER_DATE: '2026-01-01T12:00:00Z' },
  }).trim();
  git('init', '-q');
  git('add', '.');
  git('commit', '-qm', 'Fixture');
  const revision = git('rev-parse', 'HEAD');
  const input = {
    profile: 'codex-cli', repository: dir, expectedRevision: revision,
    title: 'Fix the order total', description: 'Multiply price and quantity.', test: 'node',
  };
  const events = [];
  let dispatches = 0;
  async function run(operation, changes = {}, mode = 'success') {
    const controller = new AbortController();
    const progress = text => events.push({ operation, status: 'progress', text });
    try {
      const result = await execute({ ...input, ...changes }, progress, controller.signal, async ({ cwd }) => {
        dispatches++;
        await writeFile(join(cwd, 'price.cjs'), mode === 'fail' ? 'module.exports = () => 0;\n' : edited);
        if (mode === 'interrupt') controller.abort(Error('Reference provider cancelled'));
      });
      events.push({
        operation, status: result.exit, command: result.command, dispatches,
        sameRevision: result.revision === revision, patch: result.diff,
        checks: result.log.split('\n').flatMap(line => {
          const match = /^(?:✔|✖|(?:not )?ok \d+ -) (multiple units|empty order)\b/.exec(line);
          return match ? [{ name: match[1], passed: /^(?:✔|ok )/.test(line) }] : [];
        }),
      });
    } catch (error) {
      events.push({ operation, status: error.name, error: error.message, dispatches });
    }
  }
  await run('deny stale revision', { expectedRevision: 'stale' });
  await run('deny oversized input', { title: 'x'.repeat(16001), description: '' });
  await run('cancel after edit', {}, 'interrupt');
  await run('record failing verification', {}, 'fail');
  await run('retry and verify patch');
  events.push({
    operation: 'verify original checkout', status: 'read',
    originalUnchanged: await readFile(join(dir, 'price.cjs'), 'utf8') === original,
    sameRevision: git('rev-parse', 'HEAD') === revision,
    workingTree: git('status', '--porcelain'),
  });
  try {
    providerSettings('buzz-agent', { BUZZ_AGENT_PROVIDER: 'anthropic', ANTHROPIC_BASE_URL: 'https://fixture.invalid' });
    events.push({ operation: 'reject custom provider destination', status: 'accepted' });
  } catch (error) {
    events.push({ operation: 'reject custom provider destination', status: error.name, error: error.message });
  }
  return { source: 'issue:2439', surface: 'provider', scenario: 'mac-action-isolated-assignment', events };
}

// Simulate replies over the actual Pi local subprocess protocol. Its generated RPC
// IDs stay inside the subprocess, which echoes or deliberately mismatches them.
async function piProvider(dir) {
  const events = [];
  for (const mode of ['available', 'missing', 'bad-id', 'unsupported', 'hang']) {
    const root = join(dir, mode);
    await mkdir(root);
    const entry = join(root, 'cli.mjs');
    await writeFile(entry, `
      import { readFileSync } from 'node:fs';
      const mode = ${JSON.stringify(mode)};
      if (process.argv[2] === '--version') {
        console.log(mode === 'unsupported' ? '2.0.0' : '1.8.0');
        process.exit();
      }
      if (process.env.PI_OFFLINE !== '1') process.exit(2);
      if (mode === 'hang') setInterval(() => {}, 100);
      else {
        const model = { provider: 'fixture', id: 'offline-model' };
        const data = {
          get_state: { isStreaming: false, messageCount: 0, pendingMessageCount: 0, model },
          get_session_stats: { totalMessages: 0, toolCalls: 0 },
          get_available_models: { models: mode === 'missing' ? [] : [model] },
          abort: {},
        };
        for (const line of readFileSync(0, 'utf8').trim().split('\\n')) {
          const { id, type } = JSON.parse(line);
          console.log(JSON.stringify({ type: 'response', command: type, success: true,
            id: mode === 'bad-id' ? 'wrong' : id, data: data[type] }));
        }
      }
    `);
    const profile = piProfile(entry, mode === 'hang' ? 900 : 5000);
    const pending = profile.check();
    const coalesced = pending === profile.check();
    let result = await pending;
    events.push({ operation: mode, status: result.protocol, coalesced, ...result });
    if (mode === 'available') {
      await writeFile(join(root, 'changed.js'), 'export {};\n');
      result = await profile.check();
      events.push({ operation: 'retry with changed bundle', status: result.policy, ...result });
    }
  }
  return { source: 'issue:1913', surface: 'provider', scenario: 'pi-offline-discovery-and-retry', events };
}

function rexProvider() {
  const events = ['working', 'blocked', 'permission', 'finished', 'failed', '\x1b]fictional\n'].map(input => ({
    operation: input.startsWith('\x1b') ? 'unsupported state' : input,
    status: reportStatus(input),
    programStatus: reportStatus(input, true),
  }));
  return { source: 'issue:1919', surface: 'provider', scenario: 'rex-sanitized-status', events };
}

export async function captureProviders() {
  const dir = await mkdtemp(join(tmpdir(), 'veritas-rs00-provider-'));
  try {
    const coding = join(dir, 'coding');
    const pi = join(dir, 'pi');
    await mkdir(coding);
    await mkdir(pi);
    return [await codingProvider(coding), await piProvider(pi), rexProvider()];
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
