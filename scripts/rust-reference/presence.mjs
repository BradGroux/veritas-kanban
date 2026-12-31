import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { cp, mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, withDeadline, workspaceFixture } from './identity-support.mjs';

// Run with node scripts/rust-reference/presence.mjs /absolute/path/to/vk.
// Both engines use fresh loopback data and uninherited provider credentials.
const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const native = process.argv[2];
assert.ok(native && isAbsolute(native), 'Choose an absolute path to the built vk binary');
const require = createRequire(join(root, 'standalone/package.json'));
const WebSocket = require('ws');
const temporary = await mkdtemp(join(tmpdir(), 'vk-rs08-presence-'));
const binary = join(temporary, 'vk');
const sockets = new Set();
const local = { remote: false };
const pulse = (socket, away, editing, field) => socket.send(JSON.stringify({away, editing, ...(field ? {field} : {})}));

function clientLive(fixture, client, workspace) {
  const url = fixture.origin.replace('http://', 'ws://') + '/live/' + workspace;
  const socket = new WebSocket(url, { headers: { Origin: fixture.origin, Cookie: client.session.cookie } });
  sockets.add(socket);
  const frames = [];
  const pending = new Set();
  socket.on('error', () => {});
  socket.on('close', () => sockets.delete(socket));
  socket.on('message', data => {
    const frame = JSON.parse(data.toString());
    frames.push(frame);
    for (const listen of pending) listen();
  });
  const wait = (predicate, label, after = 0) => withDeadline(new Promise(resolve => {
    const listen = () => {
      const match = frames.slice(after).find(predicate);
      if (match) { pending.delete(listen); resolve(match); }
    };
    pending.add(listen);
    listen();
  }), label);
  return { socket, frames, wait, closed: once(socket, 'close') };
}

async function test(tag, executable) {
  const fixture = await workspaceFixture(temporary, tag, executable);
  let started = false;
  try {
    await fixture.start({ teamMode: false });
    started = true;
    const owner = fixture.client();
    const peer = fixture.client();
    const call = async (client, path, data, status = 200) =>
      expect(await client.call(path, data, local), status, path);
    await call(owner, 'setup', fixture.login);
    const { code } = await call(owner, 'invite', {label:'Presence editor'});
    await call(peer, 'join', {code, username:'fixture-writer', name:'Fixture Writer', password:'Fictional presence phrase 72'});
    const state = await call(owner, 'state');
    const workspace = state.workspace;
    const board = {
      projects: ['Review'], types: ['Work'], tasks: [{
        id:1,p:0,title:'Check the draft', desc:'', owner:-1,reviewer:-1,s:0,type:0,
        minutes:0,date:'',bin:'',priority:2,checks:[],events:[],
      }], templates:[], messages:[],
    };
    async function save(current, data) {
      return call(owner, 'save', {
        workspace, revision: current.revision, version: current.version,
        mutation: randomUUID(), name: fixture.login.name, data,
      });
    }
    await save(state, { ...board, ...state.prefs });
    const checkpoint = await call(owner, 'changes?limit=1');
    assert.deepEqual(checkpoint.events.map(event => [event.seq, event.kind]), [[1, 'created']]);
    const a = clientLive(fixture, owner, workspace);
    const b = clientLive(fixture, peer, workspace);
    const c = clientLive(fixture, owner, workspace);
    await Promise.all([a,b,c].map(live => live.wait(f => Number.isSafeInteger(f.revision), 'initial revision')));
    const peerSlot = (await call(peer, 'state')).slot;
    pulse(a.socket, false, 1, 'Title');
    pulse(b.socket, false, 1, 'Description');
    const combined = f => f.presence?.some(p => p.slot === 0 && p.fields?.['1'] === 'Title')
      && f.presence?.some(p => p.slot === peerSlot && p.fields?.['1'] === 'Description');
    await Promise.all([a,b].map(live => live.wait(combined, 'each participant sees both editors')));
    assert.equal(c.frames.filter(frame => frame.presence).length, 0, 'Non-participant receives no presence');
    pulse(c.socket, true, null);
    await c.wait(combined, 'another owner tab merges by slot');

    // Pause network reads on one tab. Other tabs must keep receiving revisions
    // and presence while it remains registered but its frames stay unread.
    c.socket.pause();
    const pausedFrames = c.frames.length;
    const revise = async (title) => {
      const current = await call(owner, 'state');
      const tasks = current.shared.tasks.map(task => ({ ...task, title }));
      return save(current, { ...current.shared, ...current.prefs, tasks });
    };
    const firstEdit = await revise('Check the late draft');
    await Promise.all([a, b].map(live => live.wait(
      frame => frame.revision === firstEdit.revision,
      'healthy client receives revision alongside stalled client',
    )));
    const latestPresence = a.frames.length;
    pulse(b.socket, true, null);
    await a.wait(frame => frame.presence?.some(person => person.slot === peerSlot && person.away),
      'healthy client receives presence alongside stalled client', latestPresence);
    assert.equal(c.frames.length, pausedFrames, 'Stalled client did not read frames');
    c.socket.terminate();

    const count = a.frames.length;
    b.socket.terminate();
    await a.wait(f => f.presence?.length === 1 && f.presence[0].slot === 0, 'closed peer is cleared', count);
    const reopened = clientLive(fixture, peer, workspace);
    await reopened.wait(f => Number.isSafeInteger(f.revision), 'reconnect revision');
    pulse(reopened.socket, false, 1, 'Description');
    await a.wait(combined, 'reconnected peer returns', count);
    const beforeRole = a.frames.length;
    await call(owner, 'role', {id:peer.session.actor, previous:'member', role:'viewer'});
    const [closed] = await withDeadline(reopened.closed, 'demotion closes original live connection');
    assert.equal(closed, 4403);
    await a.wait(f => f.presence?.length === 1 && f.presence[0].slot === 0, 'demoted peer cleared', beforeRole);
    const view = clientLive(fixture, peer, workspace);
    await view.wait(f => Number.isSafeInteger(f.revision), 'viewer can reconnect');
    pulse(view.socket, false, 1, 'Description');
    await a.wait(f => f.presence?.some(p => p.slot === peerSlot && p.editing.length === 0 && !p.fields),
      'viewer editing cannot be broadcast');
    await revise('Check the reopened draft');
    const committed = await call(owner, 'state');
    for (const socket of sockets) socket.terminate();
    await fixture.stop();
    started = false;
    await fixture.start({teamMode:false});
    started = true;
    const afterRestart = clientLive(fixture, owner, workspace);
    const first = await afterRestart.wait(f => Number.isSafeInteger(f.revision), 'restart resumes board revision');
    assert.equal(first.revision, committed.revision);
    assert.equal(first.version, committed.version);
    pulse(afterRestart.socket, false, null);
    const presence = await afterRestart.wait(f => f.presence, 'restart clears ephemeral participation');
    assert.deepEqual(presence.presence, [{slot:0,away:false,editing:[]}]);
    const resumed = await call(owner, 'changes?limit=1&cursor=' + encodeURIComponent(checkpoint.cursor));
    assert.equal(resumed.more, true);
    assert.deepEqual(resumed.events.map(event => [event.seq, event.kind]), [[2, 'updated']]);
    const tail = await call(owner, 'changes?limit=1&cursor=' + encodeURIComponent(resumed.cursor));
    assert.equal(tail.more, false);
    assert.deepEqual(tail.events.map(event => [event.seq, event.kind]), [[3, 'updated']]);
    const oldEpoch = checkpoint.cursor.split('.');
    oldEpoch[1] = randomUUID();
    const expired = await call(owner, 'changes?cursor=' + encodeURIComponent(oldEpoch.join('.')), undefined, 410);
    assert.match(expired.error, /Expired change cursor/);
    const refreshed = await call(owner, 'state');
    assert.equal(refreshed.shared.tasks[0].title, 'Check the reopened draft');
    const fresh = await call(owner, 'changes');
    assert.deepEqual(fresh.events.map(event => event.seq), [1, 2, 3]);
    console.log(tag + ' presence, stalled tab, demotion, restart and cursor recovery passed');
  } finally {
    for (const socket of sockets) socket.terminate();
    if (started) await fixture.stop();
  }
}

try {
  await cp(native, binary, { force: false });
  await test('node', undefined);
  await test('native', binary);
} finally {
  await rm(temporary, {recursive:true, force:true});
}
