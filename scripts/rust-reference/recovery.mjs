// Native operator recovery from a live, disposable two-user workspace.
import assert from 'node:assert/strict';
import { spawn, execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { copyFile, readFile, readdir, mkdir, writeFile, access, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { createHash } from 'node:crypto';
import { credentials, start } from '../../standalone/test/support.js';
import { client } from '../../standalone/test/round-client.js';

import { archives, playback } from './legacy-recovery.mjs';
import { fileURLToPath } from 'node:url';
const legacy = process.argv[3] === '--standalone';
const binary = process.argv[2];
assert.ok(binary && isAbsolute(binary));
if (legacy) {
  delete process.env.VERITAS_TEST_NATIVE;
  process.chdir(fileURLToPath(new URL('../../standalone/', import.meta.url)));
} else process.env.VERITAS_TEST_NATIVE = binary;
const host = await start();
const run = (dir, ...args) =>
  JSON.parse(
    execFileSync(binary, args, {
      encoding: 'utf8',
      env: { VERITAS_DATA: dir, PATH: '' },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
  );
const sha = (s) => createHash('sha256').update(s).digest('hex');
let file = join(host.dir, 'original.vknative');
const dest = join(host.dir, 'clean');
let child;
try {
  const owner = client(host),
    member = client(host);
  const setup = await owner('setup', credentials);
  const invite = await owner('invite', { label: 'Guest' });
  const guest = { ...credentials, name: 'Reader', username: 'reader', code: invite.code };
  const joined = await member('join', guest);
  await owner('role', { id: joined.actor, role: 'admin' });
  const pending = await owner('invite', { label: 'Outstanding' });
  const state = await owner('state');
  const task = {
    id: 1,
    title: 'Rehearsal',
    p: 0,
    s: 0,
    bin: '',
    date: '',
    owner: 1,
    reviewer: 0,
    type: 0,
    minutes: 0,
    events: [],
    checks: [],
    sources: [{ name: 'sample.bin', bytes: 'AP+A' }],
  };
  const workflow = crypto.randomUUID();
  const edition = {
    name: 'Recovery',
    trigger: 'manual',
    edition: 1,
    steps: [
      { kind: 'approval', label: 'Inspect', next: 1 },
      { kind: 'result', label: 'Checked', field: 'title' },
    ],
  };
  const mutation = crypto.randomUUID();
  const saved = await owner('save', {
    ...state,
    mutation,
    name: credentials.name,
    data: {
      ...state.prefs,
      projects: ['Private'],
      ...(legacy ? { workflows: [{ id: workflow, archived: false, editions: [edition] }] } : {}),
      types: ['Task'],
      messages: [],
      templates: [],
      tasks: legacy ? [task, { ...task, id: 2, title: 'Second', sources: [] }] : [task],
      draft: 'My private text',
    },
  });
  let raw, info, ref, upload;
  const absent = join(host.dir, 'unused');
  if (legacy) {
    await owner('workflow/runs', {
      workspace: state.workspace,
      action: 'schedule',
      id: crypto.randomUUID(),
      workflow,
      edition: 1,
      project: 0,
      approver: state.accounts[state.slot].id,
      due: Date.now() + 600000,
      event: { title: 'Verify', ready: true, units: 1 },
    });
    ({ file, ref, upload, raw } = await archives(host, owner, state.workspace, run));
    info = run(absent, 'verify', file);
  } else {
    await member('backups', {}, 403);
    const status = await owner('backups', { verify: true });
    assert.equal(status.error, false);
    assert.equal(status.restoredAt, null);
    const daily = join(host.dir, 'automatic-backups', status.last + '.vknative');
    info = run(host.dir, 'backup', file);
    assert.equal(info.sha256, run(host.dir, 'verify', daily).sha256);

    assert.deepEqual(run(absent, 'verify', file), info);
    await assert.rejects(access(absent));
    raw = await readFile(file, 'utf8');
  }
  async function inventory(source, label) {
    const path = join(host.dir, label + '.json');
    const check = () =>
      execFileSync(binary, ['migration', 'server', source, path], {
        env: { PATH: '' },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    check();
    assert.throws(check);
    const text = await readFile(path, 'utf8');
    assert.ok(!text.includes('My private text') && !text.includes('Rehearsal'));
    return JSON.parse(text);
  }
  const before = await inventory(file, 'before');
  assert.deepEqual(before.verified, info);
  assert.equal(before.records.preview_accounts.records.length, 2);
  assert.equal(before.board.tasks[0].attachments[0].sha256, sha(Buffer.from('AP+A', 'base64')));
  for (const item of [
    credentials.password,
    setup.recovery,
    invite.code,
    joined.recovery,
    pending.code,
  ]) {
    assert.equal(typeof item, 'string');
    assert.ok(!raw.includes(item) && !raw.includes(sha(item)));
  }
  assert.ok(raw.includes('My private text'));
  assert.ok(!JSON.stringify(info).includes('My private text'));
  assert.throws(() => run(host.dir, 'backup', file));
  assert.throws(() => run(host.dir, 'restore', file, host.dir));
  // Two independent commands may pass the same initial destination check.
  const restore = () => promisify(execFile)(binary, ['restore', file, dest], {
    env: { VERITAS_DATA: absent, PATH: '' }, timeout: 30000,
  });
  const runs = await Promise.allSettled([restore(), restore()]);
  const completed = runs.filter(result => result.status === 'fulfilled');
  assert.equal(completed.length, 1);
  const loser = runs.find(result => result.status === 'rejected');
  assert.match(loser.reason.stderr, /Choose a new destination/);
  assert.deepEqual(await readdir(dest), ['veritas-rust.sqlite']);
  assert.equal((await stat(dest)).mode & 0o077, 0);
  assert.equal((await stat(join(dest, 'veritas-rust.sqlite'))).nlink, 1);
  assert.deepEqual(run(absent, 'verify', file), info);
  const report = JSON.parse(completed[0].value.stdout);
  assert.equal(report.locked, 2);
  assert.equal(report.owner, credentials.username);
  assert.equal(report.revision, saved.revision);
  const interrupted = join(host.dir, 'interrupted');
  await mkdir(interrupted, { mode: 0o700 });
  await writeFile(join(interrupted, '.restoring'), 'stop', { mode: 0o600 });
  assert.throws(() =>
    execFileSync(binary, ['serve', '--task-preview', '--port', '0', '--data', interrupted], {
      timeout: 3000,
      stdio: 'ignore',
    })
  );
  assert.deepEqual(await readdir(interrupted), ['.restoring']);
  const { keyFile } = run(dest, 'reset', report.owner);
  const code = (await readFile(keyFile, 'utf8')).trim();
  child = spawn(binary, ['serve', '--task-preview', '--port', '0', '--data', dest], {
    env: { PATH: '' },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  const lines = createInterface({ input: child.stdout });
  const [line] = await once(lines, 'line');
  const url = line.match(/^VERITAS listening at (http:\/\/127\.0\.0\.1:\d+)$/)?.[1];
  assert.ok(url);
  const recovered = client({ url });
  await recovered('login', credentials, 403);
  await recovered('login', guest, 403);
  await recovered('recover', { ...credentials, code: setup.recovery }, 403);
  await recovered('join', { ...credentials, username: 'unused', code: pending.code }, 403);
  await recovered('recover', { ...credentials, code });
  const after = await recovered('state');
  assert.equal(after.accounts[after.slot].id, state.accounts[state.slot].id);
  assert.equal(after.accounts[1].role, 'viewer');
  assert.equal(after.prefs.draft, 'My private text');
  assert.deepEqual(after.shared, (await owner('state')).shared);
  assert.equal(after.workspace, state.workspace);
  if (legacy) {
    const runs = await recovered('workflow/runs', {
      workspace: after.workspace,
      action: 'list',
      workflow,
    });
    assert.equal(runs.length, 1);
    assert.equal(runs[0].held, true);
    assert.deepEqual(runs[0].definition, edition);
    await recovered(
      'workflow/runs',
      { workspace: after.workspace, action: 'cancel', id: runs[0].id, revision: runs[0].revision },
      409
    );
    await playback(recovered, ref, upload);
    const next = await recovered('save', {
      ...after,
      name: credentials.name,
      mutation: crypto.randomUUID(),
      data: {
        ...after.prefs,
        ...after.shared,
        tasks: after.shared.tasks.map((t) => ({ ...t, title: t.title + ' restored' })),
      },
    });
    assert.equal(next.revision, after.revision + 1);
    const exported = join(host.dir, 'after.vknative');
    assert.equal(run(dest, 'backup', exported).recordings.links, 2);
    assert.equal(run(dest, 'verify', exported).revision, next.revision);
    const later = await inventory(exported, 'later');
    assert.deepEqual(later.originalImport, before.originalImport);
    assert.notEqual(later.board.sourceBoard, before.board.sourceBoard);
    assert.deepEqual(later.board.tasks[0].attachments, before.board.tasks[0].attachments);
    assert.deepEqual(later.records.preview_clips, before.records.preview_clips);
    assert.equal(
      later.records.preview_journal.records.length,
      before.records.preview_journal.records.length + 2
    );
    const rollback = join(host.dir, 'rollback');
    run(absent, 'restore', exported, rollback);
    const preserved = join(host.dir, 'retained.vknative');
    run(rollback, 'backup', preserved);
    const finalCopy = await inventory(preserved, 'retained');
    assert.deepEqual(finalCopy.board, later.board);
    assert.deepEqual(finalCopy.records.preview_journal, later.records.preview_journal);
  } else
    assert.deepEqual(
      await recovered('migration-receipt', { workspace: after.workspace, mutation }),
      {
        receipt: { revision: saved.revision },
      }
    );
  const restored = await recovered('backups', { verify: true });
  assert.ok(restored.restoredAt > 0 && !restored.error);
  if (!legacy) {
    // The earlier backup still names this admin. The newer authority must
    // keep the removal even after the operator explicitly tries a reset.
    await owner('remove', { id: joined.actor, previous: 'admin' });
    const latest = await owner('state');
    await host.stop();
    const current = join(host.dir, 'stopped-copy');
    const target = join(host.dir, 'restricted');
    const database = 'veritas-rust.sqlite';
    await mkdir(current, { mode: 0o700 });
    const source = join(current, database);
    await copyFile(join(host.dir, database), source);
    const original = sha(await readFile(source));
    const guarded = run(absent, 'operator', 'restore', file, target, '--authority-from', current);
    assert.equal(guarded.authority.sourceRevision, latest.revision);
    assert.equal(guarded.restoredRevision, latest.revision + 1);
    assert.ok(guarded.authority.auditRecords > 0);
    assert.equal(guarded.locked, 2);
    assert.throws(() => run(target, 'reset', guest.username), /Account unavailable/);
    const reset = run(target, 'reset', report.owner);
    const checked = await start({ VERITAS_DATA: target });
    try {
      const session = client(checked);
      await session('login', guest, 403);
      await session('recover', { ...credentials, code: (await readFile(reset.keyFile, 'utf8')).trim() });
      const reopened = await session('state');
      assert.equal(reopened.accounts[1].role, 'removed');
      assert.equal(reopened.shared.tasks[0].title, task.title);
    } finally {
      await checked.close();
    }
    assert.deepEqual(await readdir(current), [database]);
    assert.equal(sha(await readFile(source)), original);
  }
  assert.equal(await readFile(file, 'utf8'), raw);
  console.log(
    JSON.stringify({
      locked: report.locked,
      files: info.inventory.attachments.files,
      history: info.inventory.historyEntries,
      role: after.accounts[1].role,
      receipt: !legacy,
      standalone: legacy,
    })
  );
} finally {
  if (child && child.exitCode === null && child.signalCode === null) {
    child.kill();
    await once(child, 'exit');
  }
  await host.close();
}
