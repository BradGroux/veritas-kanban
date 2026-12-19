import { Button, Group, Stack, Text, TextInput } from '@mantine/core';
import { useEffect, useRef, useState } from 'react';
import { useNetworkStatus } from '@/hooks/useNetworkStatus';
import { apiFetch } from '@/lib/api/helpers';
import { api } from '@/lib/api';

interface Revision {
  sequence: number;
  taskId: string;
  revision: number;
  actor: string;
  operation: string;
  changedAt: string;
}
interface Page {
  version: 1;
  workspaceId: string;
  events: Revision[];
  hasMore: boolean;
  nextCursor: string;
}
const errors: Record<number, string> = {
  400: 'Invalid position. Paste a cursor from this workspace or enter start.',
  401: 'Access lost. Sign in again and check workspace access.',
  403: 'Access lost. Check workspace membership before resuming.',
  409: 'Ordered changes require SQLite. File storage supports timestamp polling.',
  410: 'Position expired. Reconcile the active task list before starting from latest.',
};
export function ConnectorPreview({ openTask }: { openTask: (id: string) => void }) {
  const { isOnline } = useNetworkStatus();
  const [position, setPosition] = useState('start');
  const checkpoint = useRef('start');
  const [running, setRunning] = useState(false);
  const [rows, setRows] = useState<Revision[]>([]);
  const [status, setStatus] = useState('Paused');
  const [missing, setMissing] = useState('');
  const request = useRef<AbortController | null>(null);
  function stop(message: string) {
    request.current?.abort();
    setRunning(false);
    setRows([]);
    setMissing('');
    setStatus(message);
  }
  useEffect(() => {
    if (!running) return;
    if (!isOnline) {
      stop('Disconnected. Resume when online.');
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    let timer: number | undefined;
    async function poll() {
      try {
        const page = await apiFetch<Page>(
          '/api/changes?cursor=' + encodeURIComponent(checkpoint.current) + '&limit=50',
          { cache: 'no-store', signal }
        );
        if (signal.aborted) return;
        if (
          page.version !== 1 ||
          !page.nextCursor ||
          !Array.isArray(page.events) ||
          (page.hasMore && page.nextCursor === checkpoint.current)
        )
          throw Error();
        checkpoint.current = page.nextCursor;
        setPosition(page.nextCursor);
        setRows((previous) => {
          const last = previous.at(-1)?.sequence ?? 0;
          return [...previous, ...page.events.filter((item) => item.sequence > last)].slice(-100);
        });
        setStatus(page.hasMore ? 'Catching up' : 'Connected');
        timer = window.setTimeout(() => void poll(), page.hasMore ? 100 : 5000);
      } catch (err) {
        if (!signal.aborted)
          stop(
            errors[Number((err as { status?: number }).status)] ??
              'Disconnected. Resume from the last position.'
          );
      }
    }
    void poll();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [running, isOnline]);
  async function visit(id: string) {
    const signal = request.current?.signal;
    if (!signal || signal.aborted) return;
    try {
      const hits = await api.tasks.quickFind(id, signal);
      if (signal.aborted) return;
      if (hits.some((hit) => hit.id === id)) openTask(id);
      else setMissing('Task no longer available.');
    } catch (err) {
      if (!signal.aborted)
        stop(
          errors[Number((err as { status?: number }).status)] ??
            'Disconnected. Check access and resume.'
        );
    }
  }
  return (
    <Stack gap="xs" mt="sm">
      <Text fw={600} size="sm">
        Connector preview
      </Text>
      <Text size="sm">
        Read the last 100 events seen here. Start replays available revisions. Latest waits for new
        changes. Pausing clears the rows and keeps your position until you close diagnostics.
      </Text>
      <TextInput
        label="Last-seen position"
        value={position}
        readOnly={running}
        maxLength={180}
        onChange={(e) => {
          setPosition(e.currentTarget.value);
          setStatus('Paused');
        }}
      />
      <Group>
        {running ? (
          <Button onClick={() => stop('Paused')}>Pause feed</Button>
        ) : (
          <Button
            disabled={!isOnline || !position.trim()}
            onClick={() => {
              if (!/^(start|latest|v1[.]local[.][A-Za-z0-9_-]+[.][0-9]+)$/.test(position.trim())) {
                setStatus(errors[400]);
                return;
              }
              checkpoint.current = position.trim();
              setStatus('Connecting');
              setRunning(true);
            }}
          >
            Resume feed
          </Button>
        )}
        {!running && (
          <Button
            variant="subtle"
            onClick={() => {
              setPosition('latest');
              setStatus('Paused');
            }}
          >
            Use latest position
          </Button>
        )}
        <Text role="status" size="sm">
          {!isOnline ? 'Disconnected · offline' : status}
        </Text>
      </Group>
      {missing && <Text role="alert">{missing}</Text>}
      {running && isOnline && (
        <ol aria-label="Connector events" className="max-h-64 overflow-auto divide-y divide-border">
          {rows.map((row) => (
            <li key={row.sequence} className="break-words py-2 text-sm">
              #{row.sequence} · {row.operation} ·{' '}
              <button type="button" className="underline" onClick={() => void visit(row.taskId)}>
                {row.taskId}
              </button>{' '}
              · revision {row.revision} · {row.actor} ·{' '}
              <time dateTime={row.changedAt}>{row.changedAt}</time>
            </li>
          ))}
        </ol>
      )}
    </Stack>
  );
}
