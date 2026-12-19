import { checkRecoveryEnrollment, prepareRecoveryEnrollment } from './recovery-enrollment.js';
import { recoverAttachments } from './recover-attachments.js';
import {
  copyFileSync,
  constants,
  existsSync,
  lstatSync,
  mkdtempSync,
  mkdirSync,
  renameSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { assertSqliteSchema, getActiveSqliteConnectionCount } from './database.js';
import { SQLITE_BASE_MIGRATIONS } from './migrations.js';
import { inspectSqliteOwnershipLock } from './sqlite-ownership-lock.js';
import { detectSqliteFilesystem } from './filesystem-posture.js';
import { SqliteAuditRepository } from './audit-policy-repositories.js';

// Offline only. A known-good, stopped-writer backup is the trust boundary.
// The destination never aliases or replaces an existing installation.
export function recoverSnapshot(
  snapshot: string,
  parent: string,
  taskBackup?: string,
  mode: 'review' | 'prepare-owner-setup' = 'review'
): string {
  const source = resolve(snapshot);
  const root = resolve(parent);
  if (
    !lstatSync(source).isFile() ||
    !lstatSync(root).isDirectory() ||
    detectSqliteFilesystem(root).posture !== 'supported-local'
  )
    throw new Error('Recovery requires a regular snapshot and local destination directory');
  const assertOffline = () => {
    if (
      getActiveSqliteConnectionCount(source) ||
      inspectSqliteOwnershipLock(source) !== 'available' ||
      ['-wal', '-shm', '-journal'].some((suffix) => existsSync(source + suffix))
    )
      throw new Error('Use a standalone backup with all writers stopped');
  };
  assertOffline();
  const directory = mkdtempSync(join(root, '.vk-recovery-'));
  const raw = join(directory, 'incomplete');
  const prepare = mode === 'prepare-owner-setup';
  const runtime = join(directory, '.veritas-kanban');
  const final = prepare ? join(runtime, 'veritas.db') : join(directory, 'recovered.sqlite');
  copyFileSync(source, raw, constants.COPYFILE_EXCL);
  assertOffline();

  // Inspect the private copy only. Never open the archive for writing.
  const db = new DatabaseSync(raw);
  let attachments;
  let enrollmentBlockers: string[];
  try {
    const version = Number(db.prepare('PRAGMA user_version').get()?.user_version);
    if (version !== 36 && version !== 37 && version !== 38 && version !== 39 && version !== 40)
      throw new Error('Unsupported recovery schema');
    assertSqliteSchema(
      db,
      SQLITE_BASE_MIGRATIONS.filter((m) => m.version <= version)
    );
    db.exec('PRAGMA foreign_keys=ON; PRAGMA synchronous=FULL; BEGIN IMMEDIATE');
    if (
      db.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok' ||
      db.prepare('PRAGMA foreign_key_check').get()
    )
      throw new Error('Invalid snapshot integrity');
    if (
      db.prepare("SELECT 1 FROM workspaces WHERE id<>'local'").get() ||
      !db.prepare("SELECT 1 FROM workspaces WHERE id='local'").get()
    )
      throw new Error('Expected one workspace in this store');
    enrollmentBlockers = checkRecoveryEnrollment(db);
    if (prepare && enrollmentBlockers.length)
      throw new Error(
        'Owner setup requires a reconciled snapshot. Review ' + enrollmentBlockers.join(', ')
      );
    // Every archived principal needs explicit reconciliation. No grant is inferred from an ID.
    db.exec(`
      DELETE FROM openai_oidc_transactions;
      DELETE FROM api_tokens;
      DELETE FROM device_sessions;
      DELETE FROM device_pairing_codes;
      DELETE FROM app_config_documents;
      UPDATE users SET auth_subject=NULL, disabled_at=COALESCE(disabled_at, CURRENT_TIMESTAMP);
      UPDATE workspace_memberships SET status='removed', disabled_at=COALESCE(disabled_at, CURRENT_TIMESTAMP);
      UPDATE workspace_invitations SET token_hash='disabled:'||id, revoked_at=COALESCE(revoked_at,CURRENT_TIMESTAMP);
      UPDATE scheduled_deliverables SET enabled=0,deliverable_json=json_set(deliverable_json,'$.enabled',json('false'));
    `);
    if (prepare) prepareRecoveryEnrollment(db);
    for (const table of ['browser_sessions', 'user_password_credentials']) {
      if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name=?").get(table))
        db.exec('DELETE FROM ' + table);
    }
    if (
      db.prepare('PRAGMA foreign_key_check').get() ||
      db.prepare('PRAGMA integrity_check').get()?.integrity_check !== 'ok'
    )
      throw new Error('Recovery failed integrity validation');
    const audit = new SqliteAuditRepository({ getConnection: () => db });
    if (!audit.verify().valid) throw new Error('Recovery requires a valid audit history');
    attachments = recoverAttachments(db, directory, taskBackup);
    audit.append({
      timestamp: new Date().toISOString(),
      actor: 'operator',
      action: 'recovery.access_disabled',
      resource: 'local',
    });
    if (prepare)
      audit.append({
        timestamp: new Date().toISOString(),
        actor: 'operator',
        action: 'recovery.owner_setup_prepared',
        resource: 'local',
      });
    db.exec('COMMIT');
    // A VACUUM INTO snapshot may start in DELETE mode. Release all
    // reconciliation statements before checkpointing the converted copy.
    if (db.prepare('PRAGMA journal_mode=WAL').all()[0]?.journal_mode !== 'wal')
      throw new Error('Recovery requires WAL');
  } finally {
    db.close();
  }
  const checkpoint = new DatabaseSync(raw);
  try {
    if (checkpoint.prepare('PRAGMA journal_mode').all()[0]?.journal_mode !== 'wal')
      throw new Error('Recovery requires WAL');
    if (checkpoint.prepare('PRAGMA wal_checkpoint(TRUNCATE)').all()[0]?.busy !== 0)
      throw new Error('Recovery database is busy');
  } finally {
    checkpoint.close();
  }
  if (prepare) {
    mkdirSync(runtime, { mode: 0o700 });
    writeFileSync(join(runtime, '.recovery-root'), 'isolated-v1\n', { flag: 'wx', mode: 0o600 });
    // Seed an empty installation policy so startup never migrates a legacy
    // security file from a sibling checkout. Setup generates fresh secrets.
    writeFileSync(join(runtime, 'security.json'), JSON.stringify({ authEnabled: true }) + '\n', {
      flag: 'wx',
      mode: 0o600,
    });
  }
  writeFileSync(
    join(directory, 'recovery.json'),
    JSON.stringify({
      mode,
      enrollmentBlockers,
      attachments,
      securityReconciled: true,
      access: 'disabled',
      requiresEnrollment: true,
      activated: false,
    }) + '\n',
    { flag: 'wx', mode: 0o600 }
  );
  renameSync(raw, final);
  return final;
}
