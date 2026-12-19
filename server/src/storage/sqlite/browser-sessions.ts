import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { DatabaseSync, SQLOutputValue } from 'node:sqlite';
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
const sessionSummary =
  's.id,s.created_at,s.last_activity_at,s.idle_expires_at,s.absolute_expires_at';
const CLIENT_LABEL_LIMIT = 2048;

function browserClientLabel(userAgent: string | undefined) {
  const ua = userAgent?.slice(0, 512) ?? '';
  const browser = [
    [/\bEdg(?:e|A|iOS)?\//i, 'Edge'],
    [/\b(?:OPR|Opera)\//i, 'Opera'],
    [/\b(?:Firefox|FxiOS)\//i, 'Firefox'],
    [/\b(?:Chrome|CriOS|Chromium)\//i, 'Chrome'],
    [/\bSafari\//i, 'Safari'],
  ] as const;
  const platform = [
    [/\bAndroid\b/i, 'Android'],
    [/\b(?:iPhone|iPad|iPod)\b/i, 'iOS'],
    [/\bWindows\b/i, 'Windows'],
    [/\bMacintosh\b/i, 'macOS'],
    [/\bCrOS\b/i, 'ChromeOS'],
    [/\bLinux\b/i, 'Linux'],
  ] as const;
  const client = browser.find(([pattern]) => pattern.test(ua))?.[1];
  const os = platform.find(([pattern]) => pattern.test(ua))?.[1];
  return client && os ? `${client} on ${os}` : (client ?? null);
}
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
const staleSessionRevocation = new Error('Member browser session authority changed');
// A failed durable denial closes browser access across all handles until
// the operator reconciles the store and restarts the process.
const unavailableStores = new Set<string>();
export class BrowserSessions {
  private readonly audit: CredentialAudit;
  // Labels are only a display hint. Store neither raw headers nor durable device metadata.
  private readonly clientLabels = new Map<string, string>();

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
  async login(login: string, password: string, previousToken?: string, userAgent?: string) {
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
    const client = browserClientLabel(userAgent);
    if (client) {
      if (this.clientLabels.size >= CLIENT_LABEL_LIMIT) {
        const oldest = this.clientLabels.keys().next();
        if (!oldest.done) this.clientLabels.delete(oldest.value);
      }
      this.clientLabels.set(id, client);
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
        `SELECT ${sessionSummary} ${validSession}
          AND s.user_id=? ORDER BY s.last_activity_at DESC,s.id`
      )
      .all(session.workspaceId, now, now, now, session.userId)
      .map((row) => this.describeSession(row, session));
  }
  private describeSession(row: Record<string, SQLOutputValue>, session: Session) {
    return {
      id: String(row.id),
      current: row.id === session.id,
      clientLabel: this.clientLabels.get(String(row.id)) ?? null,
      createdAt: new Date(Number(row.created_at)).toISOString(),
      lastActivityAt: new Date(Number(row.last_activity_at)).toISOString(),
      idleExpiresAt: new Date(Number(row.idle_expires_at)).toISOString(),
      absoluteExpiresAt: new Date(Number(row.absolute_expires_at)).toISOString(),
    };
  }
  private managedSessionRows(session: Session, sessionId?: string) {
    const now = this.now();
    // A single snapshot checks the actor's live browser authority and filters the targets.
    return this.db
      .prepare(
        `WITH manager AS (
          SELECT m.role,s.user_id,s.workspace_id ${validSession}
          AND w.mode='shared' AND s.id=? AND s.user_id=? AND m.role IN ('owner','admin')
        ), targets AS (
          SELECT ${sessionSummary},s.user_id,u.display_name,m.role ${validSession}
          AND (? IS NULL OR s.id=?) AND EXISTS (
            SELECT 1 FROM manager WHERE workspace_id=s.workspace_id AND user_id<>s.user_id
            AND (role='owner' OR m.role IN ('member','reviewer','read-only'))
          )
        )
        SELECT targets.* FROM manager LEFT JOIN targets ON 1=1
        ORDER BY lower(targets.display_name),targets.user_id,targets.last_activity_at DESC,targets.id`
      )
      .all(
        session.workspaceId,
        now,
        now,
        now,
        session.id,
        session.userId,
        session.workspaceId,
        now,
        now,
        now,
        sessionId ?? null,
        sessionId ?? null
      );
  }
  listMemberSessions(session: Session) {
    const rows = this.managedSessionRows(session);
    if (!rows.length) return null;
    return rows
      .filter((row) => row.id !== null)
      .map((row) => ({
        ...this.describeSession(row, session),
        member: {
          id: String(row.user_id),
          displayName: String(row.display_name),
          role: String(row.role),
        },
      }));
  }
  revokeMemberSession(session: Session, sessionId: string) {
    const subject = this.managedSessionRows(session, sessionId)[0]?.user_id;
    if (typeof subject !== 'string') return null;
    try {
      return this.revokeSessions(session.userId, subject, sessionId, () => {
        // Recheck both sides after acquiring the write lock.
        if (this.managedSessionRows(session, sessionId)[0]?.user_id !== subject)
          throw staleSessionRevocation;
      });
    } catch (error) {
      if (error === staleSessionRevocation) return null;
      throw error;
    }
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
    return this.revokeSessions(actorId, userId, sessionId);
  }
  private revokeSessions(
    actorId: string,
    userId: string,
    sessionId?: string,
    checkAuthority?: () => void
  ) {
    try {
      const outcome = this.audit.revoke({ actorId, subjectId: userId }, (db) => {
        checkAuthority?.();
        const args = [this.workspaceId, userId, sessionId ?? null, sessionId ?? null];
        const filter =
          'workspace_id=? AND user_id=? AND (? IS NULL OR id=?) AND revoked_at IS NULL';
        db.prepare(
          "UPDATE browser_sessions SET revoked_at=?,revocation_reason='revoked' WHERE " + filter
        ).run(this.now(), ...args);
        return !db.prepare('SELECT 1 FROM browser_sessions WHERE ' + filter).get(...args);
      });
      if (sessionId) this.clientLabels.delete(sessionId);
      return outcome;
    } catch (error) {
      if (error !== staleSessionRevocation) unavailableStores.add(this.database.databasePath);
      throw error;
    }
  }
}
