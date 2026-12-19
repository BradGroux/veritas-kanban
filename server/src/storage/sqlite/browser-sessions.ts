import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import bcrypt from 'bcrypt';
import { CredentialAudit } from './credential-audit.js';
import type { SqliteDatabase } from './database.js';

const DAY = 86400000;
const cost = process.env.NODE_ENV === 'test' ? 4 : 12;
const digest = (token: string) => createHash('sha256').update(token).digest('hex');
const active = ` JOIN users u ON u.id=c.user_id
  JOIN workspace_memberships m ON m.user_id=u.id
  JOIN workspaces w ON w.id=m.workspace_id
  WHERE u.disabled_at IS NULL AND m.status='active' AND m.disabled_at IS NULL
  AND m.role<>'agent' AND w.archived_at IS NULL AND w.id=?`;
const validSession = ` FROM browser_sessions s
  JOIN user_password_credentials c ON c.user_id=s.user_id AND c.credential_version=s.credential_version
  ${active} AND s.workspace_id=m.workspace_id AND s.revoked_at IS NULL
  AND s.last_activity_at<=? AND s.idle_expires_at>? AND s.absolute_expires_at>?`;
export function normalizeLogin(value: string) {
  const login = value.trim();
  if (!/^[a-zA-Z0-9._@+-]{1,128}$/.test(login)) throw new Error('Invalid login name');
  return login.toLowerCase();
}
function validPassword(value: string) {
  return (
    [...value].length >= 15 && Buffer.byteLength(value) <= 72 && !/[\uD800-\uDFFF]/u.test(value)
  );
}
export async function preparePassword(password: string) {
  if (!validPassword(password))
    throw new Error('Use at least 15 characters and at most 72 UTF-8 bytes');
  return bcrypt.hash(password, cost);
}
let dummy: Promise<string> | undefined;
type Session = {
  id: string;
  userId: string;
  workspaceId: string;
  workspaceCreatedAt: string;
  role: string;
  absoluteExpiresAt: number;
  idleExpiresAt: number;
  version: number;
};
const stalePasswordChange = new Error('Browser session authority changed');
// A failed durable denial closes browser access across all handles until
// the operator reconciles the store and restarts the process.
const unavailableStores = new Set<string>();
export class BrowserSessions {
  private readonly audit: CredentialAudit;

  constructor(
    private readonly database: SqliteDatabase,
    private readonly workspaceId: string,
    private readonly now = Date.now,
    private readonly idle = DAY,
    private readonly absolute = 14 * DAY
  ) {
    if (
      workspaceId !== 'local' ||
      !Number.isSafeInteger(idle) ||
      !Number.isSafeInteger(absolute) ||
      idle < 1 ||
      idle > absolute ||
      absolute > 30 * DAY
    )
      throw new Error('Invalid browser session policy');
    this.audit = new CredentialAudit(database);
  }
  private get db() {
    if (unavailableStores.has(this.database.databasePath))
      throw new Error('Session storage needs reconciliation');
    return this.database.getConnection();
  }
  assertSharedWorkspace() {
    if (
      !this.db
        .prepare("SELECT 1 FROM workspaces WHERE id=? AND mode='shared' AND archived_at IS NULL")
        .get(this.workspaceId) ||
      this.db.prepare('SELECT 1 FROM workspaces WHERE id<>?').get(this.workspaceId)
    )
      throw new Error('Expected a single active shared workspace');
  }
  get lifetimes() {
    return { idleSeconds: this.idle / 1000, absoluteSeconds: this.absolute / 1000 };
  }
  private member(db: DatabaseSync, userId: string) {
    if (db !== this.db) throw new Error('Session storage changed');
    return !!db
      .prepare(`SELECT 1 FROM (SELECT ? AS user_id) c ${active}`)
      .get(userId, this.workspaceId);
  }
  async enroll(actorId: string, userId: string, login: string, password: string) {
    const normalized = normalizeLogin(login);
    const hash = await preparePassword(password);
    this.audit.commit(
      'enroll',
      { actorId, subjectId: userId },
      (db) =>
        this.member(db, userId) &&
        db
          .prepare(
            'INSERT INTO user_password_credentials(user_id,login_normalized,password_hash,credential_version,password_changed_at) VALUES (?,?,?,1,?)'
          )
          .run(userId, normalized, hash, this.now()).changes === 1
    );
  }
  async reset(actorId: string, userId: string, password: string, expectedVersion: number) {
    const hash = await preparePassword(password);
    this.audit.commit(
      'reset',
      { actorId, subjectId: userId },
      (db) =>
        this.member(db, userId) &&
        this.replacePassword(db, userId, hash, expectedVersion, 'reset', this.now())
    );
  }
  private replacePassword(
    db: DatabaseSync,
    userId: string,
    hash: string,
    version: number,
    reason: 'reset' | 'change',
    now: number
  ) {
    if (
      db
        .prepare(
          'UPDATE user_password_credentials SET password_hash=?,password_changed_at=?,credential_version=credential_version+1 WHERE user_id=? AND credential_version=?'
        )
        .run(hash, now, userId, version).changes !== 1
    )
      return false;
    db.prepare(
      'UPDATE browser_sessions SET revoked_at=?,revocation_reason=? WHERE user_id=? AND revoked_at IS NULL'
    ).run(now, reason, userId);
    return !db
      .prepare('SELECT 1 FROM browser_sessions WHERE user_id=? AND revoked_at IS NULL')
      .get(userId);
  }
  async changePassword(token: string, currentPassword: string, newPassword: string) {
    if (!validPassword(newPassword)) return 'invalid-new-password';
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return 'session-invalid';
    const key = digest(token);
    const now = this.now();
    const row = this.db
      .prepare(
        `SELECT s.id,s.user_id,s.credential_version,c.password_hash ${validSession} AND s.token_hash=?`
      )
      .get(this.workspaceId, now, now, now, key) as
      | { id: string; user_id: string; credential_version: number; password_hash: string }
      | undefined;
    if (!row) return 'session-invalid';
    if (
      !validPassword(currentPassword) ||
      !(await bcrypt.compare(currentPassword, row.password_hash))
    )
      return 'invalid-current-password';
    const hash = await preparePassword(newPassword);
    try {
      this.audit.commit('change', { actorId: row.user_id, subjectId: row.user_id }, (db) => {
        if (db !== this.db) throw new Error('Session storage changed');
        this.assertSharedWorkspace();
        const now = this.now();
        // Check the exact password record verified above and the initiating
        // session under the write lock, after both awaited bcrypt operations.
        if (
          !db
            .prepare(
              `SELECT 1 ${validSession} AND s.token_hash=? AND s.id=? AND s.user_id=? AND c.credential_version=? AND c.password_hash=?`
            )
            .get(
              this.workspaceId,
              now,
              now,
              now,
              key,
              row.id,
              row.user_id,
              row.credential_version,
              row.password_hash
            )
        )
          throw stalePasswordChange;
        return this.replacePassword(db, row.user_id, hash, row.credential_version, 'change', now);
      });
    } catch (error) {
      if (error === stalePasswordChange) return 'session-invalid';
      throw error;
    }
    return 'changed';
  }
  async login(login: string, password: string, previousToken?: string) {
    let name = '';
    try {
      name = normalizeLogin(login);
    } catch {
      /* Invalid logins take the same comparison path. */
    }
    const row = this.db
      .prepare(
        `SELECT c.user_id,c.password_hash,c.credential_version FROM user_password_credentials c ${active} AND c.login_normalized=?`
      )
      .get(this.workspaceId, name);
    const hash = row
      ? String(row.password_hash)
      : await (dummy ??= bcrypt.hash(randomBytes(32).toString('hex'), cost));
    const match = await bcrypt.compare(validPassword(password) ? password : '', hash);
    if (!row || !match || !validPassword(password)) {
      this.audit.commit('login-denied', { actorId: 'browser', subjectId: 'unknown' }, () => true);
      return null;
    }
    const userId = String(row.user_id);
    const token = randomBytes(32).toString('base64url');
    const id = randomUUID();
    let expiresAt = 0;
    let stale = false;
    try {
      this.audit.commit('issue', { actorId: userId, subjectId: userId }, (db) => {
        if (db !== this.db) throw new Error('Session storage changed');
        const now = this.now();
        expiresAt = now + this.absolute;
        if (previousToken) {
          db.prepare(
            "UPDATE browser_sessions SET revoked_at=?,revocation_reason='rotated' WHERE workspace_id=? AND token_hash=? AND user_id=? AND revoked_at IS NULL"
          ).run(now, this.workspaceId, digest(previousToken), userId);
          if (
            db
              .prepare(
                'SELECT 1 FROM browser_sessions WHERE workspace_id=? AND token_hash=? AND user_id=? AND revoked_at IS NULL'
              )
              .get(this.workspaceId, digest(previousToken), userId)
          )
            return false;
        }
        db.prepare(
          'DELETE FROM browser_sessions WHERE id IN (SELECT id FROM browser_sessions WHERE idle_expires_at<=? ORDER BY idle_expires_at LIMIT 64)'
        ).run(now);
        stale =
          db
            .prepare(
              `INSERT INTO browser_sessions(id,token_hash,user_id,workspace_id,credential_version,authenticated_at,created_at,last_activity_at,idle_expires_at,absolute_expires_at)
          SELECT ?,?,c.user_id,m.workspace_id,c.credential_version,?,?,?,?,? FROM user_password_credentials c ${active}
          AND c.user_id=? AND c.login_normalized=? AND c.credential_version=? AND c.password_hash=?`
            )
            .run(
              id,
              digest(token),
              now,
              now,
              now,
              now + this.idle,
              expiresAt,
              this.workspaceId,
              userId,
              name,
              Number(row.credential_version),
              hash
            ).changes !== 1;
        return !stale;
      });
    } catch (error) {
      if (stale) return null;
      throw error;
    }
    return { id, token, expiresAt };
  }
  resolve(token: string, touch = false): Session | null {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
    return this.resolveDigest(digest(token), touch);
  }
  // Keep only the lookup digest on long-lived connections. Passive delivery
  // never updates idle activity.
  socketLookup(token: string): () => Session | null {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return () => null;
    const key = digest(token);
    return () => this.resolveDigest(key, false);
  }
  private resolveDigest(key: string, touch: boolean): Session | null {
    const now = this.now();
    if (touch)
      this.db
        .prepare(
          `UPDATE browser_sessions SET last_activity_at=?,idle_expires_at=min(absolute_expires_at,?)
       WHERE id IN (SELECT s.id ${validSession} AND s.token_hash=?)`
        )
        .run(now, now + this.idle, this.workspaceId, now, now, now, key);
    const row = this.db
      .prepare(
        `SELECT s.id,s.user_id AS userId,s.workspace_id AS workspaceId,w.created_at AS workspaceCreatedAt,m.role,s.absolute_expires_at AS absoluteExpiresAt,s.idle_expires_at AS idleExpiresAt,s.credential_version AS version ${validSession} AND s.token_hash=?`
      )
      .get(this.workspaceId, now, now, now, key);
    return (row as Session | undefined) ?? null;
  }
  listOwnSessions(session: Session) {
    const now = this.now();
    return this.db
      .prepare(
        `SELECT s.id,s.created_at,s.last_activity_at,s.idle_expires_at,s.absolute_expires_at ${validSession}
          AND s.user_id=? ORDER BY s.last_activity_at DESC,s.id`
      )
      .all(session.workspaceId, now, now, now, session.userId)
      .map((row) => ({
        id: String(row.id),
        current: row.id === session.id,
        createdAt: new Date(Number(row.created_at)).toISOString(),
        lastActivityAt: new Date(Number(row.last_activity_at)).toISOString(),
        idleExpiresAt: new Date(Number(row.idle_expires_at)).toISOString(),
        absoluteExpiresAt: new Date(Number(row.absolute_expires_at)).toISOString(),
      }));
  }
  revokeOwnSession(session: Session, sessionId: string) {
    const now = this.now();
    if (
      !this.db
        .prepare(`SELECT 1 ${validSession} AND s.user_id=? AND s.id=?`)
        .get(session.workspaceId, now, now, now, session.userId, sessionId)
    )
      return null;
    return this.revoke(session.userId, session.userId, sessionId);
  }
  revoke(actorId: string, userId: string, sessionId?: string) {
    try {
      return this.audit.revoke({ actorId, subjectId: userId }, (db) => {
        const args = [this.workspaceId, userId, sessionId ?? null, sessionId ?? null];
        const filter =
          'workspace_id=? AND user_id=? AND (? IS NULL OR id=?) AND revoked_at IS NULL';
        db.prepare(
          "UPDATE browser_sessions SET revoked_at=?,revocation_reason='revoked' WHERE " + filter
        ).run(this.now(), ...args);
        return !db.prepare('SELECT 1 FROM browser_sessions WHERE ' + filter).get(...args);
      });
    } catch (error) {
      unavailableStores.add(this.database.databasePath);
      throw error;
    }
  }
}
