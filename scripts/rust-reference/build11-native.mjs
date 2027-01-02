// Recover a stopped build 11 archive in a separate native workspace.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { expect, privateKey, workspaceFixture } from './identity-support.mjs';

export async function recoverBuild11({ binary, directory, archive, original, credentials }) {
  const restored = await workspaceFixture(directory, 'build11-native', binary);
  const cli = (...args) =>
    JSON.parse(
      execFileSync(binary, ['operator', ...args], {
        cwd: directory,
        env: { PATH: '', HOME: directory, TMPDIR: directory },
        encoding: 'utf8',
        timeout: 15_000,
      })
    );
  const verified = cli('verify', archive);
  assert.equal(verified.counts.tasks, original.board.tasks.length);
  assert.equal(verified.inventory.historyEntries, original.journal.length);
  assert.equal(cli('restore', archive, restored.dir).sha256, verified.sha256);
  const reset = await restored.invoke('reset', [credentials.username]).done;
  assert.equal(reset.code, 0);
  const code = await privateKey(restored, reset.body.keyFile);
  try {
    await restored.start({ teamMode: false });
    const owner = restored.client();
    const call = async (route, body, status = 200) =>
      expect(await owner.call(route, body, { remote: false }), status, route);
    await call('login', credentials, 403);
    await call('recover', { ...credentials, code, password: 'Build 11 replacement phrase' });
    const state = await call('state');
    assert.equal(state.workspace, verified.workspace);
    assert.deepEqual(state.shared, original.board);
    assert.deepEqual(
      state.accounts.map(({ id, role }) => ({ id, role })),
      original.roles.map(({ id, role }) => ({ id, role }))
    );
    const taskIds = new Set(original.journal.map(({ task }) => task));
    for (const task of taskIds) {
      const history = [];
      let before;
      do {
        const reply = await call('history', before === undefined ? { task } : { task, before });
        history.push(...reply.rows);
        before = reply.more ? reply.rows.at(-1).seq : undefined;
      } while (before !== undefined);
      const expected = original.journal
        .filter((row) => row.task === task)
        .toReversed()
        .map((row) => ({
          ...row,
          created: Boolean(row.created),
          delta: JSON.parse(row.delta),
          origin: row.origin ?? 'human',
        }));
      assert.deepEqual(history, expected);
    }
    return { tasks: original.board.tasks.length, journal: original.journal.length };
  } finally {
    await restored.stop();
  }
}
