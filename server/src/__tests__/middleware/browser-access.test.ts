import { randomBytes } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import {
  BrowserAccess,
  browserCookie,
  disabledBrowserCookie,
} from '../../middleware/browser-access.js';
import {
  authenticate,
  authorizePermission,
  authorizeWrite,
  type AuthenticatedRequest,
} from '../../middleware/auth.js';
import { requireLocalAgentCapability } from '../../middleware/local-agent-capability.js';
import { BrowserSessions } from '../../storage/sqlite/browser-sessions.js';
import {
  createTestSqliteDatabase,
  type TestSqliteDatabase,
} from '../../storage/sqlite/test-helpers.js';

const origin = 'https://team.example.org';
const headers = {
  Host: 'team.example.org',
  Origin: origin,
  'X-Forwarded-Proto': 'https',
  'X-Forwarded-For': '192.0.2.1',
  'X-Veritas-Browser': '1',
};
const credentials = { login: 'alex', password: 'fixture browser password' };
const key = randomBytes(32).toString('hex');
let f: TestSqliteDatabase;
let sessions: BrowserSessions;
let app: express.Express;
const failure = vi.fn();
function server(trustProxy = 'loopback', keys = [key], beforeAuth?: () => void) {
  const api = express();
  const gate = new BrowserAccess(api, {
    origin,
    keys,
    trustProxy,
    host: '127.0.0.1',
    sessions,
    onFailure: failure,
  });
  api.use(express.json());
  api.use('/api', gate.http);
  api.post('/api/auth/device-pairing/exchange', (_req, res) => res.sendStatus(201));
  if (beforeAuth)
    api.use('/api/tasks', (_req, _res, next) => {
      beforeAuth();
      next();
    });
  api.use('/api', authenticate, authorizeWrite);
  api.get(['/api/context', '/api/auth/context'], (req: AuthenticatedRequest, res) =>
    res.json(req.auth)
  );
  api.post('/api/tasks', authorizePermission('task:write'), (_req, res) => res.sendStatus(204));
  api.post('/api/admin', authorizePermission('admin:manage'), (_req, res) => res.sendStatus(204));
  api.post('/api/execute', requireLocalAgentCapability, (_req, res) => res.sendStatus(204));
  return api;
}
beforeEach(async () => {
  failure.mockReset();
  f = createTestSqliteDatabase();
  f.database.open().exec("UPDATE workspaces SET mode='shared'");
  sessions = new BrowserSessions(f.database, 'local');
  await sessions.enroll('operator', 'local-user', credentials.login, credentials.password);
  app = server();
});
afterEach(() => {
  f.cleanup();
  vi.unstubAllEnvs();
});

async function login(previous?: string) {
  const call = request(app).post('/api/auth/browser/login').set(headers);
  if (previous) call.set('Cookie', previous);
  const res = await call.send(credentials).expect(204);
  const header = res.headers['set-cookie'][0];
  expect(header).toMatch(/^__Host-veritas_browser_session=[\w-]{43};/);
  for (const flag of ['Secure', 'HttpOnly', 'SameSite=Lax', 'Path=/', 'Max-Age='])
    expect(header).toContain(flag);
  expect(header).not.toContain('Domain=');
  expect(res.text).toBe('');
  const cookie = header.split(';')[0];
  const status = await request(app)
    .get('/api/v1/auth/status')
    .set(headers)
    .set('Cookie', cookie)
    .expect(200);
  expect(status.body).toMatchObject({
    authenticated: true,
    browserPassword: true,
    workspaceId: 'local',
    csrfToken: expect.any(String),
  });
  expect(status.headers['cache-control']).toContain('no-store');
  return { Cookie: cookie, 'X-Veritas-CSRF': status.body.csrfToken };
}
it('rejects unsupported configuration before login and uses only the configured proxy', async () => {
  for (const proxy of ['true', '1', '0.0.0.0/0', '::/0', '*', ''])
    expect(() => server(proxy)).toThrow();
  expect(() => server('loopback', ['short'])).toThrow();
  const untrusted = server('192.0.2.0/24');
  await request(untrusted)
    .post('/api/auth/browser/login')
    .set(headers)
    .send(credentials)
    .expect(403);
  for (const [name, value] of [
    ['Origin', 'null'],
    ['Origin', 'https://sibling.example.org'],
    ['X-Forwarded-Proto', 'http'],
    ['X-Forwarded-For', '192.0.2.1, 192.0.2.2'],
    ['X-Forwarded-Host', 'other.example.org'],
    ['X-Veritas-Browser', '0'],
  ]) {
    await request(app)
      .post('/api/auth/browser/login')
      .set(headers)
      .set(name, value)
      .send(credentials)
      .expect(403);
  }
  await request(app)
    .post('/api/auth/browser/login')
    .set(headers)
    .unset('Origin')
    .send(credentials)
    .expect(403);
  await request(app)
    .post('/api/auth/browser/login')
    .set(headers)
    .type('form')
    .send(credentials)
    .expect(403);
  f.database.getConnection().exec("UPDATE workspaces SET mode='local'");
  expect(() => server()).toThrow(/shared workspace/);
});
it('rotates, binds CSRF to the session, and rechecks current membership and capability ceilings', async () => {
  const first = await login();
  const second = await login(first.Cookie);
  expect(first.Cookie === second.Cookie).toBe(false);
  await request(app).get('/api/context').set(headers).set(first).expect(401);
  const context = await request(app).get('/api/context').set(headers).set(second).expect(200);
  expect(context.body).toMatchObject({
    role: 'read-only',
    workspaceRole: 'owner',
    isLocalhost: false,
  });
  expect(context.body.installationOwner).toBeUndefined();
  expect(context.body.permissions).not.toContain('agent:write');
  for (const path of ['admin', 'execute'])
    await request(app)
      .post('/api/' + path)
      .set(headers)
      .set(second)
      .send({})
      .expect(403);
  await request(app)
    .post('/api/tasks')
    .set(headers)
    .set(second)
    .unset('Origin')
    .send({})
    .expect(403);
  await request(app)
    .post('/api/tasks')
    .set(headers)
    .set(second)
    .set('X-Veritas-CSRF', first['X-Veritas-CSRF'])
    .send({})
    .expect(403);
  await request(app)
    .post('/api/tasks')
    .set(headers)
    .set(second)
    .send({ workspaceId: 'other' })
    .expect(403);
  await request(app).post('/api/tasks').set(headers).set(second).send({}).expect(204);
  app = server('loopback', ['n'.repeat(48), key]);
  await request(app).post('/api/tasks').set(headers).set(second).send({}).expect(204);
  f.database.getConnection().exec("UPDATE workspace_memberships SET role='read-only'");
  await request(app).post('/api/tasks').set(headers).set(second).send({}).expect(403);
  f.database.getConnection().exec("UPDATE workspace_memberships SET status='removed'");
  await request(app).get('/api/context').set(headers).set(second).expect(401);
});
it('does not fall through to local or API credentials and makes logout durable', async () => {
  const s = await login();
  await request(app)
    .get('/api/context')
    .set(headers)
    .set(s)
    .set('Authorization', 'Bearer example')
    .expect(403);
  await request(app)
    .get('/api/context')
    .set(headers)
    .set('Cookie', s.Cookie + '; veritas_session=other')
    .expect(403);
  await request(app)
    .get('/api/context')
    .set(headers)
    .set('Cookie', s.Cookie + '; ' + s.Cookie)
    .expect(401);
  await request(app)
    .post('/api/auth/browser/logout')
    .set(headers)
    .set('Cookie', s.Cookie)
    .send({})
    .expect(403);
  const result = await request(app)
    .post('/api/auth/browser/logout')
    .set(headers)
    .set(s)
    .send({})
    .expect(204);
  expect(result.headers['set-cookie'][0]).toContain(browserCookie + '=;');
  await request(app).get('/api/context').set(headers).set(s).expect(401);
  const disabled = express();
  disabled.use(disabledBrowserCookie, (_req, res) => res.sendStatus(204));
  await request(disabled).get('/api/context').set(s).expect(401);
  await request(disabled).get('/api/context').expect(204);
});
it('checks for revocation again at write admission and preserves standalone pairing', async () => {
  app = server('loopback', [key], () => sessions.revoke('local-user', 'local-user'));
  const s = await login();
  await request(app).post('/api/tasks').set(headers).set(s).send({}).expect(401);
  await request(app).post('/api/auth/device-pairing/exchange').set(headers).send({}).expect(201);
  await request(app)
    .post('/api/auth/device-pairing/exchange')
    .set(headers)
    .set(s)
    .send({})
    .expect(401);
});
it('requires service authentication and rejects contradictory origin evidence on reads', async () => {
  vi.stubEnv('NODE_ENV', 'development');
  vi.stubEnv('VERITAS_AUTH_ENABLED', 'false');
  vi.stubEnv('VERITAS_AUTH_LOCALHOST_BYPASS', 'true');
  vi.stubEnv('VERITAS_ADMIN_KEY', 'fixture-only-service-key');
  await request(app).get('/api/auth/context').set('Authorization', 'invalid').expect(401);
  const service = await request(app)
    .get('/api/auth/context')
    .set('X-API-Key', 'fixture-only-service-key')
    .expect(200);
  expect(service.body.authMethod).toBe('api-key');
  const s = await login();
  const status = () => request(app).get('/api/auth/status').set(headers).unset('Origin').set(s);
  await status().set('Sec-Fetch-Site', 'same-origin').expect(200);
  await status().set('Sec-Fetch-Site', 'same-site').expect(403);
  await status().set('Referer', 'https://sibling.example.org/').expect(403);
});
it('bounds failed attempts by resolved address and normalized login across IPv4 and IPv6', async () => {
  const invalid = { ...credentials, password: 'wrong' };
  for (let i = 0; i < 10; i++)
    await request(app).post('/api/auth/browser/login').set(headers).send(invalid).expect(401);
  await request(app).post('/api/auth/browser/login').set(headers).send(credentials).expect(429);
  for (let i = 0; i < 10; i++)
    await request(app)
      .post('/api/auth/browser/login')
      .set(headers)
      .set('X-Forwarded-For', '2001:db8::1')
      .send({ ...invalid, login: ' ALEX ' })
      .expect(401);
  await request(app)
    .post('/api/auth/browser/login')
    .set(headers)
    .set('X-Forwarded-For', '192.0.2.2')
    .send(credentials)
    .expect(429);
  await request(app)
    .post('/api/auth/browser/login')
    .set(headers)
    .set('X-Forwarded-For', '192.0.2.2')
    .send({ ...invalid, login: 'unknown' })
    .expect(401);
});
