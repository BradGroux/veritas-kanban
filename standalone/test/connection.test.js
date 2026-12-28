import { z } from 'zod';
import contract from '../../docs/v7/connection-v1.openapi.json' with { type: 'json' };

function verifyResponse(path, status, body) {
  const media = contract.paths[path].get.responses[status].content['application/json'];
  const schema = z.fromJSONSchema(contract.components.schemas[media.schema.$ref.split('/').at(-1)]);
  if (media.example) schema.parse(media.example);
  schema.parse(body);
}

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { credentials, start } from './support.js';
import { openReader, legacyReader } from '../connection-reader.js';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { importPage, nextPage } from '../example-connection.js';

test('member reads a page, checkpoints, reconnects and loses access after logout', async (t) => {
  const server = await start();
  t.after(() => server.close());
  let cookie = '',
    actor = '';
  async function call(path, data, status = 200, extra = {}) {
    const res = await fetch(server.url + '/api/' + path, {
      method: data ? 'POST' : 'GET',
      headers: {
        cookie,
        origin: server.url,
        'x-veritas-user': actor,
        'content-type': 'application/json',
        ...extra,
      },
      body: data && JSON.stringify(data),
    });
    assert.equal(res.status, status, path);
    if (res.headers.has('set-cookie')) cookie = res.headers.get('set-cookie').split(';')[0];
    const body = status === 304 ? {} : await res.json();
    if (body.actor) actor = body.actor;
    return body;
  }
  await call('setup', credentials);
  const s = await call('state');
  const task = {
    id: 1,
    p: 0,
    title: 'Earlier title',
    desc: 'token = test-secret',
    owner: -1,
    reviewer: -1,
    s: 0,
    type: 0,
    minutes: 0,
    date: '',
    bin: '',
    checks: [],
    events: [],
  };
  const data = {
    ...s.prefs,
    projects: ['Project'],
    types: ['Content'],
    messages: [],
    templates: [],
    tasks: [task],
  };
  let state = await call('save', { ...s, name: credentials.name, data });
  task.title = 'Fixed title';
  task.desc = '/Users/test/private';
  const edit = {
    ...state,
    mutation: crypto.randomUUID(),
    name: credentials.name,
    data,
  };
  const [a, b] = await Promise.all([call('save', edit), call('save', edit)]);
  assert.deepEqual(a, b);
  assert.equal(a.revision, state.revision + 1);
  await call('save', { ...edit, name: 'Changed name' }, 409);
  await call('save', { ...edit, mutation: crypto.randomUUID() }, 409);

  assert.deepEqual(await call('save', edit), a);
  const workspace = (await call('changes')).workspace;
  for (const version of ['0', '2'])
    await call('changes', null, 406, { 'x-veritas-connection-version': version });
  const grant = () =>
    openReader(server.url, workspace, actor, (url, options) =>
      fetch(url, { ...options, headers: { ...options.headers, cookie } })
    );
  const request = { workspace, version: 1, scope: 'changes.read' };
  await call('connections/reader', { ...request, version: 2 }, 406);
  await call('connections/reader', { ...request, scope: 'tasks.write' }, 400);
  const connect = async () => {
    const { code, id } = await call('connections/reader', request);
    const host = (url, options) =>
      fetch(url, { ...options, headers: { ...options.headers, 'x-veritas-reader': code } });
    const local = openReader(server.url, workspace, actor, host);
    return { id, read: local.read };
  };
  const local = await connect();
  const manage = (manage, id) =>
    call('connections/reader', { workspace, version: 1, manage, ...(id ? { id } : {}) });
  const other = await connect();
  const listing = await manage('list');
  assert.equal(listing.readers.length, 2);
  for (const item of listing.readers) {
    assert.equal(item.remaining, 1000);
    assert.equal(item.scope, 'changes.read');
    assert.equal(item.spend, 0);
    assert.equal(item.code, undefined);
    assert.equal(item.session, undefined);
  }
  await manage('pause', other.id);
  await assert.rejects(nextPage(other.read), { status: 403 });
  await manage('pauseAll');
  await assert.rejects(nextPage(local.read), { status: 403 });
  await call('connections/reader', request, 403);
  await manage('resumeAll');
  await assert.rejects(nextPage(other.read), { status: 403 });
  await manage('resume', other.id);
  await nextPage(other.read);
  const replacement = await manage('rotate', other.id);
  assert.equal(replacement.remaining, 998);
  await assert.rejects(nextPage(other.read), { status: 401 });
  const fresh = openReader(server.url, workspace, actor, (url, options) =>
    fetch(url, {
      ...options,
      headers: { ...options.headers, 'x-veritas-reader': replacement.code },
    })
  );
  await nextPage(fresh.read);
  await call('connections/reader', { workspace, version: 1, disconnect: other.id });
  await assert.rejects(nextPage(fresh.read), { status: 401 });
  for (const path of Object.keys(contract.paths)) {
    const response = await local.read(path);
    assert.equal(response.status, 200);
    verifyResponse(path, 200, await response.json());
  }
  const file = join(server.dir, 'test-projection.sqlite');
  let projection = new DatabaseSync(file);
  assert.deepEqual(await importPage(projection, local.read, workspace, 1), {
    count: 1,
    more: true,
  });
  projection.close();
  const head = await nextPage(local.read, null, 1);
  assert.equal(head.records.length, 1);
  await call('connections/reader', { workspace, version: 1, disconnect: local.id });
  await assert.rejects(nextPage(local.read), { status: 401 });
  const pending = await connect();
  const reader = grant();
  for (const version of ['0', '2', '99'])
    verifyResponse('/api/connections/capabilities', 406,
      await call('connections/capabilities', null, 406, { 'x-veritas-connection-version': version }));
  await call('connections/capabilities', null, 401, {
    'x-veritas-connection-version': '1',
    'x-veritas-user': crypto.randomUUID(),
  });
  await assert.rejects(reader.read('/api/state'), /Unsupported/);
  const first = await nextPage(reader.read, null, 1);
  assert.equal(first.records.length, 1);
  assert.ok(first.more);
  reader.disconnect();
  await assert.rejects(nextPage(reader.read, first.checkpoint), { name: 'AbortError' });
  await server.restart();
  await assert.rejects(nextPage(pending.read), { status: 401 });
  const second = await connect();
  projection = new DatabaseSync(file);
  t.after(() => projection.close());
  projection.exec(
    "CREATE TRIGGER stop_write BEFORE INSERT ON checkpoints BEGIN SELECT RAISE(ABORT,'Disk failure'); END"
  );
  await assert.rejects(importPage(projection, second.read, workspace, 1), /Disk failure/);
  assert.equal(projection.prepare('SELECT seq FROM records').get().seq, 1);
  assert.equal(projection.prepare('SELECT seq FROM checkpoints').get().seq, 1);
  projection.exec('DROP TRIGGER stop_write');
  const concurrent = await Promise.allSettled([
    importPage(projection, second.read, workspace, 1),
    importPage(projection, second.read, workspace, 1),
  ]);
  assert.equal(concurrent.filter((r) => r.status === 'fulfilled').length, 1);
  assert.match(
    concurrent.find((r) => r.status === 'rejected').reason.message,
    /Checkpoint changed/
  );
  assert.equal((await importPage(projection, second.read, workspace)).count, 0);
  assert.deepEqual(
    projection
      .prepare('SELECT seq FROM records')
      .all()
      .map((r) => r.seq),
    [2]
  );
  const saved = JSON.parse(JSON.stringify(first.checkpoint));
  const last = await nextPage(second.read, saved);
  assert.equal(last.records.length, 1);
  assert.equal(last.records[0].id, first.records[0].id);
  assert.equal(last.records[0].kind, 'updated');
  assert.deepEqual((await nextPage(second.read, last.checkpoint)).records, []);
  await assert.rejects(nextPage(second.read, { ...saved, cursor: 'gone' }), { status: 410 });
  assert.equal((await call('state')).revision, a.revision);
  await call('logout', {});
  await assert.rejects(nextPage(second.read, saved), { status: 401 });
});
test('bounded retries, invalid records, repeated events and incompatible discovery', async () => {
  const caps = {
    version: 1,
    direction: 'read',
    workspace: 'w',
    changes: { path: '/api/changes', maxPage: 200 },
    caller: ['changes.read'],
  };
  const event = {
    seq: 1,
    revision: 2,
    kind: 'created',
    task: 1,
    actor: 'person',
    at: 1,
    fields: ['title'],
  };
  const page = { workspace: 'w', cursor: 'c', more: false, events: [event] };
  const read = async (path) => Response.json(path === caps.changes.path ? page : caps);
  const waits = [];
  let count = 0;
  const first = await nextPage(
    async (p) => (++count <= 2 ? new Response(null, { status: 429 }) : read(p)),
    null,
    50,
    (n) => waits.push(n)
  );
  assert.deepEqual(waits, [250, 500]);
  assert.deepEqual((await nextPage(read, first.checkpoint)).records, []);
  let calls = 0;
  await assert.rejects(
    nextPage(
      async () => {
        calls++;
        return new Response(null, { status: 503 });
      },
      null,
      50,
      async () => {}
    ),
    { status: 503 }
  );
  assert.equal(calls, 3);
  for (const bad of [
    { task: -1 },
    { kind: 'other' },
    { fields: [null] },
    { revision: '2' },
    { seq: 0 },
  ]) {
    page.events = [{ ...event, ...bad }];
    await assert.rejects(nextPage(read), /Invalid event/);
  }
  caps.version = 2;
  await assert.rejects(nextPage(read), /Unsupported connection/);
});
test('legacy adapters have no polling and call only the requested reader', async () => {
  const service = {
    listAudits: () => ['audit'],
    getSyncState: () => ({ lastSyncAt: null }),
    startPolling: () => assert.fail(),
    sync: () => assert.fail(),
  };
  assert.deepEqual(await legacyReader(service, 'tracker').read(), ['audit']);
  assert.deepEqual(await legacyReader(service, 'github').read(), { lastSyncAt: null });
  assert.throws(() => legacyReader(service, 'other'));
});

test('replays are idempotent and inconsistent pages leave the prior checkpoint intact', async (t) => {
  const db = new DatabaseSync(':memory:');
  t.after(() => db.close());
  const caps = {
    workspace: 'team',
    version: 1,
    direction: 'read',
    caller: ['changes.read'],
    changes: { path: '/api/changes', maxPage: 200 },
  };
  const event = {
    task: 1,
    seq: 1,
    kind: 'created',
    fields: ['title'],
    at: 1,
    actor: 'owner',
    revision: 5,
  };
  let page = { workspace: 'team', more: false, cursor: 'one', events: [event, { ...event }] };
  const read = async (path) => Response.json(path === caps.changes.path ? page : caps);
  const run = () => importPage(db, read, 'team');
  assert.equal((await run()).count, 1);
  const second = { ...event, seq: 2, task: 2, revision: 6 };
  for (const events of [
    [second, { ...second, task: 3 }],
    [second, { ...event, seq: 3, revision: 3 }],
    [null],
    [{ ...second, seq: 3 }],
  ]) {
    page = { ...page, cursor: 'two', events };
    await assert.rejects(run(), /Conflicting|backwards|Invalid event|Unexpected sequence/);
    assert.equal(db.prepare('SELECT cursor FROM checkpoints').get().cursor, 'one');
    assert.equal(db.prepare('SELECT count(*) n FROM records').get().n, 1);
  }
  page.events = [second];
  assert.equal((await run()).count, 1);
  assert.equal(db.prepare('SELECT count(*) n FROM records').get().n, 2);
});

test('existing service reads share one call, isolate returned records and stop on disconnect', async () => {
  for(const [kind,method,value] of [
    ['tracker','listAudits',[{id:'audit-7',status:'success',validation:{warnings:[]}}]],
    ['github','getSyncState',{lastSyncAt:null,issueMappings:{'42':'task-7'}}],
  ]) {
    const original=structuredClone(value);
    let calls=0, release;
    const service={ [method]() {
      assert.equal(this,service);
      calls++;
      return new Promise(resolve=>{release=()=>resolve(value)});
    }};
    const client=legacyReader(service,kind);
    const reads=Promise.all([client.read(),client.read()]);
    await Promise.resolve();
    assert.equal(calls,1);
    release();
    const [first,second]=await reads;
    if(kind==='tracker')first[0].validation.warnings.push('local note');
    else first.issueMappings['42']='changed';
    assert.deepEqual(second,original);
    assert.deepEqual(value,original);
    const late=client.read();
    await Promise.resolve();
    client.disconnect();
    await assert.rejects(late,{name:'AbortError'});
    release();
    await assert.rejects(client.read(),{name:'AbortError'});
    assert.equal(calls,2);
  }
});
