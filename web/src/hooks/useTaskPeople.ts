import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  isEligibleTaskPerson,
  type TaskAssignment,
  type BoardTask,
  type Task,
} from '@veritas-kanban/shared';
import { identityApi, type WorkspaceIdentity } from '@/lib/api/identity';
import { useIdentity } from '@/hooks/useIdentity';

export function belongsHere(assignment: TaskAssignment, workspace: WorkspaceIdentity | null) {
  return (
    !!workspace &&
    workspace.id === assignment.workspaceId &&
    workspace.createdAt === assignment.workspaceCreatedAt
  );
}

export function useTaskPeople(enabled: boolean) {
  const { activeWorkspace, activeMembership, profile, hasPermission, error } = useIdentity();
  const workspace =
    !error &&
    activeWorkspace &&
    !activeWorkspace.archivedAt &&
    activeMembership?.workspaceId === activeWorkspace.id &&
    activeMembership.status === 'active' &&
    !activeMembership.disabledAt &&
    activeMembership.userId === profile?.user.id &&
    hasPermission('workspace:read')
      ? activeWorkspace
      : null;
  const members = useQuery({
    queryKey: [
      'identity',
      'workspaces',
      workspace?.id,
      'members',
      'task-people',
      workspace?.createdAt,
      profile?.user.id,
    ],
    queryFn: async () => {
      if (!workspace) throw new Error('Workspace unavailable');
      return identityApi.listMembers(workspace.id);
    },
    enabled: enabled && !!workspace,
    retry: false,
    staleTime: 30000,
  });
  const people = useMemo(() => {
    const options = new Map<string, { value: string; label: string; role: string }>();
    if (workspace && !members.error)
      for (const member of members.data ?? []) {
        if (
          member.workspaceId !== workspace.id ||
          member.status !== 'active' ||
          member.disabledAt ||
          !member.user ||
          member.user.disabledAt ||
          member.user.id !== member.userId ||
          member.role === 'agent'
        )
          continue;
        options.set(member.userId, {
          value: member.userId,
          label: member.user.displayName,
          role: member.role,
        });
      }
    return options;
  }, [workspace, members.data, members.error]);
  return {
    viewer: workspace ? profile?.user.id : undefined,
    workspace,
    people,
    loading: members.isLoading,
    failed: !!members.error,
  };
}

export function responsibilityLabel(task: BoardTask, reviewer: string, mine: boolean) {
  const { reviewDecision } = task.boardSummary;
  if (task.status === 'cancelled') return 'Cancelled';
  if (task.status === 'done') return 'Complete';
  if (reviewDecision === 'changes-requested' || reviewDecision === 'rejected')
    return 'Returned for changes';
  if (reviewDecision === 'approved') return 'Review complete';
  return mine ? 'Needs my review' : 'Waiting for ' + reviewer;
}

export function useAssignedTasks(tasks: Task[]) {
  const { workspace, people, loading, viewer } = useTaskPeople(
    tasks.some((task) => !!task.assignment)
  );
  return useMemo(
    () =>
      tasks.map((task) => {
        const { assignment } = task;
        if (!assignment || !('boardSummary' in task)) return task;
        const row = task as BoardTask;
        const summary = { ...row.boardSummary };
        const local = belongsHere(assignment, workspace);
        const resolve = (id: string, kind: 'assignee' | 'reviewer' | 'watcher') => {
          const person = local ? people.get(id) : null;
          return person && isEligibleTaskPerson(person.role, kind) ? person.label : null;
        };
        if (assignment.assigneeId)
          summary.assigneeName =
            resolve(assignment.assigneeId, 'assignee') ??
            (loading ? 'Loading owner…' : 'Owner unavailable');
        if (assignment.reviewerId) {
          const reviewer = resolve(assignment.reviewerId, 'reviewer');
          summary.reviewLabel = reviewer
            ? responsibilityLabel(row, reviewer, assignment.reviewerId === viewer)
            : loading
              ? 'Loading reviewer…'
              : 'Reviewer unavailable';
        }
        summary.watching = !!(
          viewer &&
          assignment.watcherIds?.includes(viewer) &&
          resolve(viewer, 'watcher')
        );
        return { ...task, boardSummary: summary };
      }),
    [tasks, workspace, people, loading, viewer]
  );
}
