import { HomeReports } from './HomeReports';
import { PersonalInbox } from './PersonalInbox';
import { useEffect, useState } from 'react';
import { ActionIcon, Button, Group, Select, Text } from '@mantine/core';
import { Pin, PinOff } from 'lucide-react';
import type { BoardTask } from '@veritas-kanban/shared';
import { PrimaryPageShell } from '@/components/layout/PrimaryPageShell';
import { TaskDueDate, useLocalToday } from '@/components/task/TaskDueDate';
import { useProjectContext } from '@/contexts/ProjectContext';
import { useView } from '@/contexts/ViewContext';
import { useBoardSessionTasks } from '@/hooks/useTasks';
import { useIdentity } from '@/hooks/useIdentity';
import { useActivities } from '@/hooks/useActivity';
import { usePendingAgentApprovals } from '@/hooks/useAgent';
import { boardProgress } from '@/lib/board-progress';
import type { ViewComponentProps } from '@/lib/views';
import { homeReasons, ShiftHandoff } from './ShiftHandoff';

function store(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
    return true;
  } catch {
    return false;
  }
}
function read(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null');
  } catch {
    return null;
  }
}

export default function HomePage({ onBack, onTaskClick }: ViewComponentProps) {
  const project = useProjectContext();
  const { setView } = useView();
  const identity = useIdentity();
  const key = project?.preferenceKey;
  const [reportScope, setReportScope] = useState<string | undefined>(
    () => history.state?.homeReport?.scope
  );
  const reports = !!key && key === reportScope;
  const canReport =
    key && identity.hasPermission('telemetry:read') && identity.hasPermission('task:read');
  const denied =
    identity.activeMembership?.disabledAt ||
    identity.activeWorkspace?.archivedAt ||
    identity.profile?.user.disabledAt ||
    (identity.activeMembership && identity.activeMembership.status !== 'active') ||
    (identity.authContext?.workspaceId &&
      identity.activeWorkspaceId &&
      identity.authContext.workspaceId !== identity.activeWorkspaceId);
  return (
    <PrimaryPageShell
      title="Home"
      subtitle="Across your projects"
      onBack={onBack}
      actions={
        <Group gap="sm">
          {canReport && !denied && (
            <Button
              variant="light"
              aria-pressed={reports}
              onClick={() => {
                const next = !reports;
                history.replaceState(
                  { ...history.state, homeReport: next ? { scope: key } : undefined },
                  ''
                );
                setReportScope(next ? key : undefined);
              }}
            >
              {reports ? 'Back to Home' : 'Reports'}
            </Button>
          )}
          {key && (
            <Select
              aria-label="Open at startup"
              data={[
                { value: 'home', label: 'Start on Home' },
                { value: 'board', label: 'Start on last project' },
              ]}
              value={project.startup}
              allowDeselect={false}
              onChange={(v) => project.setStartup(v === 'home' ? 'home' : 'board')}
            />
          )}
          <Button variant="light" onClick={() => setView('operations')}>
            Operations digest
          </Button>
          <Button variant="subtle" onClick={() => setView('activity')}>
            Activity
          </Button>
        </Group>
      }
    >
      {identity.isLoading ? (
        <Text role="status">Checking access…</Text>
      ) : !key || denied ? (
        <Text role="alert">Home needs access to this workspace.</Text>
      ) : (
        <HomeSession
          key={JSON.stringify([
            key,
            identity.activeMembership?.role,
            identity.authContext?.role,
            identity.authContext?.deviceSessionId,
          ])}
          reports={!!canReport && reports}
          scope={key}
          open={(id) => onTaskClick?.(id)}
        />
      )}
    </PrimaryPageShell>
  );
}
function HomeSession({
  scope,
  open,
  reports,
}: {
  reports: boolean;
  scope: string;
  open: (id: string) => void;
}) {
  const { data, error, isFetching, refetch } = useBoardSessionTasks();
  if (error || (!data && !isFetching))
    return (
      <Group role="alert">
        Unable to refresh Home.<Button onClick={() => void refetch()}>Retry</Button>
      </Group>
    );
  if (!data) return <Text role="status">Checking your tasks…</Text>;
  if (reports) return <HomeReports tasks={data} open={open} scope={scope} />;
  if (!data.length) return <Text>No tasks yet. Choose New Task to get started.</Text>;
  return <Overview tasks={data} scope={scope} open={open} refreshing={isFetching} />;
}

function Overview({
  tasks,
  scope,
  open,
  refreshing,
}: {
  tasks: BoardTask[];
  scope: string;
  open: (id: string) => void;
  refreshing: boolean;
}) {
  const today = useLocalToday();
  const { authContext, activeWorkspace, activeMembership } = useIdentity();
  const approvals = usePendingAgentApprovals();
  const changes = useActivities();
  const pinKey = scope + '.pinnedTasks';
  const visitKey = scope + '.homeVisit';
  const [pins, setPins] = useState<string[]>(() => {
    const list = read(pinKey);
    return Array.isArray(list) ? list.filter((id) => typeof id === 'string') : [];
  });
  const [previous] = useState(() => {
    const last = read(visitKey);
    return typeof last === 'number' && last <= Date.now() ? last : 0;
  });
  const [visit] = useState(() => Date.now());
  const [temporary, setTemporary] = useState(false);
  useEffect(() => {
    if (!refreshing && !changes.isError && changes.data)
      store(visitKey, Math.max(Number(read(visitKey)) || 0, visit));
  }, [changes.data, changes.isError, visit, visitKey, refreshing]);
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const active = tasks.filter((t) => t.status !== 'done' && t.status !== 'cancelled');
  const reasons = homeReasons(active, approvals.isError ? [] : approvals.data);
  useEffect(() => {
    const url = new URL(window.location.href);
    const target = url.searchParams.get('handoffTask');
    if (!target || !tasks.some((t) => t.id === target)) return;
    url.searchParams.delete('handoffTask');
    window.history.replaceState(window.history.state, '', url);
    open(target);
  }, [tasks, open]);
  const dated = active
    .filter((t): t is BoardTask & { dueDate: string } => !!t.dueDate)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate));
  const recent = new Map<string, number>();
  for (const task of tasks) recent.set(task.id, Date.parse(task.updated));
  if (!changes.isError)
    for (const event of changes.data ?? []) {
      if (byId.has(event.taskId))
        recent.set(
          event.taskId,
          Math.max(recent.get(event.taskId) ?? 0, Date.parse(event.timestamp))
        );
    }
  const changedAt = (task: BoardTask) => recent.get(task.id) ?? 0;
  const ordered = [...tasks].sort((a, b) => changedAt(b) - changedAt(a));
  function toggle(id: string) {
    const next = pins.filter((pin) => byId.has(pin) && pin !== id);
    if (!pins.includes(id)) next.push(id);
    setPins(next);
    setTemporary(!store(pinKey, next));
  }
  function section(
    title: string,
    list: BoardTask[],
    empty: string,
    reason?: (t: BoardTask) => string | undefined
  ) {
    return (
      <section aria-label={title} className="min-w-0 rounded-lg border border-border bg-card p-4">
        <h2 className="mb-2 font-semibold">
          {title}{' '}
          <span className="ml-1 text-sm font-normal tabular-nums text-muted-foreground">
            {list.length}
          </span>
        </h2>
        {!list.length && (
          <Text c="dimmed" size="sm">
            {empty}
          </Text>
        )}
        <ul className="divide-y divide-border">
          {list.map((task) => {
            const pinned = pins.includes(task.id);
            const Icon = pinned ? PinOff : Pin;
            const context = [reason?.(task), task.project, task.boardSummary.assigneeName]
              .filter(Boolean)
              .join(' · ');
            return (
              <li key={task.id} className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => open(task.id)}
                  className="min-w-0 flex-1 rounded-md px-1 py-2 text-left text-sm [overflow-wrap:anywhere] hover:bg-muted"
                >
                  {context && (
                    <span className="block text-xs text-muted-foreground">{context}</span>
                  )}
                  <span className="block font-semibold">{task.title}</span>
                  <span className="block text-muted-foreground">
                    {boardProgress(task, task.status === 'in-progress' ? 'In progress' : 'To do')}
                  </span>
                  {task.dueDate && <TaskDueDate date={task.dueDate} status={task.status} />}
                </button>
                <ActionIcon
                  size="lg"
                  variant="subtle"
                  color="gray"
                  aria-label={(pinned ? 'Unpin ' : 'Pin ') + task.title}
                  onClick={() => toggle(task.id)}
                >
                  <Icon size={16} />
                </ActionIcon>
              </li>
            );
          })}
        </ul>
      </section>
    );
  }
  return (
    <>
      {refreshing && <Text role="status">Refreshing tasks…</Text>}
      {temporary && <Text role="status">Pins will last until you leave Home.</Text>}
      {approvals.isError && <Text role="alert">Approval requests unavailable.</Text>}
      {changes.isError && <Text role="alert">Activity unavailable. Showing task updates.</Text>}
      {activeWorkspace &&
        activeMembership &&
        activeMembership.role !== 'agent' &&
        authContext?.authMethod !== 'api-key' && (
          <PersonalInbox
            scope={scope + '.inbox.' + activeWorkspace.createdAt}
            open={open}
            tasks={tasks}
          />
        )}
      <ShiftHandoff
        tasks={tasks}
        reasons={reasons}
        pending={refreshing || approvals.isError || approvals.isLoading}
        open={open}
      />
      <div className="grid items-start gap-4 md:grid-cols-2">
        {activeMembership &&
          !['agent', 'read-only'].includes(activeMembership.role) &&
          active.some(
            (t) => t.assignment?.reviewerId === authContext?.userId && !!authContext?.userId
          ) &&
          section(
            'Review inbox',
            active.filter(
              (t) =>
                t.assignment?.reviewerId === authContext?.userId &&
                !!authContext?.userId &&
                t.assignment?.workspaceId === activeWorkspace?.id &&
                t.assignment?.workspaceCreatedAt === activeWorkspace?.createdAt &&
                !t.boardSummary.reviewDecision
            ),
            'No reviews waiting.'
          )}
        {section(
          'Needs attention',
          active.filter((t) => reasons.has(t.id)),
          'No outstanding items.',
          (t) => reasons.get(t.id)
        )}
        {section(
          'Pinned',
          tasks.filter((t) => pins.includes(t.id)),
          'Use the pin beside a task to keep it here.'
        )}
        {section(
          'Overdue',
          dated.filter((t) => t.dueDate < today),
          'Nothing overdue.'
        )}
        {section(
          'Upcoming',
          dated.filter((t) => t.dueDate >= today),
          'No upcoming deadlines.'
        )}
        {section(
          'Agent sessions',
          active.filter((t) =>
            ['working', 'waiting', 'queued'].includes(t.boardSummary.execution?.state ?? '')
          ),
          'No active sessions.',
          (t) =>
            [
              t.boardSummary.attempt?.agent,
              t.boardSummary.execution?.state,
              t.boardSummary.execution ? 'Session ' + t.boardSummary.execution.session : undefined,
            ]
              .filter(Boolean)
              .join(' · ')
        )}
        {section(
          previous ? 'Since your last visit' : 'Recent changes',
          ordered.filter((t) => changedAt(t) > previous).slice(0, 12),
          'No changes since your last visit.',
          (t) => new Date(changedAt(t)).toLocaleString()
        )}
      </div>
    </>
  );
}
