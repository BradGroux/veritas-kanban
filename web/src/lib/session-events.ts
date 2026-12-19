import type { AuthStatus } from '@veritas-kanban/shared';

export function sessionIdentity(status: AuthStatus): string {
  return JSON.stringify([
    status.browserPassword === true,
    status.userId ?? null,
    status.workspaceId ?? null,
    status.team ?? null,
  ]);
}

export const SESSION_INVALIDATED = 'veritas:session-invalidated';

export function invalidateSession() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(SESSION_INVALIDATED));
}
