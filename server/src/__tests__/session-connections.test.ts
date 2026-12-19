import { it, expect, vi, afterEach } from 'vitest';
import type { AuthenticatedWebSocket, AuthContext } from '../middleware/auth.js';
import {
  disconnectMember,
  disconnectSessions,
  trackSessionConnection,
} from '../services/session-connections.js';
import { sendWebSocketEvent } from '../services/websocket-permissions.js';

function connect(auth: Partial<AuthContext>, delay?: number) {
  const context: AuthContext = {
    role: 'read-only',
    workspaceId: 'local',
    userId: 'alice',
    isLocalhost: false,
    ...auth,
  };
  const ws = {
    readyState: 1,
    auth: context,
    close: vi.fn(),
    send: vi.fn(),
    revalidateAuth: () => context,
  } as unknown as AuthenticatedWebSocket;
  const dispose = trackSessionConnection(ws, delay === undefined ? undefined : Date.now() + delay);
  return { ws, dispose };
}

afterEach(() => {
  disconnectSessions(() => true);
  vi.useRealTimers();
});
it('expires a quiet socket at its deadline without a message or heartbeat', () => {
  vi.useFakeTimers();
  const { ws } = connect({ authMethod: 'session' }, 100);
  const other = connect({ authMethod: 'session' }, 50);
  other.dispose();
  vi.advanceTimersByTime(99);
  expect(ws.close).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(ws.close).toHaveBeenCalledWith(4001, 'Session authority revoked');
  expect(other.ws.close).not.toHaveBeenCalled();
  expect(sendWebSocketEvent(ws, 'protected')).toBe(false);
  expect(ws.send).not.toHaveBeenCalled();
});
it('invalidates member credentials together while leaving the installation owner and other members connected', () => {
  const member = [
    connect({ workspaceRole: 'admin' }),
    connect({ deviceSessionId: 'device' }),
    connect({ apiTokenId: 'token' }),
  ];
  const owner = connect({ role: 'admin', installationOwner: true });
  const user = connect({ userId: 'bob', workspaceRole: 'member' });
  disconnectMember('local', 'alice');
  for (const { ws } of member) {
    expect(ws.close).toHaveBeenCalledOnce();
    expect(sendWebSocketEvent(ws, 'protected')).toBe(false);
  }
  expect(owner.ws.close).not.toHaveBeenCalled();
  expect(user.ws.close).not.toHaveBeenCalled();
});
it('follows a renewed browser deadline once and closes when it is no longer valid', () => {
  vi.useFakeTimers();
  const now = Date.now();
  const { ws } = connect({ browserSessionId: 'example', expiresAtMs: now + 100 }, 100);
  ws.revalidateAuth = () =>
    Date.now() < now + 300 ? { ...ws.auth!, expiresAtMs: now + 300 } : null;
  vi.advanceTimersByTime(299);
  expect(ws.close).not.toHaveBeenCalled();
  vi.advanceTimersByTime(1);
  expect(ws.close).toHaveBeenCalledWith(4001, 'Session authority revoked');
  expect(sendWebSocketEvent(ws, 'protected')).toBe(false);
});
