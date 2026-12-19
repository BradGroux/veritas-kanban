import { ConnectorPreview } from './ConnectorPreview';
import { Button, Group, Text } from '@mantine/core';
import { useState } from 'react';
import { useWebSocketStatus } from '@/contexts/WebSocketContext';
import { useSystemHealth } from '@/hooks/useSystemHealth';

function ConnectionDetails() {
  const { connectionState, reconnectAttempt, reconnect } = useWebSocketStatus();
  const { data, isError, isFetching, refetch } = useSystemHealth();
  return (
    <Group my="sm">
      <Text size="sm" role="status">
        Live updates: {connectionState}
        {reconnectAttempt > 0 ? ' (attempt ' + reconnectAttempt + ')' : ''}. System health:{' '}
        {isError ? 'unavailable' : (data?.status ?? 'checking')}.
      </Text>
      <Button variant="light" loading={isFetching} onClick={() => void refetch()}>
        Check health
      </Button>
      {connectionState === 'disconnected' && reconnect && (
        <Button variant="light" onClick={reconnect}>
          Reconnect
        </Button>
      )}
    </Group>
  );
}

export function ConnectionDiagnostics({ openTask }: { openTask?: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  return (
    <details
      id="general-diagnostics"
      className="mb-4 rounded-md border border-border p-3"
      onToggle={(e) => setOpen(e.currentTarget.open)}
    >
      <summary className="cursor-pointer text-sm font-medium">Connection diagnostics</summary>
      {open && <ConnectionDetails />}
      {open && openTask && <ConnectorPreview openTask={openTask} />}
    </details>
  );
}
