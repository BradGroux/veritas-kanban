import { UiSurface } from '@/components/ui/UiVocabulary';
import { useEffect, useState, useLayoutEffect, useRef } from 'react';
import { Activity as ActivityIcon, Zap, Coffee } from 'lucide-react';
import { useView } from '@/contexts/ViewContext';
import { Badge, Button, Group, SimpleGrid, Stack, Text, ThemeIcon, Select } from '@mantine/core';
import { useDailySummary, formatDurationMs } from '@/hooks/useStatusHistory';
import { PrimaryPageShell } from '@/components/layout/PrimaryPageShell';
import { useWebSocketStatus } from '@/contexts/WebSocketContext';
import { useIdentity } from '@/hooks/useIdentity';
import { useInfiniteQuery } from '@tanstack/react-query';
import { apiFetch } from '@/lib/api/helpers';
import { api } from '@/lib/api';

// ─── Daily Summary ───────────────────────────────────────────────────────────

function DailySummaryPanel() {
  const { data: summary, isLoading } = useDailySummary();

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-16">
        <span className="text-muted-foreground">Loading daily summary…</span>
      </div>
    );
  }

  if (!summary) {
    return (
      <div className="text-center py-16">
        <Coffee className="h-12 w-12 text-muted-foreground/30 mx-auto mb-3" />
        <p className="text-lg font-medium text-muted-foreground">No data for today</p>
      </div>
    );
  }

  const total = summary.activeMs + summary.idleMs + summary.errorMs;
  const activePercent = total > 0 ? Math.round((summary.activeMs / total) * 100) : 0;

  return (
    <Stack gap="lg">
      {/* Summary Cards */}
      <SimpleGrid cols={{ base: 1, sm: 3 }} spacing="md">
        <UiSurface p="md">
          <Group gap="xs" mb="xs">
            <ThemeIcon variant="transparent" color="green">
              <Zap className="h-5 w-5" />
            </ThemeIcon>
            <Text size="sm" c="dimmed">
              Active Time
            </Text>
          </Group>
          <Text size="xl" fw={700} c="green">
            {formatDurationMs(summary.activeMs)}
          </Text>
        </UiSurface>
        <UiSurface p="md">
          <Group gap="xs" mb="xs">
            <ThemeIcon variant="transparent" color="gray">
              <Coffee className="h-5 w-5" />
            </ThemeIcon>
            <Text size="sm" c="dimmed">
              Idle Time
            </Text>
          </Group>
          <Text size="xl" fw={700} c="dimmed">
            {formatDurationMs(summary.idleMs)}
          </Text>
        </UiSurface>
        <UiSurface p="md">
          <Group gap="xs" mb="xs">
            <ThemeIcon variant="transparent" color="violet">
              <ActivityIcon className="h-5 w-5" />
            </ThemeIcon>
            <Text size="sm" c="dimmed">
              Utilization
            </Text>
          </Group>
          <Text size="xl" fw={700}>
            {activePercent}%
          </Text>
        </UiSurface>
      </SimpleGrid>

      {/* Progress bar */}
      {total > 0 && (
        <div className="h-3 rounded-full overflow-hidden flex bg-muted">
          <div className="bg-green-500" style={{ width: `${(summary.activeMs / total) * 100}%` }} />
          <div className="bg-gray-400" style={{ width: `${(summary.idleMs / total) * 100}%` }} />
          {summary.errorMs > 0 && (
            <div className="bg-red-500" style={{ width: `${(summary.errorMs / total) * 100}%` }} />
          )}
        </div>
      )}
    </Stack>
  );
}

type Person = { id: string; kind: 'Human' | 'Agent' | 'System'; name: string };
type Page = {
  actors: Person[];
  items: {
    id: string;
    timestamp: string;
    actor: Person;
    summary: string;
    taskId?: string;
    title?: string;
    durationMs?: number;
  }[];
  next: string | null;
  reset?: boolean;
};

function ActivityTimeline({
  scope,
  onTaskClick,
}: {
  scope: string;
  onTaskClick?: ActivityFeedProps['onTaskClick'];
}) {
  const [filter, setFilter] = useState<string>(() =>
    history.state?.activity?.scope === scope ? history.state.activity.filter : 'all'
  );
  const [generation, restart] = useState(0);
  const [missing, setMissing] = useState(false);
  const { isConnected } = useWebSocketStatus();
  const live = useRef(false);
  useLayoutEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const query = useInfiniteQuery({
    queryKey: ['activity-feed', 'timeline', scope, filter, generation],
    initialPageParam: '',
    queryFn: ({ pageParam, signal }) => {
      const params = new URLSearchParams();
      if (filter !== 'all') params.set('actor', filter);
      if (pageParam) params.set('before', pageParam);
      return apiFetch<Page>('/api/activity/timeline?' + params, { signal, cache: 'no-store' });
    },
    getNextPageParam: (page) => page.next ?? undefined,
    retry: false,
    gcTime: 0,
    staleTime: 0,
    refetchOnMount: 'always',
    refetchOnReconnect: 'always',
    refetchInterval: isConnected ? 120000 : 30000,
  });
  const previous = useRef(isConnected);
  useEffect(() => {
    if (isConnected && !previous.current) restart((n) => n + 1);
    previous.current = isConnected;
  }, [isConnected]);
  const pages = query.data?.pages ?? [];
  const actors = pages[0]?.actors ?? [];
  const options = [
    { value: 'all', label: 'Everyone' },
    ...['Human', 'Agent', 'System'].map((value) => ({ value, label: value + ' activity' })),
    ...actors.map((a) => ({ value: a.id, label: a.name + ' · ' + a.id.slice(0, 6) })),
  ];
  if (!options.some((o) => o.value === filter))
    options.push({ value: filter, label: 'Unavailable actor' });
  const rows = [...new Map(pages.flatMap((p) => p.items).map((e) => [e.id, e])).values()];
  async function visit(id: string) {
    try {
      const hits = await api.tasks.quickFind(id);
      if (!live.current) return;
      if (hits.some((t) => t.id === id)) {
        onTaskClick?.(id);
        return;
      }
    } catch {
      /* Navigation requires live task access. */
    }
    if (live.current) {
      setMissing(true);
      restart((n) => n + 1);
    }
  }
  if (query.isError || query.isPaused || pages.some((p) => p.reset))
    return (
      <Text role="alert">
        Activity changed or is unavailable.{' '}
        <button
          className="underline"
          onClick={() => {
            setFilter('all');
            restart((n) => n + 1);
          }}
        >
          Reload activity
        </button>
      </Text>
    );
  return (
    <section aria-label="Workspace activity">
      <Select
        label="Filter by actor"
        searchable
        allowDeselect={false}
        value={filter}
        data={options}
        onChange={(value) => {
          const next = value ?? 'all';
          setFilter(next);
          setMissing(false);
          history.replaceState({ ...history.state, activity: { scope, filter: next } }, '');
        }}
      />
      {missing && <Text role="status">Task no longer available.</Text>}
      {query.isLoading ? (
        <Text role="status">Loading activity…</Text>
      ) : !rows.length ? (
        <Text>No matching activity.</Text>
      ) : null}
      <ol className="divide-y divide-border">
        {rows.map((entry) => (
          <li className="flex flex-wrap items-start gap-2 py-3" key={entry.id}>
            <Badge
              variant="light"
              color={
                entry.actor.kind === 'Agent'
                  ? 'violet'
                  : entry.actor.kind === 'Human'
                    ? 'teal'
                    : 'gray'
              }
            >
              {entry.actor.kind}
            </Badge>
            <div className="min-w-0 flex-1 break-words text-sm">
              <strong>{entry.actor.name}</strong> · {entry.summary}
              {entry.durationMs !== undefined && ' · ' + formatDurationMs(entry.durationMs)}
              {entry.taskId && (
                <button
                  type="button"
                  className="block max-w-full break-all text-left underline"
                  onClick={() => void visit(entry.taskId!)}
                >
                  {entry.title}
                </button>
              )}
            </div>
            <time className="text-xs text-muted-foreground" dateTime={entry.timestamp}>
              {new Date(entry.timestamp).toLocaleString()}
            </time>
          </li>
        ))}
      </ol>
      {query.hasNextPage && (
        <Button
          variant="light"
          loading={query.isFetchingNextPage}
          onClick={() => void query.fetchNextPage()}
        >
          Load older activity
        </Button>
      )}
    </section>
  );
}

// ─── Main Component ──────────────────────────────────────────────────────────

interface ActivityFeedProps {
  onBack: () => void;
  onTaskClick?: (taskId: string) => void;
}

export function ActivityFeed({ onBack, onTaskClick }: ActivityFeedProps) {
  const { setView } = useView();
  const { authContext, activeWorkspaceId, activeMembership, hasPermission, isLoading, error } =
    useIdentity();
  const scope = JSON.stringify([
    activeWorkspaceId,
    authContext?.userId,
    authContext?.deviceSessionId,
    authContext?.role,
    activeMembership?.role,
  ]);
  if (
    isLoading ||
    error ||
    !hasPermission('task:read') ||
    !hasPermission('telemetry:read') ||
    (activeMembership && (activeMembership.status !== 'active' || activeMembership.disabledAt)) ||
    (activeWorkspaceId && authContext?.workspaceId && activeWorkspaceId !== authContext.workspaceId)
  )
    return <Text role="status">Activity needs current workspace access.</Text>;
  return (
    <PrimaryPageShell
      title="Activity"
      onBack={onBack}
      actions={
        <>
          <Button variant="light" onClick={() => setView('evidence')}>
            Evidence
          </Button>
          <Button variant="light" onClick={() => setView('decisions')}>
            Decisions
          </Button>
        </>
      }
    >
      <Stack gap="lg">
        <DailySummaryPanel />
        <ActivityTimeline key={scope} scope={scope} onTaskClick={onTaskClick} />
      </Stack>
    </PrimaryPageShell>
  );
}
