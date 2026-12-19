import { SqliteDatabase, UnsupportedSqliteSchemaError } from '../../storage/sqlite/database.js';
import { SQLITE_BASE_MIGRATIONS } from '../../storage/sqlite/migrations.js';
import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import {
  createTestSqliteDatabase,
  type TestSqliteDatabase,
} from '../../storage/sqlite/test-helpers.js';
import { CredentialAudit } from '../../storage/sqlite/credential-audit.js';
import { SqliteAuditRepository } from '../../storage/sqlite/audit-policy-repositories.js';

describe('credential audit contract', () => {
  let fixture: TestSqliteDatabase;
  let audit: CredentialAudit;
  const actor = {
    actorId: 'operator',
    subjectId: 'member',
    password: 'never-persist',
    token: 'never-persist',
  };
  beforeEach(() => {
    fixture = createTestSqliteDatabase();
    fixture.database
      .open()
      .exec('CREATE TABLE probe (active INTEGER); INSERT INTO probe VALUES(1)');
    audit = new CredentialAudit(fixture.database);
  });
  afterEach(() => fixture.cleanup());
  const disable = () =>
    fixture.database.getConnection().prepare('UPDATE probe SET active=0').run().changes === 1;
  const active = () =>
    fixture.database.getConnection().prepare('SELECT active FROM probe').get()?.active;
  const failAudit = () =>
    fixture.database
      .getConnection()
      .exec('CREATE TRIGGER outage BEFORE INSERT ON audit_entries BEGIN SELECT RAISE(IGNORE); END');
  it.each(['bootstrap', 'reset', 'enroll', 'change', 'issue'] as const)(
    'rolls back %s when a mandatory audit is skipped',
    (action) => {
      failAudit();
      expect(() => audit.commit(action, actor, disable)).toThrow('not persisted');
      expect(active()).toBe(1);
    }
  );
  it('commits only actor, subject and workspace with a successful operation', () => {
    audit.commit('reset', actor, disable);
    fixture.database.close();
    fixture.database.open();
    expect(active()).toBe(0);
    const entries = new SqliteAuditRepository(fixture.database).readRecent();
    expect(entries).toMatchObject([
      { actor: 'operator', resource: 'member', details: { workspaceId: 'local' } },
    ]);
    expect(JSON.stringify(entries)).not.toContain('never-persist');
  });
  it('preserves denial through an outage and retries once across restart', () => {
    failAudit();
    expect(audit.revoke(actor, disable)).toBe('audit-pending');
    fixture.database.close();
    fixture.database.open().exec('DROP TRIGGER outage');
    expect(active()).toBe(0);
    const retry = new CredentialAudit(fixture.database);
    retry.flushRevocations();
    retry.flushRevocations();
    expect(new SqliteAuditRepository(fixture.database).verify()).toEqual({
      valid: true,
      entries: 1,
    });
  });
  it('reports failed denial separately from audit delivery', () => {
    expect(() =>
      audit.revoke(actor, () => {
        disable();
        return false;
      })
    ).toThrow('Revocation did not complete');
    expect(active()).toBe(1);
    expect(new SqliteAuditRepository(fixture.database).readRecent()).toHaveLength(0);
  });
});

it('upgrades schema 36 with its existing membership and refuses a downgrade', () => {
  const migrations = SQLITE_BASE_MIGRATIONS.filter((m) => m.version <= 36);
  const previous = createTestSqliteDatabase({ migrations });
  const current = new SqliteDatabase({ databasePath: previous.databasePath });
  try {
    previous.database.open().exec("UPDATE users SET display_name='Retained' WHERE id='local-user'");
    previous.database.close();
    const db = current.open();
    expect(db.prepare('SELECT display_name FROM users').get()?.display_name).toBe('Retained');
    expect(db.prepare('SELECT COUNT(*) AS n FROM pending_revocation_audits').get()?.n).toBe(0);
    current.close();
    expect(() => previous.database.open()).toThrow(UnsupportedSqliteSchemaError);
  } finally {
    current.close();
    previous.cleanup();
  }
});
