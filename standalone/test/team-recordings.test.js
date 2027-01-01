import { backupWorkspace, verifyWorkspaceBackup, restoreWorkspace } from '../store.js';
import { automaticBackups } from '../automatic-backups.js';
import { readFile, writeFile } from 'node:fs/promises';
import { mkdtemp, copyFile, stat, rm, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import test from 'node:test';
import assert from 'node:assert/strict';
import { credentials, start } from './support.js';
import { teamRecordings } from '../team-recordings.js';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
test('team access, retry, two tasks, restart, and removal', async (t) => {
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
    tasks: [task, { ...task, id: 2, title: 'Second' }],
  };
  let state = await call('save', { ...s, name: credentials.name, data });

  const workspace = s.workspace;
  const video = Buffer.alloc(320000);
  video.write('ftyp', 4);
  const upload = {
    action: 'save',
    workspace,
    task: 1,
    data: video.toString('base64'),
    type: 'video/mp4',
  };
  const ref = await call('recordings', upload);
  assert.deepEqual(await call('recordings', upload), ref);
  await call('recordings', { ...upload, guide: {} }, 400);
  await call('recordings', { ...upload, task: 2 });
  const db = new DatabaseSync(join(server.dir, 'recordings-' + workspace + '.sqlite'), {
    readOnly: true,
  });
  t.after(() => db.close());
  assert.equal(db.prepare('SELECT count(*) n FROM clips').get().n, 1);
  assert.equal(db.prepare('SELECT count(*) n FROM history').get().n, 2);
  assert.equal((await call('state')).revision, state.revision);
  const file = join(server.dir, 'manual.json');
  const meta = backupWorkspace(server.dir, file);
  assert.equal(meta.recordings.clips, 1);
  assert.equal(meta.recordings.links, 2);
  assert.equal(meta.recordings.history, 2);
  assert.equal(verifyWorkspaceBackup(file).recordings.bytes, 320000);
  const check = automaticBackups(server.dir, { initial: () => false });
  assert.equal(check(new Date('2099-01-01')).error, false);
  const daily = join(server.dir, 'automatic-backups', '2099-01-01.json');
  assert.deepEqual(verifyWorkspaceBackup(daily).recordings, meta.recordings);
  const contents = await readFile(file, 'utf8');
  assert.equal(JSON.parse(contents).manifest.version, 2);
  const bad = join(server.dir, 'broken.json');
  await writeFile(bad, contents.replace(upload.data, 'x' + upload.data.slice(1)));
  assert.throws(() => restoreWorkspace(bad, join(server.dir, 'bad')));
  for (const [i, backup] of [daily, file].entries()) {
    const dest = join(server.dir, 'restored-' + i);
    restoreWorkspace(backup, dest);
    const copy = teamRecordings(dest, workspace);
    try {
      const read = (task, action) =>
        copy.handle(
          { id: actor, role: 'owner' },
          { workspace, task, id: ref.id, action },
          () => {}
        );
      assert.equal(read(1, 'play').data, upload.data);
      read(1, 'unlink');
      assert.equal(read(2, 'export').data, upload.data);
    } finally {
      copy.close();
    }
  }
  await server.restart();
  const read = (action, task = 1, status = 200) =>
    call('recordings', { workspace, action, task, id: ref.id }, status);
  assert.deepEqual(await read('seek'), { ok: true, type: upload.type });
  assert.equal((await read('export')).data, upload.data);
  await read('play', 42, 404);
  await read('unlink');
  await read('unlink');
  await read('play', 1, 404);
  assert.equal((await read('play', 2)).data, upload.data);
  await call('logout', {});
  const denied = await call('recordings', { workspace, action: 'list', task: 2 }, 401);
  assert.equal(denied.items, undefined);
  assert.ok(!JSON.stringify(denied).includes(ref.id));
  await read('play', 2, 401);
});

test('server storage at 1, 10 and 100 clips, rollback and recovery', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'vk-clips-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const workspace = crypto.randomUUID();
  const name = 'recordings-' + workspace + '.sqlite';
  const actor = { id: crypto.randomUUID(), role: 'member' };
  const video = Buffer.alloc(320000);
  video.write('ftyp', 4);
  const save = {
    workspace,
    task: 1,
    action: 'save',
    type: 'video/mp4',
    data: video.toString('base64'),
  };
  const list = { workspace, task: 1, action: 'list' };
  let media = teamRecordings(dir, workspace);
  const verify = (task) => assert.equal(task, 1);
  const run = (input, user = actor) => media.handle(user, input, verify);
  const inject = new DatabaseSync(join(dir, name));
  inject.exec(
    "CREATE TRIGGER fail BEFORE INSERT ON links BEGIN SELECT RAISE(ABORT,'interrupted'); END"
  );
  assert.throws(() => run(save), /interrupted/);
  assert.equal(inject.prepare('SELECT count(*) n FROM clips').get().n, 0);
  inject.exec('DROP TRIGGER fail');
  inject.close();
  for (const role of ['viewer', 'reviewer'])
    assert.throws(() => run(save, { ...actor, role }), /edit access/);
  let total = 0;
  const expected = [];
  for (let i = 1; i <= 100; i++) {
    video.writeUInt32LE(i, 24);
    const data = video.toString('base64');
    const start = performance.now();
    const { id } = run({ ...save, data });
    total += performance.now() - start;
    expected.push(id);
    if (![1, 10, 100].includes(i)) continue;
    const use = { task: 1, workspace, id };
    for (const action of ['seek', 'play', 'export', 'unlink']) {
      assert.throws(
        () =>
          media.handle(actor, { ...use, action }, () => {
            throw Error('revoked');
          }),
        /revoked/
      );
    }
    media.close();
    const path = join(dir, name);
    const bytes = (await stat(path)).size;
    const dest = join(dir, String(i));
    await mkdir(dest);
    const then = performance.now();
    await copyFile(path, join(dest, name));
    media = teamRecordings(dest, workspace);
    const recovered = run(list).items.map((item) => item.id);
    const elapsed = performance.now() - then;
    assert.deepEqual(recovered, expected);
    for (const [index, key] of recovered.entries()) {
      const actual = Buffer.from(run({ ...use, id: key, action: 'export' }).data, 'base64');
      assert.equal(actual.readUInt32LE(24), index + 1);
      assert.equal(actual.length, 320000);
    }
    media.close();
    console.log(
      i,
      'clips',
      bytes,
      'bytes',
      total.toFixed(1),
      'ms cumulative save',
      elapsed.toFixed(1),
      'ms copy, open and list'
    );
    media = teamRecordings(dir, workspace);
  }
  media.close();
});
