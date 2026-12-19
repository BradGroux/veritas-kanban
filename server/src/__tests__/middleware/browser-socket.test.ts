import { once } from 'node:events';
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import express from 'express';
import request from 'supertest';
import { WebSocket, WebSocketServer } from 'ws';
import { beforeEach, expect, it, vi } from 'vitest';
import { BrowserAccess, browserCookie } from '../../middleware/browser-access.js';
import { authenticateWebSocket, type AuthenticatedWebSocket } from '../../middleware/auth.js';
import { BrowserSessions } from '../../storage/sqlite/browser-sessions.js';
import { createTestSqliteDatabase } from '../../storage/sqlite/test-helpers.js';
import { trackSessionConnection } from '../../services/session-connections.js';
import {
  canReceiveWebSocketEvent,
  sendWebSocketEvent,
  subscribeWebSocketChatSession,
} from '../../services/websocket-permissions.js';

const origin = 'https://team.example.org';
const headers = {
  Host: 'team.example.org',
  Origin: origin,
  'X-Forwarded-Proto': 'https',
  'X-Forwarded-For': '192.0.2.1',
};
const password = 'example socket password';
async function fixture(idle = 60000) {
  const data = createTestSqliteDatabase();
  const db = data.database.open();
  db.exec("UPDATE workspaces SET mode='shared'");
  const sessions = new BrowserSessions(data.database, 'local', Date.now, idle);
  await sessions.enroll('operator', 'local-user', 'alex', password);
  const app = express();
  const gate = new BrowserAccess(app, {
    host: '127.0.0.1',
    origin,
    trustProxy: 'loopback',
    keys: [randomBytes(32).toString('hex')],
    sessions,
    onFailure: vi.fn(),
  });
  app.use(express.json());
  app.use('/api', gate.http);
  const server = createServer(app);
  const wss = new WebSocketServer({ server });
  let peer: AuthenticatedWebSocket;
  const clients = new Set<WebSocket>();
  wss.on('connection', (socket, req) => {
    const auth = authenticateWebSocket(req, req.url === '/disabled' ? undefined : gate);
    if (!auth.authenticated || !auth.role) return socket.close(4001);
    peer = socket as AuthenticatedWebSocket;
    peer.auth = { ...auth, role: auth.role };
    peer.revalidateAuth = auth.revalidateAuth;
    peer.on('close', trackSessionConnection(peer, auth.expiresAtMs));
    peer.on('message', () => {
      if (!canReceiveWebSocketEvent(socket, { permissions: ['task:read'] })) return;
      subscribeWebSocketChatSession(socket, 'example');
      sendWebSocketEvent(socket, 'subscribed');
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  async function login() {
    const result = await sessions.login('alex', password);
    if (!result) throw Error('Fixture login failed');
    return { ...result, Cookie: browserCookie + '=' + result.token };
  }
  async function connect(cookie: string, path = '/ws', extra: Record<string, string> = {}) {
    const ws = new WebSocket('ws://127.0.0.1:' + (server.address() as AddressInfo).port + path, {
      headers: { ...headers, Cookie: cookie, ...extra },
    });
    clients.add(ws);
    const frames: string[] = [];
    ws.on('message', (data) => frames.push(data.toString()));
    const closed = once(ws, 'close');
    await once(ws, 'open');
    return { ws, closed, frames, peer };
  }
  return {
    db,
    app,
    login,
    connect,
    sessions,
    async dispose() {
      for (const client of clients) client.terminate();
      for (const socket of wss.clients) socket.terminate();
      wss.close();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      data.cleanup();
    },
  };
}
let f: Awaited<ReturnType<typeof fixture>>;
beforeEach(async () => {
  f = await fixture();
  return () => f.dispose();
});
it('rejects foreign origins, mixed credentials, ambiguous workspaces and disabled access', async () => {
  const { Cookie } = await f.login();
  for (const path of [
    '/disabled',
    '/ws?workspaceId=other',
    '/ws?workspaceId=local&workspaceId=local',
    '/ws?api_key=other',
  ]) {
    expect((await (await f.connect(Cookie, path)).closed)[0]).toBe(4001);
  }
  for (const extra of [
    { Origin: '' },
    { Origin: 'https://other.example.org' },
    { Authorization: 'Bearer other' },
    { 'X-Forwarded-Proto': 'http' },
    { 'X-Forwarded-For': '192.0.2.1,192.0.2.2' },
  ]) {
    expect((await (await f.connect(Cookie, '/ws', extra)).closed)[0]).toBe(4001);
  }
});
it.each(['logout', 'reset', 'disable', 'remove', 'demote', 'revoke', 'archive'])(
  'ends protected delivery on %s',
  async (reason) => {
    const { Cookie, id } = await f.login();
    const { peer, ws, frames, closed } = await f.connect(Cookie);
    expect(peer.auth).toMatchObject({
      browserSessionId: id,
      isLocalhost: false,
      workspaceRole: 'owner',
    });
    const subscribed = once(ws, 'message');
    ws.send('subscribe');
    await subscribed;
    const deliver = () =>
      sendWebSocketEvent(peer, 'protected', {
        workspaceId: 'local',
        chatSessionId: 'example',
        permissions: ['task:read'],
      });
    const received = once(ws, 'message');
    expect(deliver()).toBe(true);
    await received;
    switch (reason) {
      case 'logout': {
        const status = await request(f.app)
          .get('/api/auth/status')
          .set(headers)
          .set('Cookie', Cookie)
          .expect(200);
        await request(f.app)
          .post('/api/auth/browser/logout')
          .set(headers)
          .set('Cookie', Cookie)
          .set('X-Veritas-CSRF', status.body.csrfToken)
          .send({})
          .expect(204);
        break;
      }
      case 'reset':
        await f.sessions.reset('operator', 'local-user', 'new fixture password', 1);
        break;
      case 'disable':
        f.db.exec("UPDATE users SET disabled_at='2026-07-01'");
        break;
      case 'remove':
        f.db.exec("UPDATE workspace_memberships SET status='removed'");
        break;
      case 'demote':
        f.db.exec("UPDATE workspace_memberships SET role='read-only'");
        break;
      case 'revoke':
        f.sessions.revoke('operator', 'local-user', id);
        break;
      case 'archive':
        f.db.exec("UPDATE workspaces SET archived_at='2026-07-01'");
        break;
    }
    expect(deliver()).toBe(false);
    expect((await closed)[0]).toBe(4001);
    expect(frames).toEqual(['subscribed', 'protected']);
    if (reason === 'demote') {
      const next = await f.connect(Cookie);
      expect(next.peer.auth?.workspaceRole).toBe('read-only');
      expect(sendWebSocketEvent(next.peer, 'stale', { chatSessionId: 'example' })).toBe(false);
    } else expect((await (await f.connect(Cookie)).closed)[0]).toBe(4001);
  }
);
it('rejects a protected message after revocation without waiting for a broadcast', async () => {
  const { Cookie, id } = await f.login();
  const { ws, closed, frames } = await f.connect(Cookie);
  f.sessions.revoke('operator', 'local-user', id);
  ws.send('subscribe');
  expect((await closed)[0]).toBe(4001);
  expect(frames).toEqual([]);
});
it('expires a quiet browser connection without extending the idle deadline', async () => {
  await f.dispose();
  f = await fixture(250);
  const { Cookie } = await f.login();
  const { closed, frames } = await f.connect(Cookie);
  expect((await closed)[0]).toBe(4001);
  expect(frames).toEqual([]);
});
