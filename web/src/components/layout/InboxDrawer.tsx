import { Drawer, Text } from '@mantine/core';
import { useLayoutEffect, useRef, useState } from 'react';
import { useIdentity } from '@/hooks/useIdentity';
import { useView } from '@/contexts/ViewContext';
import { useBoardSessionTasks } from '@/hooks/useTasks';
import { usePreferenceScope } from '@/contexts/PersonalPreferences';
import { PersonalInbox } from '@/components/dashboard/PersonalInbox';
import { NeedsAttentionQueue } from '@/components/dashboard/NeedsAttentionQueue';
import { api } from '@/lib/api';

function TeamItems({ scope, open }: { scope: string; open: (id: string) => void }) {
  const { data, error, refetch } = useBoardSessionTasks();
  if (error)
    return (
      <Text role="alert">
        Could not check task access. <button onClick={() => void refetch()}>Retry</button>
      </Text>
    );
  if (!data) return <Text role="status">Checking access…</Text>;
  return <PersonalInbox scope={scope} tasks={data} open={open} expanded />;
}

export default function InboxDrawer({
  close,
  mobile = false,
}: {
  close: () => void;
  mobile?: boolean;
}) {
  const { navigateToTask, setView } = useView();
  const { activeWorkspace, activeMembership, authContext, hasPermission } = useIdentity();
  const key = usePreferenceScope();
  const scope =
    key &&
    activeWorkspace &&
    !activeWorkspace.archivedAt &&
    activeMembership?.status === 'active' &&
    !activeMembership.disabledAt &&
    activeMembership.role !== 'agent' &&
    activeMembership.userId === authContext?.userId &&
    activeWorkspace.id === authContext.workspaceId &&
    authContext.authMethod !== 'api-key' &&
    hasPermission('workspace:read')
      ? 'vk.project.v1.' + key + '.inbox.' + activeWorkspace.createdAt
      : null;
  const operational =
    hasPermission('agent:read') && hasPermission('task:read') && hasPermission('settings:read');
  const boundary = JSON.stringify([
    scope,
    key,
    activeMembership?.role,
    authContext?.deviceSessionId,
    operational,
  ]);
  const original = useRef(boundary);
  const live = useRef(false);
  const [missing, setMissing] = useState(false);
  useLayoutEffect(() => {
    live.current = original.current === boundary;
    if (!live.current) close();
    return () => {
      live.current = false;
    };
  }, [boundary, close]);
  if (original.current !== boundary) return null;
  function visit(id: string, target?: Parameters<typeof navigateToTask>[1]) {
    if (!live.current) return;
    close();
    navigateToTask(id, target);
  }
  return (
    <Drawer
      opened
      onClose={close}
      position={mobile ? 'bottom' : 'right'}
      size={mobile ? '92%' : 'md'}
      title="Notifications"
    >
      {scope && <TeamItems scope={scope} open={visit} />}
      {!scope && !operational && (
        <Text>Personal notifications require an active workspace membership.</Text>
      )}
      {missing && <Text role="alert">Task no longer available. Refresh the inbox.</Text>}
      {operational && (
        <NeedsAttentionQueue
          period="7d"
          onOpenTask={async (id, target) => {
            try {
              const hits = await api.tasks.quickFind(id);
              if (hits.some((t) => t.id === id)) {
                visit(id, target);
                return;
              }
            } catch {
              /* No navigation after loss of access. */
            }
            if (live.current) setMissing(true);
          }}
          onOpenWorkflows={() => {
            close();
            setView('workflows');
          }}
        />
      )}
    </Drawer>
  );
}
