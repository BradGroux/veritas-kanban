import { requireValue } from '../helpers/require-value.js';
import { recoverSnapshot } from '../../storage/sqlite/recover-snapshot.js';
import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, afterEach, describe, it, expect, vi } from 'vitest';
import bcrypt from 'bcrypt';
import { BrowserSessions, preparePassword } from '../../storage/sqlite/browser-sessions.js';
import { SQLITE_BASE_MIGRATIONS } from '../../storage/sqlite/migrations.js';
import { SqliteDatabase, UnsupportedSqliteSchemaError } from '../../storage/sqlite/database.js';
import {
  createTestSqliteDatabase,
  type TestSqliteDatabase,
} from '../../storage/sqlite/test-helpers.js';
import { envSchema } from '../../config/env.js';

const DAY = 86400000;
const password = 'test fixture only 123';
const user = 'local-user';
describe('browser credentials behind disabled login', () => {
  let f: TestSqliteDatabase;
  let sessions: BrowserSessions;
  let now: number;
  beforeEach(async () => {
    now = Date.UTC(2026, 0, 1);
    f = createTestSqliteDatabase();
    f.database.open();
    sessions = new BrowserSessions(f.database, 'local', () => now);
    await sessions.enroll('operator', user, 'Test.User', password);
  });
  afterEach(() => {
    vi.restoreAllMocks();
    f.cleanup();
  });
  async function issue(previous?: string) {
    const session = await sessions.login(' test.user ', password, previous);
    if (!session) throw new Error('expected login');
    return session;
  }
  it('rotates only after successful authentication, persists only a digest and reloads current membership', async () => {
    const first = await issue();
    expect(await sessions.login('test.user', 'invalid', first.token)).toBeNull();
    expect(await sessions.login('unknown', password)).toBeNull();
    expect(sessions.resolve(first.token)?.role).toBe('owner');
    const second = await issue(first.token);
    expect(second.token).not.toBe(first.token);
    expect(sessions.resolve(first.token)).toBeNull();
    f.database.close();
    const db = f.database.open();
    expect(() => new BrowserSessions(f.database, 'other', () => now)).toThrow();
    expect(sessions.resolve(second.token)).toMatchObject({
      id: second.id,
      userId: user,
      version: 1,
      workspaceId: 'local',
    });
    for (const table of ['browser_sessions', 'audit_entries', 'user_password_credentials']) {
      const rows = JSON.stringify(db.prepare('SELECT * FROM ' + table).all());
      for (const secret of [first.token, second.token, password])
        expect(rows.includes(secret)).toBe(false);
    }
    db.exec("UPDATE workspace_memberships SET role='member'");
    expect(sessions.resolve(second.token)?.role).toBe('member');
    db.exec(
      "UPDATE workspace_memberships SET status='removed';UPDATE workspace_memberships SET status='active'"
    );
    expect(sessions.resolve(second.token)).toBeNull();
  });
  it('does not renew on passive reads and enforces both exact deadlines', async () => {
    const first = await issue();
    now += DAY - 1;
    expect(sessions.resolve(first.token)).toBeTruthy();
    now++;
    expect(sessions.resolve(first.token, true)).toBeNull();
    const second = await issue();
    for (let i = 0; i < 27; i++) {
      now += DAY / 2;
      expect(sessions.resolve(second.token, true)?.absoluteExpiresAt).toBe(second.expiresAt);
    }
    expect(sessions.resolve(second.token)?.idleExpiresAt).toBe(second.expiresAt);
    now += DAY / 2;
    expect(sessions.resolve(second.token)).toBeNull();
  });
  it('blocks stale comparisons and competing resets while retaining revocations', async () => {
    const original = await issue();
    const other = new SqliteDatabase({ databasePath: f.databasePath });
    try {
      other.open();
      const writer = new BrowserSessions(other, 'local', () => now);
      const comparison = vi.spyOn(bcrypt, 'compare');
      const pending = sessions.login('test.user', password);
      expect(comparison).toHaveBeenCalled();
      const replacement = 'replacement fixture 42';
      const credential = requireValue(
        f.database.getConnection().prepare('SELECT * FROM user_password_credentials').get()
      );
      other
        .getConnection()
        .exec('UPDATE user_password_credentials SET credential_version=credential_version+1');
      expect(await pending).toBeNull();
      expect(sessions.resolve(original.token)).toBeNull();
      expect(credential.credential_version).toBe(1);
      const fresh = await issue();
      const race = Promise.allSettled([
        sessions.reset('operator', user, replacement, 2),
        writer.reset('operator', user, replacement, 2),
      ]);
      expect(writer.revoke('operator', user, fresh.id)).toBe('audited');
      expect((await race).filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(sessions.resolve(fresh.token)).toBeNull();
      expect(await sessions.login('test.user', password)).toBeNull();
      expect(await writer.login('test.user', replacement)).toBeTruthy();
    } finally {
      other.close();
    }
  });
  it('rolls back failed grants and resets, keeps denial through audit outage and fails closed on storage failure', async () => {
    const session = await issue();
    const db = f.database.getConnection();
    db.exec('CREATE TRIGGER outage BEFORE INSERT ON audit_entries BEGIN SELECT RAISE(IGNORE); END');
    await expect(issue(session.token)).rejects.toThrow();
    await expect(sessions.reset('operator', user, 'replacement fixture 42', 1)).rejects.toThrow();
    expect(sessions.resolve(session.token)?.version).toBe(1);
    expect(sessions.revoke(user, user, session.id)).toBe('audit-pending');
    expect(sessions.resolve(session.token)).toBeNull();
    db.exec('DROP TRIGGER outage');
    const fresh = await issue();
    db.exec(
      'CREATE TRIGGER deny_write BEFORE UPDATE ON browser_sessions BEGIN SELECT RAISE(IGNORE); END'
    );
    await expect(issue(fresh.token)).rejects.toThrow();
    expect(sessions.resolve(fresh.token)).toBeTruthy();
    const other = new SqliteDatabase({ databasePath: f.databasePath });
    try {
      other.open();
      const observer = new BrowserSessions(other, 'local', () => now);
      const reset = observer.reset('operator', user, password, 1);
      expect(() => sessions.revoke(user, user)).toThrow();
      expect(() => observer.resolve(fresh.token)).toThrow(/reconciliation/);
      await expect(reset).rejects.toThrow(/reconciliation/);
    } finally {
      other.close();
    }
    expect(() => sessions.resolve(fresh.token)).toThrow(/reconciliation/);
  });
  it('rejects ambiguous enrollment, unsupported session policies and unfinished activation', async () => {
    await expect(sessions.enroll('operator', 'unknown', 'new', password)).rejects.toThrow();
    await expect(preparePassword('too short')).rejects.toThrow();
    await expect(preparePassword('😊'.repeat(19))).rejects.toThrow();
    for (const absolute of [0, DAY - 1, 31 * DAY, NaN])
      expect(() => new BrowserSessions(f.database, 'local', Date.now, DAY, absolute)).toThrow();
    expect(
      envSchema.safeParse({ VERITAS_ADMIN_KEY: 'test', VERITAS_BROWSER_PASSWORD_ENABLED: 'true' })
        .success
    ).toBe(false);
    expect(envSchema.safeParse({ VERITAS_ADMIN_KEY: 'test' }).success).toBe(true);
  });
});
it('upgrades a populated schema 39 and rolls back only through its retained snapshot', () => {
  const migrations = SQLITE_BASE_MIGRATIONS.filter((m) => m.version <= 39);
  const f = createTestSqliteDatabase({ migrations });
  try {
    const db = f.database.open();
    db.exec("UPDATE users SET display_name='preserved'");
    f.database.runMigrations(SQLITE_BASE_MIGRATIONS);
    expect(db.prepare('PRAGMA user_version').get()?.user_version).toBe(40);
    expect(db.prepare('SELECT display_name FROM users').get()?.display_name).toBe('preserved');
    expect(db.prepare('SELECT * FROM user_password_credentials').all()).toEqual([]);
    f.database.close();
    const old = new SqliteDatabase({ databasePath: f.databasePath, migrations });
    try {
      expect(() => old.open()).toThrow(UnsupportedSqliteSchemaError);
    } finally {
      old.close();
    }
    const folder = requireValue(readdirSync(f.rootDir).find((name) => name.includes('.before-v')));
    const rollback = new SqliteDatabase({
      databasePath: recoverSnapshot(join(f.rootDir, folder, 'snapshot.sqlite'), f.rootDir),
      migrations,
      readOnly: true,
    });
    try {
      expect(rollback.open().prepare('SELECT display_name FROM users').get()?.display_name).toBe(
        'preserved'
      );
    } finally {
      rollback.close();
    }
  } finally {
    f.cleanup();
  }
});
