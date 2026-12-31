// Native recovery phase of the installed 6.4 exporter rehearsal.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { expect, privateKey, workspaceFixture } from './identity-support.mjs';

function operator(binary, directory, workspace, ...args) {
  return JSON.parse(
    execFileSync(binary, ['operator', ...args], {
      cwd: directory,
      env: { PATH: '', HOME: directory, TMPDIR: directory, VERITAS_DATA: workspace },
      encoding: 'utf8',
      timeout: 15_000,
    })
  );
}

export function backupInstalledNative(binary, directory, workspace, file) {
  return operator(binary, directory, workspace, 'backup', file);
}

export async function recoverInstalledNative({
  binary,
  directory,
  workspace,
  credentials,
  baseline,
  priorTrees,
  before,
  cookie,
  checkFiles,
}) {
  const archive = join(directory, 'native-after-cutover');
  const verified = backupInstalledNative(binary, directory, workspace, archive);
  assert.equal(verified.revision, before.revision);
  assert.equal(verified.counts.tasks, before.shared.tasks.length);
  assert.equal(verified.inventory.attachments.files, 2);
  assert.equal(operator(binary, directory, workspace, 'verify', archive).sha256, verified.sha256);

  const restored = await workspaceFixture(directory, 'installed-64-native-recovery', binary);
  try {
    const report = operator(binary, directory, workspace, 'restore', archive, restored.dir);
    assert.equal(report.locked, 1);
    const reset = await restored.invoke('reset', [report.owner]).done;
    assert.equal(reset.code, 0);
    const code = await privateKey(restored, reset.body.keyFile);
    await restored.start({ teamMode: false });
    const anonymous = restored.client();
    const old = restored.client({ cookie });
    const options = { remote: false };
    assert.equal(
      expect(await old.call('state', undefined, options), 200, 'discard old session').login,
      true
    );
    expect(await anonymous.call('login', credentials, options), 403, 'discard old password');
    expect(
      await anonymous.call(
        'recover',
        { ...credentials, code, password: 'Fictional restored phrase 8621' },
        options
      ),
      200,
      'recover owner'
    );
    const after = expect(await anonymous.call('state', undefined, options), 200, 'recover state');
    assert.deepEqual(after.shared, before.shared);
    assert.deepEqual(after.prefs, before.prefs);
    checkFiles(after.shared.tasks);
  } finally {
    await restored.stop();
  }

  const script = fileURLToPath(new URL('./rollback-reconcile.mjs', import.meta.url));
  const draft = join(directory, 'native-reconciliation.json');
  const result = spawnSync(
    process.execPath,
    [
      script,
      binary,
      baseline,
      archive,
      draft,
      ...priorTrees.flatMap(([source, copy]) => ['--tree', source, copy]),
    ],
    {
      cwd: directory,
      env: { HOME: directory, TMPDIR: directory, PATH: '' },
      encoding: 'utf8',
      timeout: 20_000,
    }
  );
  assert.equal(result.status, 2, result.stderr);
  const reconciliation = JSON.parse(await readFile(draft, 'utf8'));
  assert.equal(reconciliation.status, 'blocked');
  assert.equal(reconciliation.board.tasks.length, 1);
  assert.equal(reconciliation.board.tasks[0].after.id, reconciliation.board.tasks[0].before.id);
  assert.ok(reconciliation.changes.some(({ table }) => table === 'preview_mutations'));
  assert.ok(reconciliation.changes.some(({ table }) => table === 'preview_journal'));
  return { checkedTasks: before.shared.tasks.length, changedRecords: reconciliation.differences };
}
