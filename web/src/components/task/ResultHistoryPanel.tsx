import { reviewLink } from './HumanReview';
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

// The server orders attempts newest first and marks obsolete requirements stale.
function repeatedChecks(data: ResultHistory) {
  const byAttempt = new Map<string, ProofItem[]>();
  for (const item of data.items) {
    if (item.kind !== 'check' || !item.attemptId || !item.checkId) continue;
    const group = byAttempt.get(item.attemptId) ?? [];
    group.push(item);
    byAttempt.set(item.attemptId, group);
  }
  const resolved = new Set<string>();
  const failures = new Map<string, { title: string; ids: Set<string> }>();
  for (const { id } of data.attempts) {
    for (const item of byAttempt.get(id) ?? []) {
      const key = JSON.stringify([item.checkId, item.title]);
      if (item.state === 'verified') resolved.add(key);
      if (item.state !== 'failed' || resolved.has(key)) continue;
      const group = failures.get(key) ?? { title: item.title, ids: new Set<string>() };
      group.ids.add(id);
      failures.set(key, group);
    }
  }
  return [...failures].filter(([, group]) => group.ids.size > 1);
}

export function ResultHistoryPanel({
  task,
  children,
  reviewRevision,
  openHistory,
  selected,
  select,
}: {
  task: Task;
  children?: ReactNode;
  reviewRevision?: number;
  openHistory: (id: string) => void;
  selected: string | null;
  select: (id: string | null) => void;
}) {
  const { data, scope, query } = useResultHistory(task);
  const { hasPermission } = useIdentity();
  const [decisionsOnly, setDecisionsOnly] = useState(false);
  const focused = useRef<number | undefined>(undefined);
  useLayoutEffect(() => {
    if (!data || reviewRevision === undefined || focused.current === reviewRevision) return;
    const row = document.getElementById('review-' + reviewRevision);
    if (row) {
      row.focus();
      focused.current = reviewRevision;
    }
  }, [data, reviewRevision]);
  if (query.isLoading) return <Text role="status">Loading results…</Text>;
  if (!data)
    return (
      <Text role="alert">
        Results unavailable.{' '}
        <button onClick={() => void query.refetch()}>Check access again</button>
      </Text>
    );
  const index = new Map(data.attempts.map((a, i) => [a.id, data.attempts.length - i]));
  const rows = data.items.filter(
    (item) =>
      (!decisionsOnly || item.kind === 'review') &&
      (selected === null || item.attemptId === selected)
  );
  return (
    <Stack key={scope} gap="sm">
      <h3 className="font-semibold">Evidence history</h3>
      <Text size="sm">{data.objective}</Text>
      {reviewRevision !== undefined &&
        !data.items.some((item) => item.review?.revision === reviewRevision) && (
          <Text role="alert">Review unavailable.</Text>
        )}
      {data.items.some((item) => item.review) && (
        <label>
          <input
            type="checkbox"
            checked={decisionsOnly}
            onChange={(e) => setDecisionsOnly(e.target.checked)}
          />{' '}
          Decisions only
        </label>
      )}
      {!decisionsOnly &&
        !selected &&
        repeatedChecks(data).map(([key, { title, ids }]) => (
          <section key={key} className="rounded border p-3" aria-label="Repeated check failure">
            <Text fw={600}>
              {title} failed on {ids.size} attempts.
            </Text>
            <Text size="sm">
              Compare the failures in History and fix the cause before trying again.
            </Text>
            {hasPermission('report:read') ? (
              [...ids].map((id) => (
                <Button key={id} size="xs" variant="subtle" onClick={() => openHistory(id)}>
                  Attempt {index.get(id)} in History
                </Button>
              ))
            ) : (
              <Text size="xs">History access required.</Text>
            )}
          </section>
        ))}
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
            id={item.review ? 'review-' + item.review.revision : undefined}
            tabIndex={item.review ? -1 : undefined}
            className="py-3 break-words focus:bg-muted"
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
            {item.review ? (
              <div className="space-y-1 text-sm">
                <p>{item.note?.trim() || 'No rationale recorded.'}</p>
                <p>Alternatives considered · {item.review.alternatives || 'None recorded'}</p>
                <a className="underline" href={reviewLink(task.id, item.review.revision)}>
                  Decision on revision {item.review.revision}
                </a>
                {item.review.supersedes !== undefined && (
                  <>
                    {' '}
                    ·{' '}
                    <a className="underline" href={reviewLink(task.id, item.review.supersedes)}>
                      Replaces revision {item.review.supersedes}
                    </a>
                  </>
                )}
                {data.items.some(
                  (x) =>
                    x.attemptId === item.attemptId && x.kind !== 'review' && x.kind !== 'approval'
                ) ? (
                  <Button
                    size="xs"
                    variant="subtle"
                    onClick={() => {
                      setDecisionsOnly(false);
                      select(item.attemptId);
                    }}
                  >
                    {item.attemptId ? 'Show attempt evidence' : 'Show all task records'}
                  </Button>
                ) : (
                  <p>No linked evidence available.</p>
                )}
              </div>
            ) : (
              item.note && <Text size="sm">{item.note}</Text>
            )}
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
