import { randomBytes, randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { AuthenticatedWebSocket } from '../../middleware/auth.js';
import { BrowserAccess, browserContext, browserCookie } from '../../middleware/browser-access.js';
import { trackSessionConnection } from '../../services/session-connections.js';
import { BrowserSessions, preparePassword } from '../../storage/sqlite/browser-sessions.js';
import { SqliteIdentityRepository } from '../../storage/sqlite/identity-repository.js';
import {
  createTestSqliteDatabase,
  type TestSqliteDatabase,
} from '../../storage/sqlite/test-helpers.js';

const origin = 'https://team.example.org';
const headers = {
  Host: 'team.example.org',
  Origin: origin,
  'X-Forwarded-Proto': 'https',
  'X-Forwarded-For': '192.0.2.42',
};
const currentPassword = 'example fixture password';
const newPassword = 'replacement fixture password';
const ownerId = 'local-user';
const memberId = 'test-member';
const managedPath = '/api/auth/browser/member-sessions';
const idle = 60000;
const absolute = 300000;
let fixture: TestSqliteDatabase;
let sessions: BrowserSessions;
let app: express.Express;
let now: number;
const notifyFailure = vi.fn();
const dispose: Array<() => void> = [];

beforeEach(async () => {
  notifyFailure.mockClear();
  now = Date.now();
  fixture = createTestSqliteDatabase();
  fixture.database.open().exec("UPDATE workspaces SET mode='shared'");
  sessions = new BrowserSessions(fixture.database, 'local', () => now, idle, absolute);
  await sessions.enroll('operator', ownerId, 'owner', currentPassword);
  app = express();
  const browser = new BrowserAccess(app, {
    origin,
    host: '127.0.0.1',
    trustProxy: 'loopback',
    keys: [randomBytes(32).toString('base64url')],
    sessions,
    onFailure: notifyFailure,
  });
  app.use(express.json());
  app.use('/api', browser.http);
});

afterEach(() => {
  for (const cleanup of dispose.splice(0)) cleanup();
  fixture.cleanup();
});

async function enrollOther(id = memberId, role = 'member', login = 'member') {
  new SqliteIdentityRepository(fixture.database).createUser({
    id,
    displayName: login === 'member' ? 'Member' : login,
  });
  fixture.database
    .getConnection()
    .prepare("INSERT INTO workspace_memberships(workspace_id,user_id,role) VALUES('local',?,?)")
    .run(id, role);
  await sessions.enroll('operator', id, login, currentPassword);
}

async function signIn(login = 'owner') {
  const issue = await sessions.login(login, currentPassword);
  if (!issue) throw new Error('Could not issue fixture session');
  const Cookie = browserCookie + '=' + issue.token;
  const status = await request(app)
    .get('/api/auth/status')
    .set(headers)
    .set('Cookie', Cookie)
    .expect(200);
  return {
    ...issue,
    status: status.body,
    auth: { Cookie, 'X-Veritas-CSRF': status.body.csrfToken },
  };
}

function watchConnection(token: string) {
  const session = sessions.resolve(token);
  if (!session) throw new Error('Could not resolve fixture session');
  const close = vi.fn();
  const ws = { auth: browserContext(session), close, terminate: vi.fn() } as AuthenticatedWebSocket;
  dispose.push(trackSessionConnection(ws));
  return close;
}

it('lists only active sessions for the authenticated user without extending idle activity', async () => {
  await enrollOther();
  const expired = await signIn();
  now += idle;
  const otherUser = await signIn('member');
  const current = await signIn();
  const revoked = await signIn();
  const sibling = await signIn();
  sessions.revoke(ownerId, ownerId, revoked.id);
  const issuedAt = now;
  now += 5000;
  sessions.resolve(sibling.token, true);

  const workspace = new SqliteIdentityRepository(fixture.database).getWorkspace('local');
  expect(current.status).toMatchObject({
    idleSeconds: idle / 1000,
    absoluteSeconds: absolute / 1000,
    team: { userId: ownerId, workspaceId: 'local', role: 'owner', createdAt: workspace?.createdAt },
  });
  const signedOut = await request(app).get('/api/auth/status').set(headers).expect(200);
  expect(signedOut.body).not.toHaveProperty('idleSeconds');
  expect(signedOut.body).not.toHaveProperty('team');

  const path = '/api/v1/auth/browser/sessions';
  await request(app).get(path).set(headers).expect(401);
  await request(app)
    .get(path)
    .set(headers)
    .set(current.auth)
    .set('Origin', 'https://sibling.example.org')
    .expect(403);
  const listed = await request(app).get(path).set(headers).set(current.auth).expect(200);
  expect(listed.headers['cache-control']).toContain('no-store');
  expect(listed.body).toEqual({
    sessions: [
      {
        id: sibling.id,
        current: false,
        clientLabel: null,
        createdAt: new Date(issuedAt).toISOString(),
        lastActivityAt: new Date(now).toISOString(),
        idleExpiresAt: new Date(now + idle).toISOString(),
        absoluteExpiresAt: new Date(sibling.expiresAt).toISOString(),
      },
      {
        id: current.id,
        current: true,
        clientLabel: null,
        createdAt: new Date(issuedAt).toISOString(),
        lastActivityAt: new Date(issuedAt).toISOString(),
        idleExpiresAt: new Date(issuedAt + idle).toISOString(),
        absoluteExpiresAt: new Date(current.expiresAt).toISOString(),
      },
    ],
  });
  for (const { id } of [expired, revoked, otherUser]) expect(listed.text).not.toContain(id);
  expect(sessions.resolve(current.token)?.idleExpiresAt).toBe(issuedAt + idle);
});

it('shows a coarse browser label from sign-in without returning or persisting header metadata', async () => {
  const marker = 'identifier-must-stay-private';
  const login = await request(app)
    .post('/api/auth/browser/login')
    .set(headers)
    .set('X-Veritas-Browser', '1')
    .set('User-Agent', `Mozilla/5.0 (Macintosh) AppleWebKit/537.36 Chrome/130.0.0.0 ${marker}`)
    .send({ login: 'owner', password: currentPassword })
    .expect(204);
  const cookie = login.headers['set-cookie'][0].split(';')[0];
  const result = await request(app)
    .get('/api/auth/browser/sessions')
    .set(headers)
    .set('Cookie', cookie)
    .expect(200);
  expect(result.body.sessions).toEqual([
    expect.objectContaining({ current: true, clientLabel: 'Chrome on macOS' }),
  ]);
  for (const secret of [marker, cookie, '130.0.0.0']) expect(result.text).not.toContain(secret);

  const reopened = new BrowserSessions(fixture.database, 'local', () => now, idle, absolute);
  const current = reopened.resolve(cookie.slice(browserCookie.length + 1));
  if (!current) throw new Error('Could not resolve fixture session');
  expect(reopened.listOwnSessions(current)).toEqual([
    expect.objectContaining({ current: true, clientLabel: null }),
  ]);
  const audit = fixture.database.getConnection().prepare('SELECT * FROM audit_entries').all();
  expect(JSON.stringify(audit)).not.toContain(marker);
});

it('allows owners and admins to manage only their permitted members’ active browser sessions', async () => {
  await enrollOther();
  await enrollOther('admin-user', 'admin', 'admin');
  await enrollOther('peer-admin', 'admin', 'peer');
  const owner = await signIn();
  const admin = await signIn('admin');
  const peer = await signIn('peer');
  const member = await signIn('member');
  const unrelated = await signIn('member');
  const noLongerActive = await signIn('member');
  sessions.revoke(memberId, memberId, noLongerActive.id);
  const memberClose = watchConnection(member.token);
  const unrelatedClose = watchConnection(unrelated.token);
  const remove = (actor: typeof owner, id: string) =>
    request(app).delete(`${managedPath}/${id}`).set(headers).set(actor.auth);
  const list = (actor: typeof owner) => request(app).get(managedPath).set(headers).set(actor.auth);

  await request(app).get(managedPath).set(headers).expect(401);
  await request(app).get(managedPath).set(headers).set('X-API-Key', 'fixture').expect(403);
  await list(member).expect(403, { code: 'BROWSER_SESSION_MANAGEMENT_FORBIDDEN' });
  const forOwner = await list(owner).expect(200);
  expect(forOwner.headers['cache-control']).toContain('no-store');
  expect(forOwner.body.sessions.map(({ id }: { id: string }) => id).sort()).toEqual(
    [admin.id, peer.id, member.id, unrelated.id].sort()
  );
  const forAdmin = await list(admin).expect(200);
  expect(forAdmin.body.sessions).toEqual(
    [member.id, unrelated.id].sort().map((id) =>
      expect.objectContaining({
        id,
        current: false,
        member: { id: memberId, displayName: 'Member', role: 'member' },
        lastActivityAt: new Date(now).toISOString(),
        idleExpiresAt: new Date(now + idle).toISOString(),
      })
    )
  );
  for (const secret of [owner.token, admin.token, peer.token, member.token, unrelated.token])
    expect(forOwner.text).not.toContain(secret);

  await remove(admin, member.id).unset('X-Veritas-CSRF').expect(403, { code: 'INVALID_CSRF' });
  for (const id of [owner.id, admin.id, peer.id, noLongerActive.id, randomUUID()])
    await remove(admin, id).expect(404, { code: 'BROWSER_SESSION_NOT_FOUND' });
  await remove(member, peer.id).expect(404, { code: 'BROWSER_SESSION_NOT_FOUND' });

  const revoked = await remove(admin, member.id).expect(204);
  expect(revoked.headers['set-cookie']).toBeUndefined();
  expect(memberClose).toHaveBeenCalledWith(4001, 'Session authority revoked');
  expect(unrelatedClose).not.toHaveBeenCalled();
  expect(sessions.resolve(member.token)).toBeNull();
  expect(sessions.resolve(unrelated.token)).toBeTruthy();
  expect(sessions.resolve(admin.token)).toBeTruthy();
  const audit = fixture.database
    .getConnection()
    .prepare(
      "SELECT actor,resource FROM audit_entries WHERE action='identity.credential.revoke' AND actor='admin-user'"
    )
    .all();
  expect(audit).toEqual([{ actor: 'admin-user', resource: memberId }]);

  await remove(owner, peer.id).expect(204);
  expect(sessions.resolve(peer.token)).toBeNull();
});

it('rechecks current roles even when the initiating browser session was resolved before the change', async () => {
  await enrollOther();
  await enrollOther('admin-user', 'admin', 'admin');
  const admin = await signIn('admin');
  const member = await signIn('member');
  const stale = sessions.resolve(admin.token);
  if (!stale) throw new Error('Could not resolve fixture session');
  expect(stale.role).toBe('admin');
  const role = fixture.database
    .getConnection()
    .prepare('UPDATE workspace_memberships SET role=? WHERE user_id=?');
  role.run('admin', memberId);
  expect(sessions.listMemberSessions(stale)).toEqual([]);
  expect(sessions.revokeMemberSession(stale, member.id)).toBeNull();
  role.run('member', 'admin-user');
  expect(sessions.listMemberSessions(stale)).toBeNull();
  expect(sessions.revokeMemberSession(stale, member.id)).toBeNull();
  expect(sessions.resolve(member.token)).toBeTruthy();
});

it('revokes the selected owned session and hides foreign IDs, even from the workspace owner', async () => {
  await enrollOther();
  const owner = await signIn();
  const sibling = await signIn();
  const other = await signIn('member');
  const ownerClose = watchConnection(owner.token);
  const siblingClose = watchConnection(sibling.token);
  const otherClose = watchConnection(other.token);
  const remove = (id: string) =>
    request(app)
      .delete('/api/v1/auth/browser/sessions/' + id)
      .set(headers)
      .set(owner.auth);

  await remove(sibling.id).unset('X-Veritas-CSRF').expect(403, { code: 'INVALID_CSRF' });
  const foreign = await remove(other.id).expect(404);
  await remove(randomUUID()).expect(404, foreign.body);
  expect(sessions.resolve(other.token)).toBeTruthy();
  const revoke = await remove(sibling.id).set('Content-Length', '0').expect(204);
  expect(revoke.headers['set-cookie']).toBeUndefined();
  expect(siblingClose).toHaveBeenCalledWith(4001, 'Session authority revoked');
  expect(sessions.resolve(sibling.token)).toBeNull();
  expect(ownerClose).not.toHaveBeenCalled();
  expect(otherClose).not.toHaveBeenCalled();

  const current = await remove(owner.id).expect(204);
  expect(current.headers['set-cookie'][0]).toContain(browserCookie + '=;');
  expect(ownerClose).toHaveBeenCalledWith(4001, 'Session authority revoked');
  expect(sessions.resolve(owner.token)).toBeNull();
});

it('throttles password verification by account across addresses and preserves sessions on rejection', async () => {
  const owner = await signIn();
  const change = () => request(app).post('/api/auth/browser/password').set(headers).set(owner.auth);
  await change().send({ currentPassword, newPassword, userId: memberId }).expect(400);
  await change().unset('Origin').send({ currentPassword, newPassword }).expect(403);
  await change().unset('X-Veritas-CSRF').send({ currentPassword, newPassword }).expect(403);
  await change()
    .send({ currentPassword, newPassword: '😊'.repeat(19) })
    .expect(400, { code: 'INVALID_NEW_PASSWORD' });
  for (let i = 0; i < 4; i++) {
    await change()
      .set('X-Forwarded-For', '192.0.2.' + (i + 100))
      .send({ currentPassword: 'incorrect fixture password', newPassword })
      .expect(403, { code: 'INVALID_CURRENT_PASSWORD' });
  }
  const rejected = await change()
    .send({ currentPassword, newPassword })
    .expect(429, { code: 'PASSWORD_CHANGE_LIMIT' });
  expect(rejected.headers['retry-after']).toBe('60');
  expect(sessions.resolve(owner.token)).toBeTruthy();
});

it('changes the password, audits the write and closes every browser session for that user', async () => {
  await enrollOther();
  const owner = await signIn();
  const sibling = await signIn();
  const other = await signIn('member');
  const ownerClose = watchConnection(owner.token);
  const siblingClose = watchConnection(sibling.token);
  const otherClose = watchConnection(other.token);
  const response = await request(app)
    .post('/api/auth/browser/password')
    .set(headers)
    .set(owner.auth)
    .send({ currentPassword, newPassword })
    .expect(204);
  expect(response.headers['set-cookie'][0]).toContain(browserCookie + '=;');
  expect(ownerClose).toHaveBeenCalledWith(4001, 'Session authority revoked');
  expect(siblingClose).toHaveBeenCalledWith(4001, 'Session authority revoked');
  expect(otherClose).not.toHaveBeenCalled();
  expect(sessions.resolve(owner.token)).toBeNull();
  expect(sessions.resolve(sibling.token)).toBeNull();
  expect(sessions.resolve(other.token)).toBeTruthy();
  expect(await sessions.login('owner', currentPassword)).toBeNull();
  const updated = await sessions.login('owner', newPassword);
  expect(updated && sessions.resolve(updated.token)?.version).toBe(2);
  const audit = fixture.database
    .getConnection()
    .prepare("SELECT * FROM audit_entries WHERE action='identity.credential.change'")
    .all();
  expect(audit).toHaveLength(1);
  expect(audit[0]).toMatchObject({ actor: ownerId, resource: ownerId });
  for (const secret of [owner.token, sibling.token, currentPassword, newPassword])
    expect(JSON.stringify(audit)).not.toContain(secret);
});

it('rechecks both the session and the verified password record after returning from bcrypt', async () => {
  const owner = await signIn();
  const sibling = await signIn();
  const hash = await preparePassword('concurrent fixture password');
  const revoked = sessions.changePassword(owner.token, currentPassword, newPassword);
  sessions.revoke(ownerId, ownerId, owner.id);
  await expect(revoked).resolves.toBe('session-invalid');

  const replaced = sessions.changePassword(sibling.token, currentPassword, newPassword);
  fixture.database
    .getConnection()
    .prepare('UPDATE user_password_credentials SET password_hash=? WHERE user_id=?')
    .run(hash, ownerId);
  await expect(replaced).resolves.toBe('session-invalid');
  expect(await sessions.login('owner', 'concurrent fixture password')).toBeTruthy();
  expect(await sessions.login('owner', newPassword)).toBeNull();
});

it('rolls back password changes when their audit fails and preserves durable individual denial', async () => {
  const owner = await signIn();
  const db = fixture.database.getConnection();
  db.exec(
    'CREATE TRIGGER audit_outage BEFORE INSERT ON audit_entries BEGIN SELECT RAISE(IGNORE); END'
  );

  await expect(
    sessions.changePassword(owner.token, currentPassword, newPassword)
  ).rejects.toThrow();
  expect(sessions.resolve(owner.token)?.version).toBe(1);

  const close = watchConnection(owner.token);
  await request(app)
    .delete('/api/auth/browser/sessions/' + owner.id)
    .set(headers)
    .set(owner.auth)
    .expect(503, { code: 'BROWSER_UNAVAILABLE' })
    .expect('Set-Cookie', new RegExp(browserCookie + '=;'));
  expect(notifyFailure).toHaveBeenCalledWith('audit-pending');
  expect(close).toHaveBeenCalledWith(4001, 'Session authority revoked');
  expect(sessions.resolve(owner.token)).toBeNull();
  expect(db.prepare('SELECT * FROM pending_revocation_audits').all()).toHaveLength(1);
});
