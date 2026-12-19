import type { AuthenticatedWebSocket, AuthContext } from '../middleware/auth.js';
import { closeWebSocketSafely } from '../utils/websocket-close.js';

import { canReceiveWebSocketEvent } from './websocket-permissions.js';

// One process owns the store. Mutations invalidate matching connections immediately.
// Delivery-time checks still cover changes made outside this process.
const active = new Map<AuthenticatedWebSocket, () => void>();

export function trackSessionConnection(ws: AuthenticatedWebSocket, expiresAt?: number): () => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  function dispose() {
    if (timer) clearTimeout(timer);
    active.delete(ws);
  }
  function deny() {
    dispose();
    ws.auth = undefined;
    ws.revalidateAuth = undefined;
    try {
      closeWebSocketSafely(ws, 4001, 'Session authority revoked');
    } catch {
      ws.terminate();
    }
  }
  function schedule() {
    if (expiresAt === undefined) return;
    const delay = expiresAt - Date.now();
    if (!Number.isFinite(delay) || delay <= 0) return deny();
    timer = setTimeout(
      () => {
        if (!active.has(ws)) return;
        if (ws.auth?.browserSessionId) {
          // A confirmed HTTP action may have renewed idle expiry since connect.
          if (!ws.revalidateAuth) return deny();
          if (!canReceiveWebSocketEvent(ws)) return dispose();
          expiresAt = ws.auth?.expiresAtMs;
          if (expiresAt === undefined) return deny();
        }
        schedule();
      },
      Math.min(delay, 2147483647)
    );
    timer.unref();
  }
  active.set(ws, deny);
  schedule();
  return dispose;
}

export function disconnectSessions(matches: (auth: AuthContext) => boolean): void {
  for (const [ws, deny] of active) if (ws.auth && matches(ws.auth)) deny();
}

export function disconnectMember(workspaceId: string, userId: string): void {
  disconnectSessions(
    (auth) =>
      auth.workspaceId === workspaceId &&
      auth.userId === userId &&
      Boolean(auth.workspaceRole || auth.deviceSessionId || auth.apiTokenId)
  );
}
