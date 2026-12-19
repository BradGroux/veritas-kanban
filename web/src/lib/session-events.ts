export const SESSION_INVALIDATED = 'veritas:session-invalidated';

export function invalidateSession() {
  if (typeof window !== 'undefined') window.dispatchEvent(new Event(SESSION_INVALIDATED));
}
