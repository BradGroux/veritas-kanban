// Only used inside the disposable loopback team harness.
const console = require('node:console');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createCapacityClients, browserApi } = require('./team-capacity.cjs');

async function runRecovery(fixture) {
  const { dir, team, start, stopServer } = fixture;
  assert.equal(fs.realpathSync(path.dirname(team.root)), fs.realpathSync(dir));
  const [owner, member] = await createCapacityClients(fixture, { count: 2, reviewers: 0 });
  async function request(actor, endpoint, options, expected = [200]) {
    const { status, body } = await browserApi(actor, endpoint, options);
    assert(
      expected.includes(status),
      endpoint + ' returned ' + status + ', expected ' + expected.join('/')
    );
    if (status === 403) assert.equal(body?.error?.code ?? body?.code, 'WRITE_FORBIDDEN');
    return body?.data ?? body;
  }
  const task = await request(
    owner,
    '/api/tasks',
    { method: 'POST', data: { title: 'Team rehearsal', type: 'code' } },
    [200, 201]
  );
  const url = '/api/tasks/' + task.id;
  const patch = (actor, revision, title, expected) =>
    request(
      actor,
      url,
      {
        method: 'PATCH',
        headers: { 'If-Match': '"task:' + task.id + ':' + revision + '"' },
        data: { title },
      },
      expected
    );
  const draft = await request(member, url);
  assert.equal(draft.title, 'Team rehearsal');
  const accepted = await patch(member, draft.revision, 'Acknowledged');
  // Hold an edit based on the member's last read while the owner changes permissions.
  const interrupted = () => patch(member, accepted.revision, 'Pending member edit', [403]);
  await request(owner, '/api/identity/workspaces/local/members/' + encodeURIComponent(member.id), {
    method: 'PATCH',
    data: { role: 'read-only', expectedRole: 'member' },
  });
  assert.equal((await request(member, '/api/auth/status')).team.role, 'read-only');
  await interrupted();
  assert.equal((await request(member, url)).revision, accepted.revision);
  const verify = async () => {
    const saved = await request(owner, url);
    assert.equal(saved.title, 'Current revision');
    assert.equal(saved.revision, accepted.revision + 1);
  };
  await patch(owner, accepted.revision, 'Current revision');
  const pending = () => patch(owner, accepted.revision, 'Old owner edit', [409]);
  await verify();
  const stopped = async () => {
    await stopServer();
    const db = path.join(team.root, '.veritas-kanban', 'veritas.db');
    assert(fs.existsSync(db));
    for (const suffix of ['.owner.lock', '-wal', '-shm', '-journal'])
      assert(!fs.existsSync(db + suffix), 'Writer not drained');
  };
  await stopped();
  const snapshot = path.join(dir, 'stopped-copy');
  fs.cpSync(team.root, snapshot, { recursive: true, errorOnExist: true, force: false });
  await start();
  await pending();
  await interrupted();
  await verify();
  console.log('Restart preserved the acknowledged revision and downgrade');
  const { recoverSnapshot } = await import('../server/dist/storage/sqlite/recover-snapshot.js');
  const { DatabaseSync } = require('node:sqlite');
  const recovered = recoverSnapshot(
    path.join(snapshot, '.veritas-kanban', 'veritas.db'),
    dir,
    path.join(snapshot, 'tasks')
  );
  const db = new DatabaseSync(recovered, { readOnly: true });
  try {
    const record = db
      .prepare(
        "SELECT title,json_extract(task_json,'$.revision') AS revision FROM tasks WHERE id=?"
      )
      .get(task.id);
    assert.equal(record.title, 'Current revision');
    assert.equal(record.revision, accepted.revision + 1);
    const revisions = db
      .prepare('SELECT revision FROM task_changes WHERE task_id=? ORDER BY revision')
      .all(task.id);
    assert.deepEqual(
      revisions.map((row) => row.revision),
      [draft.revision, accepted.revision, record.revision]
    );
    for (const table of [
      'browser_sessions',
      'user_password_credentials',
      'device_sessions',
      'api_tokens',
      'device_pairing_codes',
    ])
      assert(!db.prepare('SELECT 1 FROM ' + table).get());
    assert(!db.prepare("SELECT 1 FROM workspace_memberships WHERE status='active'").get());
    assert(!db.prepare('SELECT 1 FROM workspace_invitations WHERE revoked_at IS NULL').get());
    assert(db.prepare("SELECT 1 FROM audit_entries WHERE action='recovery.access_disabled'").get());
  } finally {
    db.close();
  }
  console.log('Recovered review copy retained acknowledged state with access disabled');
  const res = await patch(owner, accepted.revision + 1, 'Reconciled edit');
  assert.equal(res.revision, accepted.revision + 2);
  assert.equal((await request(owner, url)).title, 'Reconciled edit');
  console.log('Original writer accepted one explicit reconciliation');
}
module.exports = { runRecovery };
