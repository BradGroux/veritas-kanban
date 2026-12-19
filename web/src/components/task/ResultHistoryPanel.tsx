import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button, Text, Stack } from '@mantine/core';
import type { ProofItem, ResultHistory, Task } from '@veritas-kanban/shared';
import { useIdentity } from '@/hooks/useIdentity';
import { apiFetch, apiResponse, API_BASE } from '@/lib/api/helpers';

export function useResultHistory(task: Task) {
  const { authContext, activeWorkspaceId, activeMembership, hasPermission, error, isLoading } =
    useIdentity();
  const scope = JSON.stringify([
    activeWorkspaceId,
    authContext?.userId,
    authContext?.deviceSessionId,
    authContext?.role,
    activeMembership?.role,
    hasPermission('work_product:read'),
  ]);
  const allowed =
    !isLoading &&
    !error &&
    hasPermission('task:read') &&
    (!activeMembership || (activeMembership.status === 'active' && !activeMembership.disabledAt)) &&
    (!activeWorkspaceId ||
      !authContext?.workspaceId ||
      activeWorkspaceId === authContext.workspaceId);
  const query = useQuery({
    queryKey: ['result-history', task.id, task.revision, scope],
    enabled: allowed,
    queryFn: ({ signal }) =>
      apiFetch<ResultHistory>('/api/tasks/' + encodeURIComponent(task.id) + '/result-history', {
        signal,
        cache: 'no-store',
      }),
    retry: false,
    gcTime: 0,
    refetchOnReconnect: 'always',
    refetchInterval: 60000,
  });
  const data =
    allowed && !query.isError && !query.isPaused && query.data?.taskId === task.id
      ? query.data
      : undefined;
  return { data, query, scope };
}

function Download({
  item,
  taskId,
  refresh,
}: {
  item: ProofItem;
  taskId: string;
  refresh: () => void;
}) {
  const [state, setState] = useState<'idle' | 'busy' | 'failed'>('idle');
  const active = useRef<AbortController | null>(null);
  useLayoutEffect(() => () => active.current?.abort(), []);
  const file = item.download;
  if (!file) return null;
  async function save() {
    if (!file) return;
    const controller = new AbortController();
    active.current = controller;
    setState('busy');
    try {
      const url =
        'productId' in file
          ? '/work-products/' +
            encodeURIComponent(file.productId) +
            '/artifact/download?version=' +
            file.version
          : '/tasks/' +
            encodeURIComponent(taskId) +
            '/attachments/' +
            encodeURIComponent(file.attachmentId) +
            '/download';
      const response = await apiResponse(API_BASE + url, {
        signal: controller.signal,
        cache: 'no-store',
      });
      const blob = await response.blob();
      if (controller.signal.aborted) return;
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = item.title.replace(/ · v\d+$/, '');
      a.click();
      window.setTimeout(() => URL.revokeObjectURL(a.href), 1000);
      setState('idle');
    } catch {
      if (!controller.signal.aborted) {
        setState('failed');
        refresh();
      }
    }
  }
  return state === 'failed' ? (
    <Text role="alert" size="sm">
      File unavailable or access changed.
    </Text>
  ) : (
    <Button size="xs" variant="light" loading={state === 'busy'} onClick={() => void save()}>
      Download {item.title}
    </Button>
  );
}

export function ResultHistoryPanel({
  task,
  children,
  selected,
  select,
}: {
  task: Task;
  children?: ReactNode;
  selected: string | null;
  select: (id: string | null) => void;
}) {
  const { data, scope, query } = useResultHistory(task);
  const { hasPermission } = useIdentity();
  if (query.isLoading) return <Text role="status">Loading results…</Text>;
  if (!data)
    return (
      <Text role="alert">
        Results unavailable.{' '}
        <button onClick={() => void query.refetch()}>Check access again</button>
      </Text>
    );
  const index = new Map(data.attempts.map((a, i) => [a.id, data.attempts.length - i]));
  const rows = data.items.filter((item) => selected === null || item.attemptId === selected);
  return (
    <Stack key={scope} gap="sm">
      <h3 className="font-semibold">Evidence history</h3>
      <Text size="sm">{data.objective}</Text>
      <label>
        Show{' '}
        <select
          className="rounded border bg-background p-2"
          value={selected ?? ''}
          onChange={(e) => select(e.target.value || null)}
        >
          <option value="">All attempts and task records</option>
          {selected && !index.has(selected) && (
            <option value={selected}>Unavailable attempt</option>
          )}
          {data.attempts.map((a) => (
            <option key={a.id} value={a.id}>
              Attempt {index.get(a.id)} · {a.agent}
              {a.current ? ' (current)' : ''}
            </option>
          ))}
        </select>
      </label>
      <Text size="xs" c="dimmed">
        Recorded means saved without independent verification. Task records do not verify an agent
        run.
      </Text>
      {data.files !== 'available' && (
        <Text size="sm">
          {data.files === 'restricted'
            ? 'Work product access required.'
            : 'Artifact history unavailable.'}
        </Text>
      )}
      {!rows.length && <Text>No evidence recorded for this selection.</Text>}
      <ol className="divide-y" aria-label="Evidence history">
        {rows.map((item, i) => (
          <li
            className="py-3 break-words"
            key={JSON.stringify([item.kind, item.attemptId, item.at, item.download, i])}
          >
            <div className="flex flex-wrap items-baseline justify-between gap-1">
              <strong>{item.title}</strong>
              <span className="rounded bg-muted px-2 py-1 text-xs font-semibold">{item.state}</span>
            </div>
            <Text size="xs" c="dimmed">
              {item.attemptId
                ? 'Attempt ' + (index.get(item.attemptId) ?? 'unavailable')
                : 'Task record'}{' '}
              · {item.source} · {item.actor} ·{' '}
              {item.at ? new Date(item.at).toLocaleString() : 'Time not recorded'}
            </Text>
            {item.note && <Text size="sm">{item.note}</Text>}
            {item.commit && (
              <details>
                <summary>Commit details</summary>
                <code>{item.commit}</code>
              </details>
            )}
            <Download taskId={task.id} item={item} refresh={() => void query.refetch()} />
          </li>
        ))}
      </ol>
      {hasPermission('report:read') && !selected && (
        <details>
          <summary className="cursor-pointer">More task activity</summary>
          {children}
        </details>
      )}
    </Stack>
  );
}
