// Compare the native rollback planner with the retained offline helper.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { cp, lstat, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { backupWorkspace } from '../../standalone/store.js';
import { expect, privateKey, workspaceFixture } from './identity-support.mjs';

const [binary] = process.argv.slice(2);
assert.ok(isAbsolute(binary ?? '') && process.argv.length === 3,
  'Usage: node scripts/rust-reference/rollback-native.mjs /absolute/path/to/vk');
const root = await mkdtemp(join(tmpdir(), 'vk-rollback-native-'));
const path = name => join(root, name);
const reference = join(import.meta.dirname, 'rollback-reconcile.mjs');
const fixtures = [];
const priorTitle = 'Private task before the cutover';
const editedTitle = 'Private task edited after cutover';
const addedTitle = 'Private task added after cutover';
const laterTitle = 'Private change after the evidence was collected';
const roomText = 'Private room note made during cutover';
const checklistText = '- [ ] Private checklist cancelled before a worker lease';
const attachment = { name: 'fixture.bin', bytes: 'AP+A' };
const originalPrivateText = [priorTitle, editedTitle, addedTitle, laterTitle, roomText,
  checklistText.slice(6), attachment.bytes, root];

async function fixture(tag, executable) {
  const workspace = await workspaceFixture(root, tag, executable);
  fixtures.push(workspace);
  return workspace;
}

function command(executable, args, status, label, env = {}) {
  const result = spawnSync(executable, args, {
    cwd: root, env: { HOME: root, TMPDIR: root, PATH: '', ...env },
    encoding: 'utf8', timeout: 15_000, maxBuffer: 2 * 1024 * 1024,
  });
  assert.ok(!result.error, label + ' did not finish');
  assert.equal(result.signal, null, label + ' was interrupted');
  assert.equal(result.status, status, label + ' returned an unexpected exit status');
  if (status === 1) {
    assert.equal(result.stdout, '', label + ' printed a success reply on error');
    assert.ok(result.stderr.trim(), label + ' provided no failure diagnostic');
    assert.ok(!originalPrivateText.some(value => result.stderr.includes(value)),
      label + ' disclosed private input in the error');
    return null;
  }
  return JSON.parse(result.stdout);
}

const operator = (data, ...args) => command(binary, ['operator', ...args], 0,
  'Native ' + args[0], { VERITAS_DATA: data });
const requester = client => async (route, body, status = 200) =>
  expect(await client.call(route, body, { remote: false }), status, route);
const task = (id, title, sources = []) => ({ id, p: 0, s: 0, type: 0, title, desc: '',
  owner: -1, reviewer: -1, bin: '', date: '', priority: 2, minutes: 0, checks: [], events: [], sources });

async function save(call, tasks, name) {
  const state = await call('state');
  return call('save', { workspace: state.workspace, revision: state.revision,
    version: state.version, mutation: randomUUID(), name,
    data: { ...state.shared, ...state.prefs, projects: ['Fixture'], types: ['Task'],
      messages: [], templates: [], tasks } });
}

async function recover(workspace) {
  const reset = await workspace.invoke('reset', [workspace.login.username]).done;
  assert.equal(reset.code, 0, 'Reset the disposable workspace owner');
  const code = await privateKey(workspace, reset.body.keyFile);
  await workspace.start({ teamMode: false });
  const call = requester(workspace.client());
  await call('login', workspace.login, 403);
  await call('recover', { ...workspace.login, code });
  return call;
}

async function compare(label, { baseline, post, trees, decisions, expected, existing }) {
  const flags = trees.flatMap(pair => ['--tree', ...pair]);
  if (decisions) flags.push('--decisions', decisions);
  const outputs = {};
  for (const engine of ['reference', 'native']) {
    const report = path(`${label}-${engine}.json`);
    if (existing) await writeFile(report, existing, { flag: 'wx', mode: 0o600 });
    const args = [baseline, post, report, ...flags];
    const invocation = engine === 'native'
      ? [binary, ['migration', 'rollback', ...args]]
      : [process.execPath, [reference, binary, ...args]];
    const result = command(...invocation, expected, `${engine} ${label}`);
    if (expected === 1) {
      if (existing) assert.equal(await readFile(report, 'utf8'), existing, 'Existing report was changed');
      else await assert.rejects(lstat(report), { code: 'ENOENT' });
      continue;
    }
    const meta = await lstat(report);
    assert.ok(meta.isFile() && (meta.mode & 0o777) === 0o600, 'Expected a private regular report');
    const text = await readFile(report, 'utf8');
    assert.ok(!originalPrivateText.some(value => text.includes(value)), 'Report exposed private fixture material');
    const body = JSON.parse(text);
    assert.deepEqual(result, { status: body.status, unreviewed: body.unreviewed });
    outputs[engine] = body;
  }
  if (expected === 1) return;
  assert.deepEqual(outputs.native, outputs.reference, label + ' report parity');
  return outputs.native;
}

try {
  const original = await fixture('prior');
  const oldRuntime = await fixture('prior-working-copy');
  const native = await fixture('cutover', binary);
  const retained = await fixture('retained', binary);
  const foreign = await fixture('foreign', binary);
  const guest = { username: 'fixture-peer', name: 'Fixture peer', password: 'Fictional peer phrase 5731' };
  const initial = task(1, priorTitle, [attachment]);
  await original.start({ teamMode: false });
  const priorOwner = requester(original.client());
  await priorOwner('setup', original.login);
  const invite = await priorOwner('invite', { label: 'Rollback fixture member' });
  const member = await requester(original.client())('join', { ...guest, code: invite.code });
  await save(priorOwner, [initial], original.login.name);
  const protectedArchive = path('protected-node.json');
  backupWorkspace(original.dir, protectedArchive);
  await original.stop();

  const priorCopy = path('prior-copy');
  await cp(original.dir, priorCopy, { recursive: true, errorOnExist: true, force: false });
  await cp(priorCopy, oldRuntime.dir, { recursive: true, errorOnExist: true, force: false });
  const files = path('prior-files'), copiedFiles = path('copied-files');
  await mkdir(join(files, 'attachments', 'empty'), { mode: 0o700, recursive: true });
  const fileBytes = Buffer.from([0x00, 0xff, 0x80, 0x01]);
  await writeFile(join(files, 'attachments', 'document.bin'), fileBytes, { flag: 'wx', mode: 0o600 });
  await cp(files, copiedFiles, { recursive: true, errorOnExist: true, force: false });
  const trees = [[original.dir, priorCopy], [files, copiedFiles]];

  operator(native.dir, 'restore', protectedArchive, native.dir);
  const owner = await recover(native);
  const baseline = path('baseline.vknative');
  await native.stop();
  const first = operator(native.dir, 'backup', baseline);
  await native.start({ teamMode: false });
  const edited = { ...initial, title: editedTitle };
  const added = task(2, addedTitle);
  await save(owner, [edited, added], native.login.name);
  await owner('remove', { id: member.actor, previous: 'viewer' });
  const { workspace } = await owner('state');
  assert.equal(workspace, first.workspace);
  await owner('room', { action: 'send', workspace, project: 0, task: 1,
    body: roomText, request: randomUUID() });
  const jobs = async command => (await owner('native/jobs', { workspace, version: 1, command })).data;
  await jobs({ action: 'pause', paused: false });
  const { worker } = await jobs({ action: 'enroll', kind: 'builtin' });
  const job = { worker, project: 0, task: 2, edition: 1,
    input: { action: 'checklist.open', text: checklistText },
    limits: { maxMillis: 5000, maxBytes: 256, maxCents: 0 } };
  const { consent } = await jobs({ action: 'preview', request: job });
  const queued = await jobs({ action: 'submit', key: randomUUID(), consent, request: job });
  assert.equal(queued.status, 'queued');
  const cancelled = await jobs({ action: 'cancel', run: queued.id });
  assert.equal(cancelled.status, 'cancelled');
  assert.equal(cancelled.attempt, null, 'No worker lease was issued');
  assert.deepEqual(await jobs({ action: 'attempts', run: queued.id }), []);
  const post = path('post-cutover.vknative');
  await native.stop();
  assert.ok(operator(native.dir, 'backup', post).revision > first.revision);
  const input = { baseline, post, trees };
  const preserved = await Promise.all([protectedArchive, baseline, post].map(file => readFile(file)));

  const draft = await compare('blocked', { ...input, expected: 2 });
  assert.equal(draft.status, 'blocked');
  assert.equal(draft.unreviewed, draft.changes.length);
  assert.deepEqual(draft.outstanding, ['priorRestore', 'revocations', 'externalEffects']);
  assert.equal(draft.anchors.priorTrees.length, 2);
  assert.deepEqual(draft.board.tasks.map(({ id }) => id), [1, 2]);
  assert.equal(draft.board.tasks[0].before.attachments.length, 1);
  assert.deepEqual(draft.board.tasks[0].before.attachments, draft.board.tasks[0].after.attachments);
  for (const [table, review] of [['preview_mutations', 'work'], ['preview_room_messages', 'work'],
    ['preview_identity_audit', 'access'], ['native_jobs', 'effect']]) {
    assert.ok(draft.changes.some(change => change.table === table && change.review === review && change.operation === 'added'),
      `Expected a real post-cutover addition in ${table}`);
  }

  const oldOwner = await recover(oldRuntime);
  const staleMember = requester(oldRuntime.client());
  await staleMember('login', guest);
  await oldOwner('remove', { id: member.actor, previous: 'member' });
  await requester(oldRuntime.client())('login', guest, 403);
  assert.equal((await staleMember('state')).login, true);
  assert.deepEqual((await oldOwner('state')).shared.tasks.map(row => row.title), [priorTitle]);
  await oldRuntime.stop();
  operator(retained.dir, 'restore', post, retained.dir);
  const retainedOwner = await recover(retained);
  assert.deepEqual((await retainedOwner('state')).shared.tasks.map(row => row.title), [editedTitle, addedTitle]);
  await requester(retained.client())('login', guest, 403);
  const retainedRun = await retainedOwner('native/jobs', { workspace, version: 1,
    command: { action: 'status', run: queued.id } });
  assert.equal(retainedRun.data.status, 'cancelled');
  await retained.stop();

  const decisions = path('decisions.json');
  await writeFile(decisions, JSON.stringify({ plan: draft.plan,
    safeguards: {
      priorRestore: { result: 'verified', evidence: 'Opened an independent working copy and checked the original task.' },
      revocations: { result: 'verified', evidence: 'Reapplied the account removal on the prior working copy and checked login and the earlier session.' },
      externalEffects: { result: 'verified', evidence: 'Cancelled the fictional checklist before a lease and verified the retained cancellation.' },
    },
    decisions: draft.changes.map(({ id, review }) => ({ id,
      outcome: { work: 'reviewed-archive', access: 'verified-access', effect: 'confirmed-no-effect' }[review],
      evidence: 'Checked the stopped fixture and independently opened the retained archive.' })),
  }), { flag: 'wx', mode: 0o600 });
  const completed = await compare('complete', { ...input, trees: trees.toReversed(), decisions, expected: 0 });
  assert.equal(completed.status, 'evidence-complete');
  assert.equal(completed.plan, draft.plan);
  assert.equal(completed.unreviewed, 0);
  assert.deepEqual(completed.outstanding, []);

  await native.start({ teamMode: false });
  await save(owner, [edited, { ...added, title: laterTitle }], native.login.name);
  await native.stop();
  const later = path('later.vknative');
  operator(native.dir, 'backup', later);
  await compare('stale-decisions', { ...input, post: later, decisions, expected: 1 });
  await compare('no-overwrite', { ...input, decisions, expected: 1, existing: 'Existing private report\n' });

  // Both of these archives start natively, so import provenance cannot be
  // the reason for rejecting their otherwise comparable revisions.
  const independent = await fixture('independent', binary);
  async function unrelatedArchive(host, file) {
    await host.start({ teamMode: false });
    const account = requester(host.client());
    await account('setup', host.login);
    await save(account, [task(1, 'Independent fictional task')], host.login.name);
    await host.stop();
    return operator(host.dir, 'backup', file);
  }
  const foreignArchive = path('foreign.vknative'), independentArchive = path('independent.vknative');
  const left = await unrelatedArchive(foreign, foreignArchive);
  const right = await unrelatedArchive(independent, independentArchive);
  assert.notEqual(left.workspace, right.workspace);
  assert.equal(left.revision, right.revision);
  await compare('wrong-workspace', { ...input, baseline: foreignArchive, post: independentArchive, expected: 1 });

  const changedFile = join(copiedFiles, 'attachments', 'document.bin');
  const changedBytes = Buffer.from(fileBytes);
  changedBytes[0] = 1;
  await writeFile(changedFile, changedBytes);
  await compare('changed-tree', { ...input, expected: 1 });
  assert.deepEqual(await readFile(changedFile), changedBytes);
  assert.deepEqual(await readFile(join(files, 'attachments', 'document.bin')), fileBytes);
  assert.deepEqual(await Promise.all([protectedArchive, baseline, post].map(file => readFile(file))), preserved);
  console.log('Matched rollback reports and refusals for blocked and complete evidence, stale decisions, a different workspace, no overwrite and a changed tree.');
} finally {
  const stopped = await Promise.allSettled(fixtures.map(workspace => workspace.stop()));
  await rm(root, { recursive: true, force: true });
  for (const host of stopped) if (host.status === 'rejected') throw host.reason;
}
