import { useQuery } from '@tanstack/react-query';
import { useMemo } from 'react';
import type { BoardTask, Task } from '@veritas-kanban/shared';
import { tasksApi } from '@/lib/api/tasks';

export function useTaskExecutions(enabled: boolean) {
  const { data, error } = useQuery({
    queryKey: ['tasks', 'execution', 'summary'],
    queryFn: ({ signal }) => tasksApi.executionSummary(signal),
    enabled,
    refetchInterval: 30000,
    staleTime: 10000,
    retry: false,
  });
  return useMemo(
    () =>
      new Map(
        (error || !enabled || !Array.isArray(data) ? [] : data).map((item) => [item.taskId, item])
      ),
    [data, error, enabled]
  );
}

export function useExecutionBoard(rows: Task[]) {
  const executions = useTaskExecutions(rows.length > 0);
  return useMemo(
    () =>
      !executions.size
        ? rows
        : rows.map((task) => {
            const execution = executions.get(task.id);
            if (!execution || !('boardSummary' in task)) return task;
            return { ...task, boardSummary: { ...(task as BoardTask).boardSummary, execution } };
          }),
    [rows, executions]
  );
}
