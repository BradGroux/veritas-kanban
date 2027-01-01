// Real recording, consent and restart checks with a disposable local workspace.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, isAbsolute } from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { workspaceFixture, expect } from './identity-support.mjs';

const [binary, scene = 'review', theme = 'light'] = process.argv.slice(2);
assert.ok(process.argv.length <= 5 && ['review', 'skills'].includes(scene));
assert.ok(['light', 'dark'].includes(theme));
const expected = scene === 'review' ? 'In review' : 'New skill';
assert.ok(isAbsolute(binary));
const temp = await mkdtemp(join(tmpdir(), 'vk-demo-'));
const fixture = await workspaceFixture(temp, 'demo', binary);
const client = fixture.client();
const restored = await workspaceFixture(temp, 'restored', binary);
const local = { remote: false };
const call = async (path, body, status = 200) =>
  expect(await client.call(path, body, local), status, path);
try {
  await fixture.start({ teamMode: false, demo: true });
  await call('setup', fixture.login);
  const { workspace, prefs, revision, version } = await call('state');
  const task = {
    id: 1,
    p: 0,
    s: 0,
    type: 0,
    bin: '',
    title: 'Fictional destination',
    desc: '',
    date: '',
    priority: 2,
    owner: -1,
    reviewer: -1,
    events: [],
    checks: [],
    minutes: 0,
    output: '',
  };
  await call('save', {
    workspace,
    revision,
    version,
    mutation: randomUUID(),
    name: fixture.login.name,
    data: {
      ...prefs,
      projects: ['Fixture'],
      types: ['Work'],
      tasks: [task],
      messages: [],
      templates: [],
    },
  });
  const owner = (command, args = {}) =>
    call('connections/owner', { workspace, version: 1, command, ...args });
  assert.ok((await owner('capabilities')).caller.includes('demo.record'));
  assert.equal((await owner('list')).demoRunner, true);
  const { grantId, code } = await owner('create', {
    policy: {
      action: 'demo.record',
      project: '0',
      caller: 'Fixture',
      edition: '1',
      expires: Date.now() + 180000,
      maxRequests: 5,
      maxConcurrent: 1,
      maxMillis: 60000,
      maxCents: 0,
      approval: true,
      fields: ['task', 'revision', 'scene', 'theme'],
    },
  });
  await owner('resume', { grantId });
  const caller = fixture.client();
  const named = async (name, data = {}, status = 200) =>
    expect(
      await caller.call(
        'connections/caller/v1/' + name,
        { workspace, ...data },
        { ...local, headers: { 'x-veritas-caller': code } }
      ),
      status,
      name
    );
  const fields = {
    task: '1',
    revision: String((await named('discover')).revision),
    scene,
    theme,
  };
  const submit = (key) => named('demo.record', { key, project: '0', fields });
  const list = async () => (await call('recordings', { workspace, action: 'list', task: 1 })).items;
  const pending = await submit('first');
  assert.equal(pending.status, 'pending approval');
  assert.deepEqual(await list(), []);
  const ref = { grantId, job: pending.id };
  const preview = await owner('preview', ref);
  assert.equal(preview.demo.scene, scene);
  assert.equal(preview.demo.theme, theme);
  assert.equal(preview.demo.expected, expected);
  const decision = { ...ref, revision: preview.revision, reason: 'Reviewed the example' };
  const running = await owner('accept', decision);
  assert.equal(running.status, 'running');
  assert.equal(running._capture, undefined);
  assert.deepEqual(await submit('first'), running);
  async function settled(job) {
    for (let i = 0; i < 310; i++) {
      const receipt = (await owner('requests', { grantId })).entries.find((r) => r.id === job);
      if (receipt.status !== 'running') return receipt;
      await pause(200);
    }
    assert.fail('Recording did not settle');
  }
  const saved = await settled(ref.job);
  assert.equal(saved.status, 'succeeded', saved.result);
  assert.deepEqual(await owner('accept', decision), saved);
  const clips = await list();
  assert.equal(clips.length, 1);
  assert.equal(clips[0].guide.steps[0].outcome, expected);
  await named('attachment', { job: ref.job }, 403);
  await named('attachment.link', { job: ref.job }, 403);
  const second = await submit('second');
  await owner('accept', { ...decision, job: second.id });
  await owner('revoke', { grantId });
  assert.equal((await settled(second.id)).status, 'failed');
  await named('status', { job: second.id }, 401);
  await fixture.stop();
  await fixture.start({ teamMode: false });
  const other = fixture.client();
  expect(await other.call('login', fixture.login, local), 200, 'fresh session');
  const media = async (action, data = {}) =>
    expect(
      await other.call('recordings', { workspace, action, task: 1, ...data }, local),
      200,
      action
    );
  assert.deepEqual((await media('list')).items, clips);
  const bytes = Buffer.from((await media('play', { id: clips[0].id })).data, 'base64');
  assert.equal(bytes.toString('ascii', 4, 8), 'ftyp');
  assert.equal(createHash('sha256').update(bytes).digest('hex'), clips[0].id);
  const archive = join(temp, 'demo.vk');
  const run = async (host, action, ...args) => {
    const { code, body } = await host.invoke(action, args).done;
    assert.equal(code, 0, action);
    return body;
  };
  const info = await run(fixture, 'backup', archive);
  assert.equal(info.recordings.links, 1);
  await run(fixture, 'restore', archive, restored.dir);
  const reset = await run(restored, 'reset', fixture.login.username);
  const codeText = (await readFile(reset.keyFile, 'utf8')).trim();
  await restored.start({ teamMode: false });
  const recovered = restored.client();
  expect(
    await recovered.call('recover', { ...fixture.login, code: codeText }, local),
    200,
    'fresh recovery'
  );
  const exported = expect(
    await recovered.call(
      'recordings',
      { workspace, task: 1, action: 'export', id: clips[0].id },
      local
    ),
    200,
    'export restored clip'
  );
  assert.deepEqual(Buffer.from(exported.data, 'base64'), bytes);
  console.log(
    scene, theme, 'One approved clip survived restart and restored export. Revoked, duplicate and caller file requests created no extra effects.'
  );
} finally {
  await restored.stop();
  await fixture.stop();
  await rm(temp, { recursive: true, force: true });
}
