import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { expect, withDeadline, workspaceFixture } from './identity-support.mjs';

const peerCredentials = {
  username: 'fixture-peer', name: 'Fictional peer', password: 'Fictional peer phrase 42',
};
const message = 'Release question for @Fixture-Peer.';
const projectMessage = 'Keep the checklist handy';
const local = { remote: false };

async function capture(binary) {
  const root = await mkdtemp(join(tmpdir(), 'veritas-collaboration-'));
  let fixture;
  try {
    fixture = await workspaceFixture(root, 'collaboration', binary);
    await fixture.start({ teamMode: false });
    const owner = fixture.client();
    const peer = fixture.client();
    const anonymous = fixture.client();
    const trace = [];
    const call = async (client, route, data, status = 200, headers) => {
      const result = await client.call(route, data, { ...local, headers });
      return expect(result, status, route + ': ' + (data?.action ?? 'request'));
    };
    await call(owner, 'setup', fixture.login);
    const { code } = await call(owner, 'invite', { label: 'Fictional peer' });
    await call(peer, 'join', { ...peerCredentials, code });
    const starting = await call(owner, 'state');
    const workspace = starting.workspace;
    const peerId = peer.session.actor;
    const ownerId = owner.session.actor;
    const room = (client, action, data, status, headers) =>
      call(client, 'room', { workspace, action, ...data }, status, headers);
    const task = (id, title) => ({
      id, p: 0, title, desc: '', owner: -1, reviewer: -1, s: 0, type: 0,
      minutes: 0, date: '', bin: '', priority: 2, checks: [], events: [],
    });
    const board = {
      projects: ['Release', 'Follow-up'], types: ['Work'], tasks: [
        task(1, 'Confirm the review'), task(2, 'Prepare the handoff'),
      ], messages: [], templates: [], ...starting.prefs,
    };
    const created = await call(owner, 'save', {
      workspace, revision: starting.revision, version: starting.version,
      mutation: randomUUID(), name: fixture.login.name, data: board,
    });
    const news = { project: -1, task: null, request: randomUUID(), body: 'The workspace is open' };
    const note = { project: 0, task: null, request: randomUUID(), body: projectMessage };
    const reply = { project: 0, task: 1, request: randomUUID(), body: '  ' + message + ' ' };
    const workspacePost = await room(owner, 'send', news);
    const projectPost = await room(owner, 'send', note);
    const posted = await room(owner, 'send', reply);
    assert.deepEqual(await room(owner, 'send', { ...reply, body: message }), posted);
    await room(owner, 'send', { ...reply, body: 'Changed request' }, 409);
    trace.push({ step: 'commit and replay', sequence: [workspacePost.seq, projectPost.seq, posted.seq] });

    await room(anonymous, 'list', { project: 0 }, 401);
    await room(peer, 'list', { project: 0, workspace: randomUUID() }, 404);
    await room(peer, 'list', { project: 0 }, 409, { 'x-veritas-user': ownerId });
    await room(peer, 'read', { project: 0, task: 1, seq: projectPost.seq }, 404);
    trace.push({ step: 'actor, workspace and target denials', status: [401, 404, 409, 404] });

    const initial = await call(peer, 'state');
    const sender = await call(owner, 'state');
    const unread = await room(peer, 'summary');
    assert.deepEqual(unread, { unread: { '-1': 1, 0: 2 }, threads: { 1: 1 } });
    assert.deepEqual(initial.roomUnread, unread.unread);
    assert.deepEqual(initial.taskUnread, unread.threads);
    assert.deepEqual(sender.taskUnread, {});
    assert.ok(!sender.prefs.notices?.length, 'The sender must not receive their own notice');
    const notice = initial.prefs.notices?.[0];
    assert.equal(notice?.actor, ownerId);
    assert.equal(notice?.reason, 'mention');
    assert.equal(notice?.project, 0);
    assert.equal(notice?.task, 1);
    assert.ok(!JSON.stringify(initial).includes(message), 'State and its private-copy export must exclude chat bodies');
    trace.push({ step: 'scoped unread and notice', unread, reason: notice.reason });

    const all = await room(peer, 'list', { project: 0 });
    assert.deepEqual(all.messages.map(row => row.body), [projectMessage, message]);
    assert.ok(all.messages.every(row => row.request === undefined));
    assert.equal(all.messages[0].task, null);
    assert.deepEqual(all.messages[1].task, { id: 1, title: board.tasks[0].title });
    const older = await room(peer, 'list', { project: 0, before: posted.seq });
    assert.deepEqual(older.messages.map(row => row.seq), [projectPost.seq]);
    const thread = await room(peer, 'list', { project: 0, task: 1 });
    assert.equal(thread.firstUnread, posted.seq);
    const read = await room(peer, 'read', { project: 0, task: 1, seq: posted.seq });
    assert.deepEqual(read, { unread: { '-1': 1, 0: 1 }, threads: {} });
    assert.equal((await room(peer, 'list', { project: 0, task: 1 })).firstUnread, null);
    trace.push({ step: 'thread read and history', firstUnread: thread.firstUnread, read, earlier: older.messages.map(row => row.seq) });

    const inbox = (version, alerts, extra) => call(peer, 'save-inbox', { workspace, version, alerts, ...extra });
    const readNotice = await inbox(initial.version, []);
    assert.deepEqual(await inbox(initial.version, []), readNotice);
    await call(peer, 'save-inbox', { workspace, version: initial.version, alerts: [1] }, 409);
    const unreadNotice = await inbox(readNotice.version, [1, 999, 1]);
    assert.deepEqual((await call(peer, 'state')).prefs.alerts, [1]);
    const muted = await inbox(unreadNotice.version, [], { mutedTasks: [1] });
    const mutedPost = await room(owner, 'send', { ...reply, request: randomUUID(), body: 'Follow up @fixture-peer' });
    const recipient = await call(peer, 'state');
    assert.equal(recipient.version, muted.version);
    assert.deepEqual(recipient.prefs.alerts, []);
    assert.equal(recipient.taskUnread[1], 1);
    trace.push({ step: 'notice undo and mute', alerts: recipient.prefs.alerts, taskUnread: recipient.taskUnread });

    const live = peer.live(workspace, local);
    try {
      assert.equal(await live.handshake, 101);
      const current = await withDeadline(live.first, 'chat revision on reconnect');
      assert.equal(current.chat, mutedPost.seq);
      trace.push({ step: 'live chat revision', chat: current.chat });
    } finally {
      live.close();
    }

    const beforeReview = await call(owner, 'state');
    const review = structuredClone(beforeReview.shared);
    Object.assign(review.tasks[1], { reviewer: 1, s: 2 });
    await call(owner, 'save', {
      workspace, revision: beforeReview.revision, version: beforeReview.version,
      mutation: randomUUID(), name: fixture.login.name, data: { ...review, ...beforeReview.prefs },
    });
    const waiting = await call(peer, 'state');
    assert.ok(waiting.prefs.notices.some(item => item.task === 2 && item.reason === 'review'));
    assert.ok(waiting.prefs.alerts.includes(2));
    await call(owner, 'role', { id: peerId, previous: 'member', role: 'viewer' });
    const downgraded = await call(peer, 'state');
    assert.ok(!downgraded.prefs.notices.some(item => item.task === 2));
    assert.ok(!downgraded.prefs.alerts.includes(2));
    trace.push({ step: 'demotion retires pending review notice', reason: 'review', remaining: downgraded.prefs.alerts });
    await room(peer, 'send', { ...reply, request: randomUUID() }, 403);
    assert.equal((await room(peer, 'list', { project: 0, task: 1 })).messages.length, 2);
    trace.push({ step: 'viewer read/send', status: [200, 403] });

    const beforeMove = await call(owner, 'state');
    const moved = structuredClone(beforeMove.shared);
    moved.tasks[0].p = 1;
    const move = await owner.call('save', {
      workspace, revision: beforeMove.revision, version: beforeMove.version,
      mutation: randomUUID(), name: fixture.login.name, data: { ...moved, ...beforeMove.prefs },
    }, local);
    expect(move, 200, 'move task: ' + (move.body.error ?? 'accepted'));
    await room(peer, 'list', { project: 0, task: 1 }, 404);
    const replacement = await room(peer, 'list', { project: 1, task: 1 });
    assert.deepEqual(replacement.messages, []);
    const unlinked = await room(peer, 'list', { project: 0 });
    assert.deepEqual(unlinked.messages.map(row => row.task), [null, null, null]);
    assert.deepEqual((await call(peer, 'state')).prefs.notices, []);
    trace.push({ step: 'move retires link and notice', oldThread: 404, newThread: replacement.messages, oldRoomCount: unlinked.messages.length });

    const audit = await call(owner, 'audit', { category: 'messages' });
    assert.equal(audit.items.length, 4);
    assert.ok(audit.items.every(row => row.actor === ownerId && row.action === 'posted'));
    assert.ok(!JSON.stringify(audit).includes(message));
    trace.push({ step: 'message audit hides bodies', posts: audit.items.map(row => [row.project, row.target]) });

    const roleMatrix = [];
    let previous = 'viewer';
    for (const role of ['owner', 'viewer', 'reviewer', 'member', 'admin']) {
      const client = role === 'owner' ? owner : peer;
      if (client === peer && role !== previous) {
        await call(owner, 'role', { id: peerId, previous, role });
        previous = role;
      }
      const current = await call(client, 'state');
      assert.equal(current.accounts[current.slot].role, role);
      await room(client, 'list', { project: -1 });
      const post = role === 'viewer' ? 403 : 200;
      await room(client, 'send', { ...news, request: randomUUID(), body: 'Room update from ' + role }, post);
      roleMatrix.push({ role, read: 200, post });
    }
    trace.push({ step: 'room permissions for all member roles', roles: roleMatrix });

    const ended = await fixture.stop('SIGKILL');
    assert.equal(ended.signal, 'SIGKILL');
    await fixture.start({ teamMode: false });
    assert.deepEqual(await room(owner, 'send', note), projectPost);
    assert.deepEqual(await room(peer, 'list', { project: 0 }), unlinked);
    await call(owner, 'remove', { id: peerId, previous });
    await room(peer, 'list', { project: 0 }, 401);
    trace.push({ step: 'durable retry and revocation', sequence: projectPost.seq, status: 401 });
    assert.ok(created.revision > starting.revision);
    return trace;
  } finally {
    await fixture?.stop();
    await rm(root, { recursive: true, force: true });
  }
}

const [binary] = process.argv.slice(2);
if (binary && !isAbsolute(binary)) throw Error('Supply the native vk executable by absolute path.');
const reference = await capture(null);
if (binary) {
  const native = await capture(binary);
  assert.deepEqual(native, reference, 'Native collaboration observations must match the standalone reference');
}
console.log(JSON.stringify({ matched: Boolean(binary), observations: reference }, null, 2));
