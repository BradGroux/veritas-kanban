import type { DatabaseSync } from 'node:sqlite';
import { SqliteAuditRepository } from './audit-policy-repositories.js';
import type { SqliteDatabase } from './database.js';

type Identity = { actorId: string; subjectId: string };
type CredentialAction = 'enroll' | 'bootstrap' | 'reset' | 'change' | 'issue' | 'login-denied';
type Mutation = (db: DatabaseSync) => boolean;

// Only identifiers cross this boundary. Never serialize the caller's input object.
export class CredentialAudit {
  private readonly audit: SqliteAuditRepository;

  constructor(private readonly database: SqliteDatabase) {
    this.audit = new SqliteAuditRepository(database);
  }

  private transaction<T>(write: (db: DatabaseSync) => T): T {
    const db = this.database.getConnection();
    if (db.isTransaction)
      throw new Error('Credential mutations require an independent transaction');
    if (![2, 3].includes(Number(db.prepare('PRAGMA synchronous').get()?.synchronous)))
      throw new Error('Durable SQLite writes required');
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = write(db);
      db.exec('COMMIT');
      return result;
    } catch (error) {
      if (db.isTransaction) db.exec('ROLLBACK');
      throw error;
    }
  }

  commit(action: CredentialAction, identity: Identity, mutate: Mutation): void {
    this.transaction((db) => {
      if (mutate(db) !== true) throw new Error('Credential mutation did not complete');
      this.audit.append({
        timestamp: new Date().toISOString(),
        action: 'identity.credential.' + action,
        actor: identity.actorId,
        resource: identity.subjectId,
        details: { workspaceId: 'local' },
      });
    });
  }

  // Denial is durable before delivery. A failed append leaves the intent for retry.
  revoke(identity: Identity, deny: Mutation): 'audited' | 'audit-pending' {
    this.transaction((db) => {
      if (deny(db) !== true) throw new Error('Revocation did not complete');
      const result = db
        .prepare(
          'INSERT INTO pending_revocation_audits(actor_id,subject_id,created_at) VALUES(?,?,?)'
        )
        .run(identity.actorId, identity.subjectId, new Date().toISOString());
      if (result.changes !== 1) throw new Error('Revocation intent did not persist');
    });
    try {
      this.flushRevocations();
      return 'audited';
    } catch {
      return 'audit-pending';
    }
  }

  flushRevocations(): void {
    this.transaction((db) => {
      const rows = db.prepare('SELECT * FROM pending_revocation_audits ORDER BY id').all();
      const remove = db.prepare('DELETE FROM pending_revocation_audits WHERE id=?');
      for (const row of rows) {
        this.audit.append({
          timestamp: String(row.created_at),
          action: 'identity.credential.revoke',
          actor: String(row.actor_id),
          resource: String(row.subject_id),
          details: { workspaceId: 'local' },
        });
        if (remove.run(row.id).changes !== 1) throw new Error('Audit intent could not be retired');
      }
    });
  }
}
