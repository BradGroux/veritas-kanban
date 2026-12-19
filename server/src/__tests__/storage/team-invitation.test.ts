import { afterEach, beforeEach, it, expect } from 'vitest';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { randomBytes, createHash } from 'node:crypto';
import { SqliteDatabase } from '../../storage/sqlite/database.js';
import { SqliteIdentityRepository } from '../../storage/sqlite/identity-repository.js';
import {
  createTestSqliteDatabase,
  type TestSqliteDatabase,
} from '../../storage/sqlite/test-helpers.js';
import { teamInvitation } from '../../storage/sqlite/team-invitation.js';
import { browserAccount } from '../../storage/sqlite/browser-operator.js';
import { BrowserSessions } from '../../storage/sqlite/browser-sessions.js';
import { SqliteAuditRepository } from '../../storage/sqlite/audit-policy-repositories.js';
const password = 'synthetic user password';
const email = 'new@example.org';
let f: TestSqliteDatabase;
let code: string;
let id: string;
const plan = () => ({ databasePath: f.databasePath, userId: 'recipient', email });
function withStore<T>(work: (db: SqliteDatabase, repo: SqliteIdentityRepository) => T) {
  const db = new SqliteDatabase({ databasePath: f.databasePath });
  try {
    db.open();
    return work(db, new SqliteIdentityRepository(db));
  } finally {
    db.close();
  }
}
beforeEach(() => {
  f = createTestSqliteDatabase();
  code = randomBytes(32).toString('hex');
  withStore((db, repo) => {
    db.getConnection().exec("UPDATE workspaces SET mode='shared'");
    id = repo.createInvitation({
      workspaceId: 'local',
      invitedBy: 'local-user',
      role: 'member',
      email,
      tokenHash: createHash('sha256').update(code).digest('hex'),
      expiresAt: '2099-01-01T00:00:00.000Z',
    }).id;
  });
});
afterEach(() => f.cleanup());
it.each(['new', 'existing'])(
  'verifies a %s identity before membership, then enrolls separately',
  async (kind) => {
    if (kind === 'existing')
      withStore((_, repo) => repo.createUser({ id: 'recipient', email, displayName: 'Retained' }));
    const review = teamInvitation(plan(), code);
    expect(review.info.identity).toBe(kind);
    expect(JSON.stringify(review)).not.toContain(code);
    expect(() => teamInvitation({ ...plan(), email: 'other@example.org' }, code)).toThrow();
    if (kind === 'existing')
      expect(() => teamInvitation({ ...plan(), userId: 'other' }, code)).toThrow();
    expect(() => teamInvitation(plan(), code, 'mismatch')).toThrow();
    withStore((_, repo) => expect(repo.getMembership('local', 'recipient')).toBeNull());
    expect(teamInvitation(plan(), code, review.confirmation)).toMatchObject({ accepted: true });
    expect(() => teamInvitation(plan(), code, review.confirmation)).toThrow();
    withStore((db, repo) => {
      expect(repo.getUser('recipient')?.displayName).toBe(
        kind === 'existing' ? 'Retained' : 'recipient'
      );
      expect(repo.getMembership('local', 'recipient')?.role).toBe('member');
      expect(repo.getInvitation(id)?.acceptedBy).toBe('recipient');
      expect(
        db.getConnection().prepare('SELECT * FROM user_password_credentials').get()
      ).toBeUndefined();
      expect(new SqliteAuditRepository(db).verify().valid).toBe(true);
    });
    const account = {
      databasePath: f.databasePath,
      userId: 'recipient',
      action: 'enroll' as const,
      login: 'recipient',
    };
    const preview = await browserAccount(account);
    if (!preview.confirmation) throw Error('Expected enrollment preview');
    await browserAccount(account, { confirmation: preview.confirmation, password });
    const db = new SqliteDatabase({ databasePath: f.databasePath });
    try {
      db.open();
      const sessions = new BrowserSessions(db, 'local');
      const issued = await sessions.login('recipient', password);
      expect(sessions.resolve(issued?.token ?? '')).toMatchObject({
        userId: 'recipient',
        role: 'member',
        workspaceId: 'local',
      });
    } finally {
      db.close();
    }
  }
);
it.each(['revoked', 'expired', 'removed', 'disabled', 'credential', 'issuer', 'audit'])(
  'leaves no partial membership after %s',
  (reason) => {
    const review = teamInvitation(plan(), code);
    withStore((db, repo) => {
      const sql = db.getConnection();
      if (reason === 'revoked') repo.revokeInvitation(id);
      if (reason === 'expired')
        sql.exec("UPDATE workspace_invitations SET expires_at='2000-01-01T00:00:00Z'");
      if (reason === 'issuer') sql.exec("UPDATE workspace_memberships SET role='member'");
      if (reason === 'removed' || reason === 'disabled' || reason === 'credential') {
        repo.createUser({ id: 'recipient', email, displayName: 'Former' });
        if (reason === 'removed')
          sql.exec(
            "INSERT INTO workspace_memberships(workspace_id,user_id,role,status) VALUES('local','recipient','member','removed')"
          );
        else if (reason === 'credential')
          sql.exec(
            "INSERT INTO user_password_credentials VALUES('recipient','recipient','fixture',1,1)"
          );
        else sql.exec("UPDATE users SET disabled_at='2026-01-01' WHERE id='recipient'");
      }
      if (reason === 'audit')
        sql.exec(
          "CREATE TRIGGER reject_audit BEFORE INSERT ON audit_entries BEGIN SELECT RAISE(ABORT,'test'); END;"
        );
    });
    if (reason !== 'audit') expect(() => teamInvitation(plan(), code)).toThrow();
    expect(() => teamInvitation(plan(), code, review.confirmation)).toThrow();
    withStore((_, repo) => {
      expect(repo.getMembership('local', 'recipient')?.status).not.toBe('active');
      expect(repo.getInvitation(id)?.acceptedAt).toBeNull();
      if (reason === 'audit') expect(repo.getUser('recipient')).toBeNull();
    });
  }
);
it('allows one acceptance across simultaneous offline processes without printing the code', async () => {
  const { confirmation } = teamInvitation(plan(), code);
  if (!confirmation) throw Error('Missing confirmation');
  const accept = async () => {
    const child = spawn(
      process.execPath,
      [
        '--import',
        'tsx',
        'src/scripts/team-invitation.ts',
        '--database',
        f.databasePath,
        '--user',
        'recipient',
        '--email',
        email,
        '--confirm',
        confirmation,
      ],
      { env: { PATH: process.env.PATH, HOME: f.rootDir, DATA_DIR: f.rootDir, NODE_ENV: 'test' } }
    );
    let output = '';
    for (const stream of [child.stdout, child.stderr])
      stream.on('data', (chunk) => (output += chunk));
    child.stdin.end(code + '\n');
    const [status] = await once(child, 'close');
    expect(output).not.toContain(code);
    return status;
  };
  const results = (await Promise.all([accept(), accept()])).sort();
  // Exclusive offline opens can both refuse during contention. Only retry
  // if neither committed and the original review is still valid.
  if (results[0] === 1) {
    expect(results).toEqual([1, 1]);
    expect(teamInvitation(plan(), code).confirmation).toBe(confirmation);
    expect(await accept()).toBe(0);
  } else expect(results).toEqual([0, 1]);
  expect(await accept()).toBe(1);
  withStore((_, repo) => expect(repo.getInvitation(id)?.acceptedBy).toBe('recipient'));
}, 15000);
