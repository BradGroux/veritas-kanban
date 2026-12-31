// Team recording API comparison. Byte hashes, chapter anchors and authorization
// are compared exactly. Available disk headroom is checked but remains device-specific.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { expect, workspaceFixture } from './identity-support.mjs';

const binary = process.argv[2];
assert.ok(binary && isAbsolute(binary), 'Choose an absolute vk path.');
const bytes = Buffer.alloc(64000);
bytes.write('ftyp', 4);
const digest = createHash('sha256').update(bytes).digest('hex');
const guide = {
  version: 1, video: digest, title: 'Verify one task', audience: 'Release reviewers',
  steps: [
    { time: 0, title: 'Open', action: 'Open the first task', outcome: 'The task appears', note: '' },
    { time: 1.5, title: 'Confirm', action: 'Read the approved result', outcome: 'The source link is visible', note: '' },
  ],
};
const task = (id, title) => ({
  id, p: 0, title, owner: -1, reviewer: -1, s: 0, type: 0,
  minutes: 0, date: '', bin: '', checks: [], events: [], output: '',
});
async function capture(root, label, native) {
  const host = await workspaceFixture(root, label, native);
  const owner = host.client();
  const peer = host.client();
  const call = async (client, path, data, status = 200) =>
    expect(await client.call(path, data, { remote: false }), status, label + ' ' + path + ' ' + (data?.action ?? ''));
  try {
    await host.start({ teamMode: false });
    await call(owner, 'setup', host.login);
    const { code } = await call(owner, 'invite', { label: 'Fixture reviewer' });
    await call(peer, 'join', { code, username: 'fixture-reader', name: 'Fixture reader', password: 'Synthetic preview phrase 42' });
    const state = await call(owner, 'state');
    const { workspace } = state;
    const data = {
      ...state.prefs, projects: ['Trial'], types: ['Task'], templates: [], messages: [],
      tasks: [task(1, 'Source'), task(2, 'Destination')],
    };
    const saved = await call(owner, 'save', {
      workspace, revision: state.revision, version: state.version,
      name: host.login.name, mutation: randomUUID(), data,
    });
    const run = (client, action, task, extra = {}, status = 200) =>
      call(client, 'recordings', { workspace, task, action, ...extra }, status);
    const evidence = [];
    const upload = { data: bytes.toString('base64'), type: 'video/mp4', guide };
    const savedClip = await run(owner, 'save', 1, upload);
    assert.deepEqual(savedClip, { id: digest, task: 1 });
    assert.deepEqual(await run(owner, 'save', 1, upload), savedClip);
    await run(owner, 'save', 2, { ...upload, guide: {} }, 400);
    assert.deepEqual(await run(owner, 'list', 2).then(row => row.items), []);
    const source = await run(owner, 'list', 1);
    assert.ok(Number.isSafeInteger(source.available) && source.available >= 0);
    assert.deepEqual(source.items, [{ id: digest, task: 1, guide }]);
    evidence.push({ savedClip, guide: source.items[0].guide });
    const link = { id: digest, source: 1, start: 1.5 };
    const linked = await run(owner, 'link', 2, link);
    assert.deepEqual(await run(owner, 'link', 2, link), linked);
    const competing = await run(owner, 'link', 2, { ...link, start: 0 }, 409);
    assert.match(competing.error, /different link/);
    const current = await call(owner, 'state');
    assert.equal(current.revision, saved.revision);
    assert.ok(!JSON.stringify(current.shared).includes(digest));
    await call(owner, 'role', { id: peer.session.actor, role: 'viewer', previous: 'member' });
    const denied = await run(peer, 'unlink', 2, { id: digest }, 403);
    assert.match(denied.error, /edit access/);
    evidence.push({ linked, competing, denied });
    await host.stop('SIGKILL');
    await host.start({ teamMode: false });
    const second = await run(peer, 'list', 2);
    assert.deepEqual(second.items, [{ id: digest, task: 2, guide: { ...guide, start: 1.5 } }]);
    const seek = await run(peer, 'seek', 2, { id: digest });
    assert.deepEqual(seek, { ok: true, type: 'video/mp4' });
    const read = async (action) => {
      const value = await run(peer, action, 2, { id: digest });
      const actual = createHash('sha256').update(Buffer.from(value.data, 'base64')).digest('hex');
      assert.equal(actual, digest);
      return { type: value.type, sha256: actual };
    };
    evidence.push({ seek, viewer: second.items, play: await read('play'), export: await read('export') });
    await run(owner, 'unlink', 1, { id: digest });
    await run(owner, 'unlink', 1, { id: digest });
    const missing = await run(peer, 'play', 1, { id: digest }, 404);
    assert.match(missing.error, /Recording unavailable/);
    const kept = await read('play');
    await call(owner, 'remove', { id: peer.session.actor, previous: 'viewer' });
    const revoked = await run(peer, 'play', 2, { id: digest }, 401);
    assert.ok(!JSON.stringify(revoked).includes(digest));
    await run(owner, 'unlink', 2, { id: digest });
    assert.deepEqual((await run(owner, 'list', 2)).items, []);
    evidence.push({ missing, kept, revoked });
    return evidence;
  } finally {
    await host.stop();
  }
}
const root = await mkdtemp(join(tmpdir(), 'vk-rust-recordings-'));
try {
  const reference = await capture(root, 'reference');
  const native = await capture(root, 'native', binary);
  assert.deepEqual(reference, native);
  console.log(JSON.stringify({ matched: true, evidence: reference }, null, 2));
} finally {
  await rm(root, { recursive: true, force: true });
}
