import { useState } from 'react';
import { Button, Group, Text, Checkbox } from '@mantine/core';
import { useQuery } from '@tanstack/react-query';
import { z } from 'zod';
import type { BoardTask } from '@veritas-kanban/shared';
import { apiFetch } from '@/lib/api/helpers';
import { useWebSocketStatus } from '@/contexts/WebSocketContext';

const reasons = {
  mention: 'Mention',
  comment: 'New comment',
  review: 'Review request',
  handoff: 'Assigned to you',
};
type Item = { sequence: number; taskId: string; kind: keyof typeof reasons; changedAt: string };
const prefs = z.object({
  read: z.array(z.number()),
  muted: z.array(z.string()),
  comments: z.boolean(),
});
type Preferences = z.infer<typeof prefs>;
function read(key: string): Preferences {
  try {
    return prefs.parse(JSON.parse(localStorage.getItem(key) ?? 'null'));
  } catch {
    return { read: [], muted: [], comments: true };
  }
}
export function PersonalInbox({
  scope,
  tasks,
  open,
}: {
  scope: string;
  tasks: BoardTask[];
  open: (id: string) => void;
}) {
  const { isConnected } = useWebSocketStatus();
  const [options, setOptions] = useState(() => read(scope));
  const [temporary, setTemporary] = useState(false);
  const [missing, setMissing] = useState(false);
  const query = useQuery({
    queryKey: ['tasks', 'personal-inbox', scope],
    queryFn: ({ signal }) =>
      apiFetch<{ items: Item[] | null }>('/api/changes/inbox', { cache: 'no-store', signal }),
    staleTime: 0,
    gcTime: 0,
    retry: false,
    refetchOnMount: 'always',
    refetchOnReconnect: 'always',
    refetchInterval: isConnected ? 30000 : 10000,
  });
  function save(patch: Partial<Preferences>) {
    const next = { ...options, ...patch };
    setOptions(next);
    try {
      localStorage.setItem(scope, JSON.stringify(next));
      setTemporary(false);
    } catch {
      setTemporary(true);
    }
  }
  if (query.isError || query.isPaused)
    return (
      <Text role="alert">
        Inbox unavailable.{' '}
        <button className="underline" onClick={() => void query.refetch()}>
          Retry
        </button>
      </Text>
    );
  if (!query.data?.items) return null;
  const available = new Map(tasks.map((task) => [task.id, task.title]));
  const rows = query.data.items.filter(
    (item) =>
      available.has(item.taskId) &&
      !options.muted.includes(item.taskId) &&
      (options.comments || item.kind !== 'comment')
  );
  const unread = rows.filter((item) => !options.read.includes(item.sequence));
  function mark(item: Item) {
    save({
      read: options.read.includes(item.sequence)
        ? options.read.filter((n) => n !== item.sequence)
        : [...options.read, item.sequence].slice(-500),
    });
  }
  async function visit(item: Item) {
    const check = await query.refetch();
    if (
      check.isError ||
      !check.data?.items?.some(
        (row) => row.sequence === item.sequence && row.taskId === item.taskId
      )
    ) {
      setMissing(true);
      return;
    }
    if (!options.read.includes(item.sequence)) mark(item);
    open(item.taskId);
  }
  if (!rows.length && !options.muted.length && options.comments) return null;
  return (
    <details className="mb-4 rounded-lg border border-border bg-card p-3">
      <summary className="cursor-pointer text-sm font-semibold">
        Personal inbox · {unread.length} unread
      </summary>
      <Text size="xs" c="dimmed" my="xs">
        Read status and mutes apply on this device. Muting hides the entire conversation, including
        mentions.
      </Text>
      {temporary && <Text role="alert">Changes will last until you leave Home.</Text>}
      {missing && <Text role="status">This item is no longer available.</Text>}
      <Checkbox
        label="Include comments on tasks I follow"
        checked={options.comments}
        onChange={(e) => save({ comments: e.currentTarget.checked })}
      />
      {options.muted
        .filter((id) => available.has(id))
        .map((id) => (
          <Button
            key={id}
            variant="subtle"
            size="xs"
            onClick={() => save({ muted: options.muted.filter((t) => t !== id) })}
          >
            Unmute {available.get(id)}
          </Button>
        ))}
      <ul className="max-h-80 divide-y divide-border overflow-auto">
        {rows.map((item) => {
          const seen = options.read.includes(item.sequence);
          return (
            <li
              key={item.sequence}
              className="flex flex-wrap items-center justify-between gap-2 py-2"
            >
              <button
                type="button"
                className={'min-w-0 break-words text-left text-sm ' + (seen ? '' : 'font-semibold')}
                onClick={() => void visit(item)}
              >
                {reasons[item.kind]} · {available.get(item.taskId)}
                <time
                  className="block text-xs font-normal text-muted-foreground"
                  dateTime={item.changedAt}
                >
                  {new Date(item.changedAt).toLocaleString()}
                </time>
              </button>
              <Group gap={4}>
                <Button variant="subtle" size="xs" onClick={() => mark(item)}>
                  {seen ? 'Mark unread' : 'Mark read'}
                </Button>
                <Button
                  variant="subtle"
                  size="xs"
                  onClick={() => save({ muted: [...options.muted, item.taskId] })}
                >
                  Mute task
                </Button>
              </Group>
            </li>
          );
        })}
      </ul>
    </details>
  );
}
