import { useEffect, useRef, useState } from 'react';
import { useWebSocketStatus } from '@/contexts/WebSocketContext';
import { useIdentity } from '@/hooks/useIdentity';
import { chatEventTarget } from '@/hooks/useTaskSync';

type Counts = { editing: number; online: number; away: number };
export function TaskPresence({ taskId, editing }: { taskId: string; editing: boolean }) {
  const { isConnected, send } = useWebSocketStatus();
  const { authContext, hasPermission, activeWorkspaceId, error, isLoading } = useIdentity();
  const workspaceId = activeWorkspaceId ?? authContext?.workspaceId;
  const canEdit = hasPermission('task:write');
  const enabled =
    !!workspaceId &&
    !!authContext?.userId &&
    authContext.authMethod !== 'api-key' &&
    authContext.role !== 'agent' &&
    typeof crypto.randomUUID === 'function' &&
    !error &&
    !isLoading &&
    hasPermission('task:read') &&
    workspaceId === authContext.workspaceId;
  const [counts, setCounts] = useState<Counts | null | undefined>(undefined);
  const update = useRef<(editing: boolean) => void>(undefined);
  useEffect(() => {
    setCounts(undefined);
    if (!enabled || !send || !isConnected) return;
    const subscription = crypto.randomUUID();
    let expires = window.setTimeout(() => setCounts(null), 40000);
    let dirty = false;
    function receive(event: Event) {
      const message = (event as CustomEvent).detail;
      if (message.subscription !== subscription) return;
      setCounts(message.counts);
      window.clearTimeout(expires);
      expires = window.setTimeout(() => setCounts(null), 40000);
    }
    const publish = () =>
      send({
        type: 'presence:update',
        subscription,
        workspaceId,
        taskId,
        state: document.hidden ? 'away' : dirty && canEdit ? 'editing' : 'online',
      });
    update.current = (value) => {
      dirty = value;
      publish();
    };
    const beat = window.setInterval(publish, 15000);
    chatEventTarget.addEventListener('presence', receive);
    document.addEventListener('visibilitychange', publish);
    return () => {
      update.current = undefined;
      document.removeEventListener('visibilitychange', publish);
      chatEventTarget.removeEventListener('presence', receive);
      window.clearInterval(beat);
      window.clearTimeout(expires);
      send({ type: 'presence:update', subscription, workspaceId, taskId, state: 'leave' });
    };
  }, [taskId, workspaceId, authContext?.userId, enabled, canEdit, isConnected, send]);
  useEffect(
    () => update.current?.(editing),
    [editing, taskId, workspaceId, authContext?.userId, enabled, canEdit, isConnected, send]
  );
  if (!enabled || !send) return null;
  const label =
    !isConnected || counts === null
      ? 'Disconnected'
      : !counts
        ? 'Checking connection…'
        : [
            counts.editing && counts.editing + ' editing',
            counts.online && counts.online + ' online',
            counts.away && counts.away + ' away',
          ]
            .filter(Boolean)
            .join(' · ') || 'Online';
  return (
    <p role="status" aria-label="Task presence" className="text-xs text-muted-foreground">
      {label}
      {counts?.editing ? ' · Changes may overlap.' : ''}
    </p>
  );
}
