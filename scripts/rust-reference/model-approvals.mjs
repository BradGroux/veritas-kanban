// Use the stopped standalone host's actual enrollment, policy and archive format.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmod, copyFile, mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { backupWorkspace, prepareTeam } from '../../standalone/store.js';

const binary = process.argv[2];
assert.ok(isAbsolute(binary));
const root = await mkdtemp(join(tmpdir(), 'vk-model-approvals-'));
try {
  const original = join(root, 'original');
  const source = join(root, 'stopped copy');
  const args = [original, 'review.fixture.ts.net', 'Review team', 'operator'];
  const { workspace } = prepareTeam(...args);
  prepareTeam(...args, workspace);
  const archive = join(root, 'team.json');
  // The reference adapter holds its database open until the process exits.
  execFileSync(process.execPath, ['--input-type=module', '-e', `
    import { teamChatModels } from './team-chat-models.js';
    const catalog = teamChatModels(process.argv[1], { model: 'primary' }, 'alternative', 5);
    catalog.update({ revision: catalog.settings().revision, models: ['alternative'] });
  `, original], { cwd: new URL('../../standalone/', import.meta.url), timeout: 10_000, env: { PATH: '' } });
  // The Node backup reader can create WAL sidecars even after close. Make
  // the stopped copy before the archive reader opens the original.
  assert.ok(!(await readdir(original)).some(name => /-(wal|shm|journal)$/.test(name)));
  await mkdir(source, { mode: 0o700 });
  for (const name of ['veritas.sqlite', 'team-chat.sqlite']) {
    await copyFile(join(original, name), join(source, name));
  }
  backupWorkspace(original, archive);
  const files = ['veritas.sqlite', 'team-chat.sqlite'].map(name => join(source, name));
  for (const file of files) await chmod(file, 0o600);
  const snapshot = () => Promise.all([...files, archive].map(file => readFile(file)));
  const before = await snapshot();
  const originalFiles = (await readdir(source)).sort();
  assert.ok(!originalFiles.some(name => /-(wal|shm|journal)$/.test(name)));
  for (const include of [false, true]) {
    const destination = join(root, include ? 'with-policy' : 'archive-only');
    const report = JSON.parse(execFileSync(binary, ['restore', archive, destination,
      ...(include ? ['--model-approvals-from', source] : [])],
    { timeout: 10_000, env: { PATH: '', HOME: root } }));
    assert.equal(report.workspace, workspace);
    assert.deepEqual(report.workspaceModelApprovals, include
      ? { source: 'stopped-standalone', approved: 1 }
      : { source: 'approval-required', approved: 0 });
    const db = new DatabaseSync(join(destination, 'veritas-rust.sqlite'), { readOnly: true });
    try {
      const rows = db.prepare('SELECT workspace, approved FROM native_provider_models').all();
      assert.equal(rows.length, 1);
      assert.equal(rows[0].workspace, workspace);
      assert.deepEqual(JSON.parse(rows[0].approved), include ? ['alternative'] : []);
    } finally {
      db.close();
    }
    assert.deepEqual((await readdir(source)).sort(), originalFiles);
    assert.deepEqual(await snapshot(), before);
  }
  console.log('Verified stopped team approval transfer, archive-only default and unchanged source files.');
} finally {
  await rm(root, { recursive: true, force: true });
}
