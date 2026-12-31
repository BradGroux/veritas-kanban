// Test driver only. Neither the host nor the command under test can find Node.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chmod, lstat, readFile, symlink } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { credentials, start } from '../../standalone/test/support.js';

const binary = process.argv[2];
assert.ok(binary && isAbsolute(binary));
process.env.VERITAS_TEST_NATIVE = binary;
const host = await start({ PATH: '', PORT: 'invalid', VERITAS_DATA: '/dev/null' });
try {
  const path = (file) => join(host.dir, file);
  const session = path('session');
  const env = {
    PATH: '',
    VERITAS_DATA: host.dir,
    PORT: new URL(host.url).port,
    VERITAS_LINK_SESSION: session,
  };
  const vk = (args, input = '', status = 0, options = {}) => {
    const p = spawnSync(binary, args, {
      cwd: host.dir,
      env: { ...env, ...options },
      encoding: 'utf8',
      timeout: 15000,
      input: typeof input === 'string' ? input : JSON.stringify(input),
    });
    assert.equal(p.status, status, args[0] + ' ' + (p.error?.code ?? p.stderr));
    assert.doesNotMatch(p.stdout + p.stderr, /vk7[^ ]*=|test passphrase|BEGIN PRIVATE KEY/);
    if (status) assert.equal(p.stdout, '');
    return p.stdout.trim();
  };
  const json = (args, input) => JSON.parse(vk(args, input));
  const help = vk(['--help']);
  for (const cmd of [[], ['-h'], ['help']]) assert.equal(vk(cmd), help);
  assert.equal(vk(['--version']), 'vk 7.0.0');
  assert.equal(json(['status']).status, 'ok');
  assert.equal(json(['diagnostics']).session, 'invalid-file');
  json(['api', 'setup', '--stdin'], credentials);
  const original = await readFile(session, 'utf8');
  assert.equal((await lstat(session)).mode & 0o777, 0o600);
  vk(['login', credentials.username], credentials.password, 1);
  assert.equal(await readFile(session, 'utf8'), original);
  const state = json(['api', 'state']);
  assert.equal(state.workspace, JSON.parse(original).workspace);
  assert.equal(json(['diagnostics']).session, 'valid-file');
  vk(['list'], '', 1, { PORT: '1' });
  vk(['list'], '', 1, { VERITAS_TEAM_HOST: 'https://localhost' });
  await symlink(session, path('link'));
  vk(['list'], '', 1, { VERITAS_LINK_SESSION: path('link') });
  await chmod(session, 0o644);
  vk(['list'], '', 1);
  await chmod(session, 0o600);
  vk(['initialize'], { workspace: randomUUID(), project: 'Wrong' }, 1);
  vk(['run'], { action: 'schedule', workspace: randomUUID() }, 1);
  vk(['run'], '{', 1);
  assert.equal(json(['api', 'state']).revision, state.revision);
  const workflow = randomUUID();
  const edition = {
    name: 'Native check',
    edition: 1,
    trigger: 'manual',
    steps: [
      { kind: 'approval', label: 'Owner', next: 1 },
      { kind: 'result', label: 'Confirmed', field: 'title' },
    ],
  };
  json(['api', 'save', '--stdin'], {
    name: credentials.name,
    mutation: randomUUID(),
    revision: state.revision,
    version: state.version,
    data: {
      ...state.prefs,
      projects: ['CLI'],
      types: ['Work'],
      templates: [],
      messages: [],
      tasks: [],
      workflows: [{ id: workflow, archived: false, editions: [edition] }],
    },
  });
  const run = {
    action: 'schedule',
    id: randomUUID(),
    workflow,
    edition: 1,
    due: Date.now() + 60000,
    project: 0,
    approver: state.accounts[state.slot].id,
    event: { title: 'Review', units: 0, ready: true },
  };
  const scheduled = json(['run'], run);
  assert.equal(scheduled.status, 'scheduled');
  assert.deepEqual(json(['run'], run), scheduled);
  assert.ok(json(['worker', 'stdio'], { command: 'discover' }));
  const messages = vk(
    ['mcp'],
    '{\n' + JSON.stringify({ jsonrpc: '2.0', method: 'tools/list', id: 1 }) + '\n'
  );
  assert.deepEqual(
    messages.split('\n').map((line) => JSON.parse(line).error.code),
    [-32700, -32002]
  );
  const file = path('archive'),
    report = path('report.json');
  const info = json(['operator', 'backup', file]);
  assert.deepEqual(json(['verify', file]), info);
  assert.equal(vk(['migrate', 'server', file, report]), 'Private migration report saved.');
  assert.equal((await lstat(report)).mode & 0o777, 0o600);
  vk(['migrate', 'server', file, report], '', 1);
  assert.equal(json(['operator', 'restore', file, path('restored')]).locked, 1);
  vk(['logout']);
  await assert.rejects(lstat(session), { code: 'ENOENT' });
  console.log(
    JSON.stringify({
      emptyPath: true,
      privateSession: true,
      scheduledOnce: true,
      restoredLocked: true,
    })
  );
} finally {
  await host.close();
}
