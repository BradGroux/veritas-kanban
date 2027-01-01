// Exercise inline CLI guide commands on fresh personal servers. No external services.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { credentials, start } from '../../standalone/test/support.js';

const [binary, ...names] = process.argv.slice(2);
assert.ok(binary && isAbsolute(binary));
process.env.VERITAS_TEST_NATIVE = binary;

async function tasks({ call, state, write, actor }) {
  write('replace', { resource: 'projects', patch: { projects: ['Alpha', 'Beta'] } });
  write('create', { project: 1, title: 'Second task', backlog: true });
  const second = () => call('list').data.tasks.find((row) => row.id === 2);
  assert.equal(second().title, 'Second task');
  for (const [command, bin] of [
    ['board', ''],
    ['backlog', 'backlog'],
    ['archive', 'archive'],
    ['restore', ''],
  ]) {
    write(command, { task: 2 });
    assert.equal(second().bin, bin);
  }
  const change = (command, ...args) => {
    const { revision, version } = state();
    const input = [command, '1', ...args, String(revision), String(version)];
    if (command === 'assign') input.push(JSON.stringify({ owner: actor }));
    input.push(randomUUID());
    const saved = call(...input);
    assert.deepEqual(call(...input), saved);
  };
  change('assign');
  assert.equal(call('assignments', '1').owner, actor);
  for (const kind of ['dependsOn', 'verifies', 'related']) {
    change('add', kind, '2');
    const [link] = call('links', '1').links;
    assert.equal(link.kind, kind);
    assert.equal(link.target, 2);
    change('remove', kind, '2');
    assert.deepEqual(call('links', '1').links, []);
  }
  assert.equal(call('preview-plan', '1').summary, null);
}

async function access({ call, post, state, workspace }) {
  assert.deepEqual(call('api'), call('api', 'operations'));
  const capabilities = call('api', 'connections/capabilities');
  assert.equal(capabilities.workspace, workspace);
  assert.deepEqual(capabilities.caller, ['changes.read']);
  const base = { workspace, version: 1 };
  const grant = post('connections/reader', { ...base, scope: 'changes.read' });
  assert.ok(grant.id && grant.code);
  post('connections/reader', { ...base, disconnect: grant.id });
  const page = call('api', 'changes', 'limit=1');
  assert.equal(page.workspace, workspace);
  assert.ok(page.cursor);
  call('api', 'changes', 'cursor=' + page.cursor, 'limit=200');
  const issued = post('issueToken', { revision: state().revision, label: 'Guide test' });
  const summary = post('agent/summary', issued.code);
  assert.deepEqual(Object.keys(summary).sort(), ['agent', 'counts']);
  assert.deepEqual(summary.counts, [1, 0, 0, 0]);
  post('revokeToken', { revision: state().revision, id: summary.agent });
}

async function connections({ call, post, workspace }) {
  for (const resource of ['notes', 'gallery', 'deliveries']) {
    const reply = call('read', resource);
    assert.ok(reply.data);
  }
  assert.deepEqual(post('recordings', { workspace, task: 1, action: 'list' }).items, []);
  const owner = (command, extra = {}) =>
    post('connections/owner', { workspace, version: 1, command, ...extra });
  owner('list');
  const { code, grantId } = owner('create', {
    policy: {
      caller: 'Guide',
      project: '0',
      edition: '1',
      action: 'project.summary',
      fields: ['revision'],
      expires: Date.now() + 120000,
      maxRequests: 10,
      maxConcurrent: 1,
      maxMillis: 15000,
      maxCents: 0,
      approval: false,
    },
  });
  owner('resume', { grantId });
  const named = post('connections/caller/v1/discover', { code, request: { workspace } });
  const direct = post('connections/caller', {
    code,
    request: { workspace, version: 1, command: 'discover' },
  });
  assert.equal(named.grantId, grantId);
  assert.deepEqual(named.caller, ['project.summary']);
  assert.deepEqual(direct.caller, named.caller);
  assert.equal(direct.grantId, grantId);
  owner('revoke', { grantId });
}

const checks = { tasks, access, connections };
for (const name of names.length ? names : Object.keys(checks)) {
  assert.ok(Object.hasOwn(checks, name));
  const host = await start({ PATH: '' });
  try {
    const run = (args, body) => {
      const out = spawnSync(binary, args, {
        cwd: host.dir,
        timeout: 10000,
        encoding: 'utf8',
        env: {
          PATH: '',
          PORT: new URL(host.url).port,
          VERITAS_LINK_SESSION: join(host.dir, 'session'),
        },
        input: typeof body === 'string' ? body : JSON.stringify(body),
      });
      assert.equal(
        out.status,
        0,
        args[0] + ' ' + (args[0] === 'api' ? args[1] : '') + ' ' + out.stderr
      );
      return out.stdout && JSON.parse(out.stdout);
    };
    const call = (...args) => run(args);
    const post = (route, body) => run(['api', route, '--stdin'], body);
    post('setup', credentials);
    const state = () => call('api', 'state');
    const { workspace } = state();
    const actor =
      name === 'tasks'
        ? JSON.parse(await readFile(join(host.dir, 'session'), 'utf8')).actor
        : undefined;
    const write = (action, fields) => {
      const { revision, version } = state();
      return run([action], { workspace, revision, version, mutation: randomUUID(), ...fields });
    };
    write('initialize', { project: 'Alpha' });
    write('create', { project: 0, title: 'First task' });
    await checks[name]({ call, post, state, write, workspace, actor });
    call('logout');
    console.log('CLI guide passed:', name);
  } finally {
    await host.close();
  }
}
