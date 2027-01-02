// Exercise cursor continuity on restart and epoch invalidation on real restore.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { cp, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { openLive, liveObservations } from './live-support.mjs';
import { expect, privateKey, withDeadline, workspaceFixture } from './identity-support.mjs';

const local = { remote: false };
const title = 'Review the local live journal';
const privateDraft = 'Fictional private draft retained through restore';
const select = (events) =>
  events.map(({ seq, revision, task, kind }) => [seq, revision, task, kind]);

async function compare(directory, tag, binary) {
  const source = await workspaceFixture(directory, tag, binary);
  const restored = await workspaceFixture(directory, tag + '-restore', binary);
  const sockets = new Set();
  const subscribe = async (host, client, workspace, status = 101) => {
    const live = openLive(host.origin, workspace, {
      Origin: host.origin,
      Cookie: client.session.cookie,
    });
    sockets.add(live.socket);
    assert.equal(await live.result, status);
    if (status === 101) await live.frame((frame) => 'revision' in frame);
    return live;
  };
  const call = async (client, route, body, status = 200, headers = {}) =>
    expect(await client.call(route, body, { ...local, headers }), status, route);
  try {
    await source.start({ teamMode: false });
    const owner = source.client();
    const peer = source.client();
    await call(owner, 'setup', source.login);
    const invitation = await call(owner, 'invite', { label: 'Feed reader' });
    await call(peer, 'join', {
      code: invitation.code,
      username: 'fixture-reader',
      name: 'Fixture reader',
      password: 'Fictional feed reader phrase 52',
    });
    const original = await call(owner, 'state');
    const workspace = original.workspace;
    const ownerID = owner.session.actor;
    const board = {
      projects: ['Release'],
      types: ['Work'],
      templates: [],
      messages: [],
      tasks: [
        {
          id: 1,
          p: 0,
          title,
          desc: '',
          owner: -1,
          reviewer: -1,
          s: 0,
          type: 0,
          date: '',
          bin: '',
          minutes: 0,
          priority: 2,
          checks: [],
          events: [],
        },
      ],
    };
    const save = (base, data) =>
      call(owner, 'save', {
        workspace,
        revision: base.revision,
        version: base.version,
        mutation: randomUUID(),
        name: source.login.name,
        data,
      });
    await save(original, { ...board, ...original.prefs, taskDraft: { title: privateDraft } });
    const clients = [owner, peer];
    const cursors = await Promise.all(
      clients.map(async (client) => {
        const page = await call(client, 'changes?limit=1');
        assert.deepEqual(
          page.events.map((event) => event.seq),
          [1]
        );
        assert.equal(page.more, false);
        return page.cursor;
      })
    );
    assert.equal(cursors[0], cursors[1], 'Workspace cursors are actor-independent');
    assert.equal((await call(peer, 'state')).prefs.taskDraft, undefined);

    async function revise(next) {
      const current = await call(owner, 'state');
      return save(current, {
        ...current.shared,
        ...current.prefs,
        tasks: [{ ...current.shared.tasks[0], title: next }],
      });
    }
    const connected = await subscribe(source, owner, workspace);
    const first = await revise('First committed update');
    await connected.frame((frame) => frame.revision === first.revision);
    assert.equal((await source.stop('SIGKILL')).signal, 'SIGKILL');
    await source.start({ teamMode: false });
    await withDeadline(connected.closed, 'restart drops previous transport');
    const rejoined = await subscribe(source, owner, workspace);
    assert.equal(rejoined.frames[0].revision, first.revision);
    assert.equal((await call(peer, 'state')).shared.tasks[0].title, 'First committed update');
    const final = await revise('Second committed update');
    await rejoined.frame((frame) => frame.revision === final.revision);
    rejoined.socket.close();
    await withDeadline(rejoined.closed, 'close before backup');

    const recovered = await Promise.all(
      clients.map(async (client, index) => {
        const head = await call(
          client,
          'changes?limit=1&cursor=' + encodeURIComponent(cursors[index])
        );
        assert.equal(head.more, true);
        const last = await call(
          client,
          'changes?limit=1&cursor=' + encodeURIComponent(head.cursor)
        );
        assert.equal(last.more, false);
        const events = select([...head.events, ...last.events]);
        assert.deepEqual(events, [
          [2, first.revision, 1, 'updated'],
          [3, final.revision, 1, 'updated'],
        ]);
        return last.cursor;
      })
    );
    assert.equal(recovered[0], recovered[1]);
    const cachedRoute = 'changes?cursor=' + encodeURIComponent(recovered[0]);
    const cached = await owner.call(cachedRoute, undefined, local);
    assert.equal(cached.status, 200);
    assert.equal(cached.body.more, false);
    assert.deepEqual(cached.body.events, []);
    assert.ok(cached.headers.etag);
    const conditional = await owner.call(cachedRoute, undefined, {
      ...local,
      headers: { 'If-None-Match': cached.headers.etag },
    });
    assert.equal(conditional.status, 304);

    await source.stop();
    const archive = join(directory, tag + '-source');
    const backup = await source.invoke('backup', [archive]).done;
    assert.equal(backup.code, 0);
    const verified = await source.invoke('verify', [archive]).done;
    assert.equal(verified.code, 0);
    assert.equal(verified.body.sha256, backup.body.sha256);
    assert.equal(verified.body.revision, final.revision);
    const frozen = await readFile(archive);
    const restoration = await source.invoke('restore', [archive, restored.dir]).done;
    assert.equal(restoration.code, 0);
    assert.equal(restoration.body.locked, 2);

    const reset = await restored.invoke('reset', [source.login.username]).done;
    assert.equal(reset.code, 0);
    const code = await privateKey(restored, reset.body.keyFile);
    await restored.start({ teamMode: false });
    await subscribe(restored, owner, workspace, 403);
    const stale = restored.client(owner.session);
    await call(stale, cachedRoute, undefined, 401, { 'If-None-Match': cached.headers.etag });
    const recoveredOwner = restored.client();
    await call(recoveredOwner, 'login', source.login, 403);
    await call(recoveredOwner, 'recover', {
      ...source.login,
      code,
      password: 'Fictional replacement feed phrase 463',
    });
    assert.equal(recoveredOwner.session.actor, ownerID);
    const restoredLive = await subscribe(restored, recoveredOwner, workspace);
    for (const position of [cursors[0], recovered[0]]) {
      const expired = await call(
        recoveredOwner,
        'changes?cursor=' + encodeURIComponent(position),
        undefined,
        410
      );
      assert.equal(expired.error, 'Expired change cursor. Read the workspace again.');
    }
    const refreshed = await call(recoveredOwner, 'state');
    assert.equal(restoredLive.frames[0].revision, refreshed.revision);
    restoredLive.socket.close();
    await withDeadline(restoredLive.closed, 'close restored subscription');
    assert.equal(refreshed.workspace, workspace);
    assert.equal(refreshed.shared.tasks[0].title, 'Second committed update');
    assert.equal(refreshed.prefs.taskDraft.title, privateDraft);
    const page = await call(recoveredOwner, 'changes');
    assert.deepEqual(
      page.events.map((event) => event.seq),
      [1, 2, 3]
    );
    assert.equal(page.more, false);
    const prefix = page.cursor.slice(0, page.cursor.lastIndexOf('.') + 1);
    const future = await call(recoveredOwner, 'changes?cursor=' + prefix + '4', undefined, 410);
    assert.equal(future.error, 'Change cursor no longer available.');
    const invalid = await call(recoveredOwner, 'changes?cursor=' + prefix + 'x', undefined, 400);
    assert.equal(invalid.error, 'Invalid change cursor.');
    assert.deepEqual(await readFile(archive), frozen);
    if (!process.argv[3])
      console.log(
        tag +
          ' PASS two sessions, crash restart, ordered cursor resume, conditional read, genuine restore epoch and retained draft'
      );
    return {
      'owner|restart-reconnect': await rejoined.result,
      'owner|old-cursor-after-restore': await restoredLive.result,
    };
  } finally {
    for (const socket of sockets) socket.terminate();
    await Promise.all([source.stop(), restored.stop()]);
  }
}

const native = process.argv[2];
assert.ok(native && isAbsolute(native), 'Choose an absolute path to the built vk binary');
const directory = await mkdtemp(join(tmpdir(), 'vk-live-recovery-'));
const binary = join(directory, 'vk');
try {
  await cp(native, binary, { force: false });
  const node = await compare(directory, 'node', undefined);
  const rust = await compare(directory, 'native', binary);
  if (process.argv[3])
    console.log(
      JSON.stringify(
        liveObservations(JSON.parse(process.argv[3]), { node, native: rust }, 'live-recovery.mjs')
      )
    );
} finally {
  await rm(directory, { recursive: true, force: true });
}
