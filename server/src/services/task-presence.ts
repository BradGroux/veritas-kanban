import { z } from 'zod';
import { hasPermission, type AuthenticatedWebSocket as Socket } from '../middleware/auth.js';
import { canReceiveWebSocketEvent, sendWebSocketEvent } from './websocket-permissions.js';

const update = z.object({
  taskId: z.string().min(1).max(256),
  subscription: z.string().uuid(),
  state: z.enum(['away', 'online', 'editing', 'leave']),
});
type Entry = z.infer<typeof update> & { expires: number };
const access = {
  workspaceId: 'local',
  permissions: ['task:read'] as ['task:read'],
  channel: 'tasks' as const,
};
const rank = { away: 1, online: 2, editing: 3, leave: 0 };

// One lease per socket. A browser receives only aggregate counts for its own open task.
export class TaskPresence {
  private entries = new Map<Socket, Entry>();
  private pending = new WeakMap<Socket, object>();
  constructor(private visible: (taskId: string) => Promise<boolean>) {}
  private allowed(ws: Socket) {
    return (
      ws.readyState === 1 &&
      canReceiveWebSocketEvent(ws, access) &&
      !!ws.auth?.userId &&
      ws.auth.role !== 'agent' &&
      ws.auth.workspaceRole !== 'agent' &&
      ws.auth.authMethod !== 'api-key'
    );
  }
  async receive(ws: Socket, message: unknown) {
    const parsed = update.safeParse(message);
    if (!parsed.success) return;
    const entry = parsed.data;
    const old = this.entries.get(ws);
    if (entry.state === 'leave') {
      this.pending.delete(ws);
      if (old?.subscription === entry.subscription) this.remove(ws);
      return;
    }
    if (!this.allowed(ws)) {
      this.remove(ws);
      return;
    }
    const ticket = {};
    this.pending.set(ws, ticket);
    const visible = await this.visible(entry.taskId);
    if (this.pending.get(ws) !== ticket) return;
    this.pending.delete(ws);
    if (!visible || !this.allowed(ws)) {
      this.remove(ws);
      return;
    }
    if (entry.state === 'editing' && !hasPermission(ws.auth, 'task:write')) entry.state = 'online';
    this.entries.set(ws, { ...entry, expires: Date.now() + 35000 });
    if (old && old.taskId !== entry.taskId) this.refresh(old.taskId);
    this.refresh(
      entry.taskId,
      old?.taskId === entry.taskId && old.state === entry.state ? ws : undefined
    );
  }
  remove(ws: Socket) {
    this.pending.delete(ws);
    const old = this.entries.get(ws);
    this.entries.delete(ws);
    if (old) this.refresh(old.taskId);
  }
  expire() {
    const changed = new Set<string>();
    for (const [ws, entry] of this.entries)
      if (entry.expires <= Date.now() || !this.allowed(ws)) {
        this.entries.delete(ws);
        changed.add(entry.taskId);
      }
    for (const id of changed) this.refresh(id);
  }
  private refresh(id: string, only?: Socket) {
    const peers = [...this.entries].filter(
      ([ws, entry]) => entry.taskId === id && entry.expires > Date.now() && this.allowed(ws)
    );
    for (const [ws, entry] of peers) {
      if (only && ws !== only) continue;
      const states = new Map<string, Entry['state']>();
      for (const [peer, value] of peers) {
        const user = peer.auth?.userId;
        if (peer === ws || !user) continue;
        const before = states.get(user);
        if (!before || rank[value.state] > rank[before]) states.set(user, value.state);
      }
      const counts = { editing: 0, online: 0, away: 0 };
      for (const state of states.values()) if (state !== 'leave') counts[state]++;
      sendWebSocketEvent(
        ws,
        JSON.stringify({ type: 'presence:summary', subscription: entry.subscription, counts }),
        access
      );
    }
  }
}
