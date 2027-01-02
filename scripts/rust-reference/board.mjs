import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { expect, workspaceFixture } from './identity-support.mjs';

async function exercise(binary) {
  const root = await mkdtemp(join(tmpdir(), 'veritas-board-'));
  let fixture;
  try {
    fixture = await workspaceFixture(root, 'commands', binary);
    const start = () => fixture.start({ teamMode: false });
    await start();
    const owner = fixture.client(), peer = fixture.client();
    const call = async (client, route, body, status = 200) =>
      expect(await client.call(route, body, { remote: false }), status,
        (binary ? 'native ' : 'reference ') + route + ' ' + (body?.action ?? ''));
    await call(owner, 'setup', fixture.login);
    const { code } = await call(owner, 'invite', { label: 'Second' });
    await call(peer, 'join', { code, username: 'helper', name: 'Fixture helper', password: 'Fictional member phrase 433' });
    const state = () => call(owner, 'state');
    const { workspace } = await state();
    const first = owner.session.actor, second = peer.session.actor;
    const trace = {};
    const record = (key, value) => {
      trace[key] = JSON.parse(JSON.stringify(value, (field, v) => {
        if (v === workspace) return 'workspace';
        if (v === first) return 'first';
        if (v === second) return 'second';
        if (['at', 'archivedAt'].includes(field) && Number.isSafeInteger(v) && v > 0) return 'clock';
        return v;
      }));
    };
    async function change(route, body, expected = 200) {
      const { revision, version } = await state();
      const request = { workspace, revision, version, mutation: randomUUID(), ...body };
      const reply = await call(owner, route, request, expected);
      if (expected === 200) {
        assert.deepEqual(await call(owner, route, request), reply);
        record(route + '-' + body.action + '-' + version, reply);
      }
      return request;
    }
    const work = (action, extra) => change('workspace', { action, ...extra });
    await work('initialize', { project: 'Alpha' });
    await work('replace', { resource: 'projects', patch: { projects: ['Alpha', 'Beta'] } });
    await work('create', { title: ' First ', project: 0, date: '2028-02-29', checks: ['Review'] });
    await work('create', { title: 'Second', project: 1, backlog: true });
    await work('board', { task: 2 });
    const edit = await change('tasks', { action: 'edit', task: 1, patch: { desc: 'Content', date: '2027-02-01' } });
    await call(owner, 'tasks', { ...edit, mutation: randomUUID() }, 409);
    await change('tasks', { action: 'edit', task: 1, patch: { date: '2027-02-29' } }, 400);
    await change('assignments', { action: 'assign', task: 1, patch: { owner: second, reviewer: first, watchers: [second] } });
    const link = { v: 1, kind: 'dependsOn', target: 2 };
    await change('links', { action: 'add', task: 1, link });
    const list = { action: 'list', workspace, task: 1 };
    await work('archive', { task: 2 });
    await call(owner, 'tasks', { ...list, task: 2 }, 404);
    record('inaccessible', await call(owner, 'links', list));
    await work('restore', { task: 2 });
    await work('backlog', { task: 2 });
    await work('board', { task: 2 });
    const previousState = await state();
    const offline = { ...previousState.shared, ...previousState.prefs, dark: true, draft: 'Private draft' };
    offline.tasks.find(row => row.id === 1).p = 1;
    offline.tasks.find(row => row.id === 2).s = 3;
    await change('save', { name: fixture.login.name, data: offline });
    let previous = 'member';
    for (const role of ['owner', 'member', 'admin', 'reviewer', 'viewer']) {
      const client = role === 'owner' ? owner : peer;
      if (client === peer && role !== previous) {
        await call(owner, 'role', { id: second, previous, role });
        previous = role;
      }
      for (const route of ['tasks', 'assignments', 'links']) record(role + route, await call(client, route, list));
      for (const resource of ['projects', 'tasks', 'types']) {
        record(role + resource + ' read', await call(client, 'workspace', { action: 'read', workspace, resource }));
      }
      const activity = await call(client, 'activity', { project: 1, actor: first });
      assert.ok(activity.rows.length);
      record(role + ' activity', activity);
      const metrics = await call(client, 'metrics', {});
      assert.ok(metrics.events.some(e => e.done));
      record(role + ' metrics', metrics);
      const current = await call(client, 'state');
      assert.equal(current.prefs.draft === 'Private draft', client === owner);
      if (role === 'viewer' || role === 'reviewer') {
        await call(client, 'tasks', { ...edit, mutation: randomUUID(), revision: current.revision, version: current.version }, 403);
      }
    }
    await fixture.stop();
    await start();
    const reopened = await state();
    assert.equal(reopened.prefs.draft, 'Private draft');
    assert.equal(reopened.shared.tasks.find(t => t.id === 1).p, 1);
    record('reopened', reopened.shared);
    await change('links', { action: 'remove', task: 1, link });
    record('removed', await call(owner, 'links', list));
    return trace;
  } finally {
    await fixture?.stop();
    await rm(root, { recursive: true, force: true });
  }
}
assert.ok(isAbsolute(process.argv[2]));
const reference = await exercise();
const native = await exercise(process.argv[2]);
for (const key of new Set([...Object.keys(reference), ...Object.keys(native)])) {
  try { assert.deepEqual(native[key], reference[key]); } catch (error) { console.error(key); throw error; }
}
console.log('Matched ' + Object.keys(reference).length + ' board observations across five roles and restart.');
