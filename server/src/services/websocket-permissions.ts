import { DEFAULT_WORKSPACE_ID, matchesWorkspace } from '../middleware/workspace-scope.js';
import type { WebSocket } from 'ws';
import {
  hasPermission,
  type AuthenticatedWebSocket,
  type AuthPermission,
} from '../middleware/auth.js';
import { closeWebSocketSafely } from '../utils/websocket-close.js';

const WEBSOCKET_OPEN = 1;
const WS_BACKPRESSURE_LIMIT_BYTES = 1_000_000;

export type WebSocketEventChannel =
  | 'agent-output'
  | 'agent-status'
  | 'broadcasts'
  | 'chat'
  | 'squad'
  | 'tasks'
  | 'telemetry'
  | 'run-sessions'
  | 'workflows';

export interface WebSocketDeliveryOptions {
  workspaceId?: string;
  permissions?: AuthPermission[];
  channel?: WebSocketEventChannel;
  chatSessionId?: string;
}

export interface SubscribedWebSocket extends AuthenticatedWebSocket {
  subscribedChannels?: Set<WebSocketEventChannel>;
  subscribedChatSessionIds?: Set<string>;
}

export function subscribeWebSocketChannel(client: WebSocket, channel: WebSocketEventChannel): void {
  const ws = client as SubscribedWebSocket;
  ws.subscribedChannels ??= new Set();
  ws.subscribedChannels.add(channel);
}

export function subscribeWebSocketChatSession(client: WebSocket, sessionId: string): void {
  const ws = client as SubscribedWebSocket;
  subscribeWebSocketChannel(client, 'chat');
  ws.subscribedChatSessionIds ??= new Set();
  ws.subscribedChatSessionIds.add(sessionId);
}

export function unsubscribeWebSocketChatSession(client: WebSocket, sessionId: string): void {
  (client as SubscribedWebSocket).subscribedChatSessionIds?.delete(sessionId);
}

function hasChannelSubscription(client: WebSocket, channel?: WebSocketEventChannel): boolean {
  if (!channel) return true;
  const subscriptions = (client as SubscribedWebSocket).subscribedChannels;
  // Backward compatible: clients without explicit channel subscriptions still receive
  // events if workspace and permission checks allow them.
  if (!subscriptions || subscriptions.size === 0) return true;
  return subscriptions.has(channel);
}

function hasChatSessionSubscription(client: WebSocket, sessionId?: string): boolean {
  if (!sessionId) return true;
  return (client as SubscribedWebSocket).subscribedChatSessionIds?.has(sessionId) === true;
}

export function isWebSocketBackpressured(client: WebSocket): boolean {
  return (
    typeof client.bufferedAmount === 'number' && client.bufferedAmount > WS_BACKPRESSURE_LIMIT_BYTES
  );
}

export function canReceiveWebSocketEvent(
  client: WebSocket,
  options: WebSocketDeliveryOptions = {}
): boolean {
  const ws = client as AuthenticatedWebSocket;
  if (ws.revalidateAuth) {
    const previous = ws.auth;
    let current;
    try {
      current = ws.revalidateAuth();
    } catch {
      current = null;
    }
    if (
      !previous ||
      !current ||
      current.userId !== previous.userId ||
      current.workspaceId !== previous.workspaceId ||
      current.role !== previous.role ||
      current.browserSessionId !== previous.browserSessionId ||
      (previous.browserSessionId && current.workspaceRole !== previous.workspaceRole) ||
      previous.permissions?.some((grant) => !current.permissions?.includes(grant))
    ) {
      ws.revalidateAuth = () => null;
      ws.auth = undefined;
      closeWebSocketSafely(client, 4001, 'Session authority revoked');
      return false;
    }
    ws.auth = current;
  }
  const auth = ws.auth;
  if (!auth) return false;
  if (!hasChannelSubscription(client, options.channel)) return false;
  if (!hasChatSessionSubscription(client, options.chatSessionId)) return false;

  if (auth.workspaceId !== DEFAULT_WORKSPACE_ID || !matchesWorkspace(options.workspaceId))
    return false;

  const permissions = options.permissions ?? [];
  if (permissions.length === 0) return true;

  return permissions.some((permission) => hasPermission(auth, permission));
}

export function sendWebSocketEvent(
  client: WebSocket,
  payload: string,
  options: WebSocketDeliveryOptions = {}
): boolean {
  if (client.readyState !== WEBSOCKET_OPEN) return false;
  if (!canReceiveWebSocketEvent(client, options)) return false;
  if (isWebSocketBackpressured(client)) {
    closeWebSocketSafely(client, 1013, 'Client backpressure');
    return false;
  }

  client.send(payload);
  return true;
}
