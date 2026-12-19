import { useState, useRef, useEffect } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import { Button, Group, Stack, Text } from '@mantine/core';
import type { Task, TaskFieldChange, TaskRevisionEntry } from '@veritas-kanban/shared';
import { useIdentity } from '@/hooks/useIdentity';
import { useUpdateTask } from '@/hooks/useTasks';
import { api } from '@/lib/api';

const labels = {
  title: 'Title',
  description: 'Description',
  priority: 'Priority',
  dueDate: 'Due date',
};
type Field = keyof typeof labels;
type Preview = { field: Field; value: string | null; revision: number; entry: TaskRevisionEntry };

function candidate(
  change: TaskFieldChange
): change is Exclude<TaskFieldChange, { redacted: true }> & { field: Field } {
  return (
    !change.redacted &&
    Object.hasOwn(labels, change.field) &&
    (change.before !== null || change.field === 'dueDate')
  );
}

function valueText(value: string | null | undefined) {
  return value || 'Empty';
}

export function TaskEdits({
  task,
  readOnly,
  pending,
}: {
  task: Task;
  readOnly: boolean;
  pending: boolean;
}) {
  const { hasPermission, activeWorkspace, profile, error } = useIdentity();
  const canRead = !error && hasPermission('task:read');
  const canWrite = canRead && !readOnly && hasPermission('task:write');
  const revision = task.revision ?? 1;
  const history = useInfiniteQuery({
    queryKey: [
      'tasks',
      task.id,
      'history',
      activeWorkspace?.createdAt,
      profile?.user.id,
      canWrite,
      revision,
    ],
    initialPageParam: null as number | null,
    queryFn: ({ pageParam, signal }) => api.tasks.history(task.id, pageParam, signal),
    getNextPageParam: (page) => page.nextBefore,
    enabled: canRead,
    gcTime: 0,
    retry: false,
  });
  const update = useUpdateTask(task.id);
  const [preview, setPreview] = useState<Preview | null>(null);
  const review = useRef<HTMLElement>(null);
  useEffect(() => {
    if (preview) review.current?.focus();
  }, [preview]);
  const first = history.data?.pages[0];
  if (!canRead) return <Text>Task history is unavailable.</Text>;
  if (history.isError)
    return (
      <Button variant="light" onClick={() => void history.refetch()}>
        Retry task history
      </Button>
    );
  if (!first) return <Text role="status">Loading edits…</Text>;
  if (first.storage === 'file')
    return (
      <Text>
        File storage keeps the current revision. Earlier values are available only with SQLite
        history.
      </Text>
    );
  const stale = first.currentRevision !== revision || (preview && preview.revision !== revision);
  function restore() {
    if (!preview || stale || pending || !canWrite || update.isPending) return;
    update.mutate(
      {
        id: task.id,
        input: { [preview.field]: preview.value, expectedRevision: preview.revision },
      },
      { onSuccess: () => setPreview(null) }
    );
  }
  return (
    <Stack gap="md">
      {pending && <Text role="status">Finish your pending edits before restoring a field.</Text>}
      {update.isSuccess && !preview && <Text role="status">Field restored as a new revision.</Text>}
      {canWrite && preview && (
        <section
          ref={review}
          tabIndex={-1}
          aria-label="Review restoration"
          className="rounded-lg border p-3"
        >
          <Stack gap="xs">
            <Text fw={600}>Restore {labels[preview.field].toLowerCase()}?</Text>
            <Text size="sm">
              Before revision {preview.entry.revision} · {preview.entry.actor} ·{' '}
              {new Date(preview.entry.changedAt).toLocaleString()}
            </Text>
            <div className="grid gap-2 sm:grid-cols-2">
              {['Current', 'Proposed'].map((label, i) => (
                <div key={label} className="min-w-0">
                  <Text fw={600} size="sm">
                    {label}
                  </Text>
                  <p className="max-h-40 overflow-auto whitespace-pre-wrap [overflow-wrap:anywhere]">
                    {valueText(i ? preview.value : task[preview.field])}
                  </p>
                </div>
              ))}
            </div>
            {stale ? (
              <Text role="alert">This task changed. Cancel and review the latest version.</Text>
            ) : (
              update.isError && (
                <Text role="alert">
                  Could not confirm the restore. Check the latest version before retrying.
                </Text>
              )
            )}
            <Group>
              <Button
                variant="default"
                disabled={update.isPending}
                onClick={() => {
                  setPreview(null);
                  update.reset();
                }}
              >
                Cancel
              </Button>
              <Button loading={update.isPending} disabled={!!stale || pending} onClick={restore}>
                Confirm restore
              </Button>
            </Group>
          </Stack>
        </section>
      )}
      {!first.entries.length && <Text>No edits recorded yet.</Text>}
      {history.data?.pages
        .flatMap((page) => page.entries)
        .map((entry) => (
          <section key={entry.revision} className="border-b pb-3">
            <Text fw={600}>
              {entry.operation === 'create' ? 'Created' : 'Edited'} · Revision {entry.revision}
            </Text>
            <Text size="sm" c="dimmed">
              {entry.actor !== 'hidden' && entry.actor + ' · '}
              {new Date(entry.changedAt).toLocaleString()}
            </Text>
            {entry.fields.map((change) => {
              const eligible = entry.operation === 'update' && candidate(change);
              return (
                <Group key={change.field} justify="space-between" mt="xs">
                  <Text size="sm">{eligible ? labels[change.field] : change.field}</Text>
                  {canWrite && eligible && change.before !== (task[change.field] ?? null) && (
                    <Button
                      variant="subtle"
                      size="xs"
                      disabled={pending || !!preview || !!stale}
                      onClick={() => {
                        update.reset();
                        setPreview({ entry, field: change.field, value: change.before, revision });
                      }}
                    >
                      Review {labels[change.field].toLowerCase()}
                    </Button>
                  )}
                </Group>
              );
            })}
          </section>
        ))}
      {history.hasNextPage && (
        <Button
          variant="light"
          loading={history.isFetchingNextPage}
          onClick={() => void history.fetchNextPage()}
        >
          Older edits
        </Button>
      )}
    </Stack>
  );
}
