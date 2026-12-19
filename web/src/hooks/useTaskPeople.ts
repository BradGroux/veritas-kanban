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
  return { workspace, people, loading: members.isLoading, failed: !!members.error };
}

export function useAssignedTasks(tasks: Task[]) {
  const { workspace, people, loading } = useTaskPeople(
    tasks.some((task) => task.assignment?.assigneeId)
  );
  return useMemo(
    () =>
      tasks.map((task) => {
        const { assignment } = task;
        if (!assignment?.assigneeId || !('boardSummary' in task)) return task;
        const owner = belongsHere(assignment, workspace) ? people.get(assignment.assigneeId) : null;
        const assigneeName =
          owner && isEligibleTaskPerson(owner.role, 'assignee')
            ? owner.label
            : loading
              ? 'Loading owner…'
              : 'Owner unavailable';
        return { ...task, boardSummary: { ...(task as BoardTask).boardSummary, assigneeName } };
      }),
    [tasks, workspace, people, loading]
  );
}
