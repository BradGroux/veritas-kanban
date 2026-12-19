import { createHash } from 'node:crypto';
import { existsSync, lstatSync, realpathSync } from 'node:fs';
import { resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { z } from 'zod';
import { CredentialAudit } from './credential-audit.js';
import { SqliteAuditRepository } from './audit-policy-repositories.js';
import { BrowserSessions, normalizeLogin, preparePassword } from './browser-sessions.js';
import { SqliteDatabase, assertSqliteSchema, getActiveSqliteConnectionCount } from './database.js';
import { SQLITE_BASE_MIGRATIONS } from './migrations.js';
import { inspectSqliteOwnershipLock } from './sqlite-ownership-lock.js';

const operatorSchema = z
  .object({
    databasePath: z.string().trim().min(1),
    action: z.enum(['create-owner', 'enroll', 'reset', 'revoke']),
    userId: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._@+-]{0,127}$/),
    login: z.string().optional(),
  })
  .strict();
export type AccountPlan = z.input<typeof operatorSchema>;
function inspect(db: DatabaseSync, plan: AccountPlan) {
  assertSqliteSchema(db, SQLITE_BASE_MIGRATIONS);
  const workspace = db
    .prepare(
      "SELECT name,archived_at,created_by FROM workspaces WHERE id='local' AND mode='shared'"
    )
    .get();
  if (
    !workspace ||
    workspace.archived_at !== null ||
    db.prepare("SELECT 1 FROM workspaces WHERE id<>'local'").get() ||
    db.prepare('PRAGMA integrity_check').all()[0]?.integrity_check !== 'ok' ||
    db.prepare('PRAGMA foreign_key_check').get() ||
    !new SqliteAuditRepository({ getConnection: () => db }).verify().valid ||
    (plan.action !== 'revoke' && db.prepare('SELECT 1 FROM pending_revocation_audits').get())
  )
    throw new Error('Resolve workspace integrity or outstanding audit entries first');
  const { userId, action, login } = plan;
  if (userId.toLowerCase() === 'local-user') throw new Error('Reserved personal user');
  const user = db.prepare('SELECT disabled_at FROM users WHERE id=?').get(userId);
  const membership = db
    .prepare(
      "SELECT role,status,disabled_at FROM workspace_memberships WHERE workspace_id='local' AND user_id=?"
    )
    .get(userId);
  const credential = db
    .prepare('SELECT credential_version FROM user_password_credentials WHERE user_id=?')
    .get(userId);
  if (action === 'create-owner') {
    if (
      user ||
      workspace.created_by !== null ||
      db
        .prepare(
          `SELECT 1 FROM users
      UNION ALL SELECT 1 FROM device_sessions
      UNION ALL SELECT 1 FROM device_pairing_codes
      UNION ALL SELECT 1 FROM workspace_memberships
      UNION ALL SELECT 1 FROM workspace_invitations
      UNION ALL SELECT 1 FROM user_password_credentials
      UNION ALL SELECT 1 FROM audit_entries WHERE action LIKE 'identity.%' OR action LIKE '%owner%' OR action LIKE '%membership%' OR action LIKE 'recovery.%' LIMIT 1`
        )
        .get()
    )
      throw new Error(
        'Owner setup requires an existing workspace without ownership or invitation history'
      );
  } else if (!credential && action !== 'enroll') throw new Error('No enrolled credential');
  else if (
    action !== 'revoke' &&
    (!user ||
      user.disabled_at !== null ||
      !membership ||
      membership.status !== 'active' ||
      membership.disabled_at !== null ||
      membership.role === 'agent')
  )
    throw new Error('Active member required');
  if (action === 'create-owner' || action === 'enroll') {
    if (
      !login ||
      credential ||
      db.prepare('SELECT 1 FROM user_password_credentials WHERE login_normalized=?').get(login)
    )
      throw new Error('Choose an unused login and an unenrolled user');
  } else if (login !== undefined) throw new Error('Login is only used for enrollment');
  return {
    ...plan,
    workspaceName: String(workspace.name),
    role: membership?.role ?? null,
    version: Number(credential?.credential_version ?? 0),
  };
}

// A confirmation binds a reviewed operation to the same file and identity.
// Authority is local filesystem access, never possession of the review digest.
export async function browserAccount(
  input: AccountPlan,
  apply?: { confirmation: string; password?: string }
) {
  const plan = operatorSchema.parse(input);
  const path = resolve(plan.databasePath);
  plan.databasePath = path;
  if (plan.login !== undefined) plan.login = normalizeLogin(plan.login);
  const { stat, database } = offlineTeamDatabase(path);
  try {
    const db = database.open();
    const info = inspect(db, plan);
    const confirmation = createHash('sha256')
      .update(JSON.stringify([realpathSync(path), stat.dev, stat.ino, info]))
      .digest('hex');
    if (!apply) return { info, confirmation };
    if (confirmation !== apply.confirmation)
      throw new Error('Repeat the dry run and confirm the current workspace');
    const { action, userId, login } = plan;
    const sessions = new BrowserSessions(database, 'local');
    const password = apply.password ?? '';
    if (action === 'revoke') {
      const delivery = sessions.revoke('operator', userId);
      if (delivery === 'audit-pending')
        throw new Error('Revocation committed. Repair audit storage before restarting.');
      return { info, completed: true };
    }
    if (action === 'reset') await sessions.reset('operator', userId, password, info.version);
    else if (action === 'enroll') await sessions.enroll('operator', userId, login!, password);
    else {
      const hash = await preparePassword(password);
      const backup = database.retainOperatorBackup();
      new CredentialAudit(database).commit(
        'bootstrap',
        { actorId: 'operator', subjectId: userId },
        (tx) => {
          inspect(tx, plan);
          return (
            tx.prepare('INSERT INTO users (id,display_name) VALUES (?,?)').run(userId, userId)
              .changes === 1 &&
            tx
              .prepare(
                "INSERT INTO workspace_memberships(workspace_id,user_id,role,status,joined_at) VALUES ('local',?,'owner','active',CURRENT_TIMESTAMP)"
              )
              .run(userId).changes === 1 &&
            tx
              .prepare(
                'INSERT INTO user_password_credentials(user_id,login_normalized,password_hash,credential_version,password_changed_at) VALUES (?,?,?,1,?)'
              )
              .run(userId, login!, hash, Date.now()).changes === 1
          );
        }
      );
      return { info, completed: true, backup };
    }
    return { info, completed: true };
  } finally {
    database.close();
  }
}

export function offlineTeamDatabase(path: string) {
  const stat = lstatSync(path);
  if (
    !stat.isFile() ||
    !stat.size ||
    stat.nlink !== 1 ||
    getActiveSqliteConnectionCount(path) ||
    inspectSqliteOwnershipLock(path) !== 'available' ||
    ['-wal', '-shm', '-journal'].some((s) => existsSync(path + s))
  )
    throw new Error('Stop all writers and use an existing standalone SQLite store');
  const database = new SqliteDatabase({
    databasePath: path,
    applyMigrations: false,
    offlineOperator: true,
  });
  return { stat, database };
}
