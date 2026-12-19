import { it, expect, vi, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { AuthenticatedWebSocket, AuthContext } from '../middleware/auth.js';
import { TaskPresence } from '../services/task-presence.js';
import { trackSessionConnection, disconnectMember } from '../services/session-connections.js';

function connect(userId: string, workspaceRole: AuthContext['workspaceRole'] = 'member') {
  const auth: AuthContext = {
    workspaceRole,
    role: 'read-only',
    userId,
    workspaceId: 'local',
    authMethod: 'session',
    isLocalhost: false,
  };
  const send = vi.fn();
  const ws = {
    readyState: 1,
    send,
    auth,
    close: vi.fn(),
    revalidateAuth: () => auth,
  } as unknown as AuthenticatedWebSocket;
  const subscription = randomUUID();
  return {
    auth,
    ws,
    send,
    beat: (state = 'online', taskId = 'private-task') => ({
      subscription,
      state,
      taskId,
      title: 'Secret draft',
    }),
    last: () => JSON.parse(send.mock.calls.at(-1)?.[0]).counts,
  };
}
afterEach(() => vi.useRealTimers());
it('counts other viewers once and drops disconnected, expired and revoked sessions', async () => {
  vi.useFakeTimers();
  const presence = new TaskPresence(async (id) => id === 'private-task');
  const viewer = connect('viewer', 'read-only'),
    one = connect('member'),
    two = connect('member'),
    foreign = connect('other');
  foreign.auth.workspaceId = 'other';
  const dispose = trackSessionConnection(viewer.ws);
  try {
    await presence.receive(viewer.ws, viewer.beat('editing'));
    await presence.receive(one.ws, one.beat('away'));
    expect(one.last()).toEqual({ online: 1, editing: 0, away: 0 });
    expect(viewer.last().away).toBe(1);
    await presence.receive(two.ws, two.beat('editing'));
    expect(viewer.last()).toEqual({ online: 0, editing: 1, away: 0 });
    await presence.receive(foreign.ws, foreign.beat());
    expect(foreign.send).not.toHaveBeenCalled();
    presence.remove(two.ws);
    expect(viewer.last().away).toBe(1);
    vi.advanceTimersByTime(20000);
    await presence.receive(viewer.ws, viewer.beat());
    vi.advanceTimersByTime(16000);
    presence.expire();
    expect(viewer.last()).toEqual({ online: 0, editing: 0, away: 0 });
    expect(JSON.stringify(viewer.send.mock.calls)).not.toMatch(/Secret|private-task|member/);
    disconnectMember('local', 'viewer');
    viewer.send.mockClear();
    await presence.receive(two.ws, two.beat());
    expect(viewer.send).not.toHaveBeenCalled();
    expect(viewer.ws.close).toHaveBeenCalledWith(4001, 'Session authority revoked');
  } finally {
    dispose();
  }
});
it('drops hidden tasks and late responses after leaving or losing access', async () => {
  const visibility = vi.fn().mockResolvedValue(false);
  const presence = new TaskPresence(visibility);
  const client = connect('sam');
  await presence.receive(client.ws, client.beat());
  visibility.mockResolvedValue(true);
  const pending = presence.receive(client.ws, client.beat());
  await presence.receive(client.ws, client.beat('leave'));
  await pending;
  const next = presence.receive(client.ws, client.beat());
  client.ws.revalidateAuth = () => null;
  await next;
  expect(client.send).not.toHaveBeenCalled();
});
it('rejoins on a new connection and stops at workspace changes', async () => {
  const presence = new TaskPresence(async () => true);
  const viewer = connect('viewer'),
    writer = connect('writer'),
    replacement = connect('writer');
  await presence.receive(viewer.ws, viewer.beat());
  await presence.receive(writer.ws, writer.beat('editing'));
  presence.remove(writer.ws);
  expect(viewer.last().editing).toBe(0);
  await presence.receive(replacement.ws, replacement.beat());
  expect(viewer.last().online).toBe(1);
  replacement.auth.workspaceId = 'changed';
  presence.expire();
  expect(viewer.last().online).toBe(0);
});
