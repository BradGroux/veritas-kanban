import { useEffect } from 'react';
import type { Task } from '@veritas-kanban/shared';
import { useView } from '@/contexts/ViewContext';
import { toast } from '@/hooks/useToast';
import type { TaskDetailNavigationTarget } from '@/lib/task-detail-tabs';

/** The current navigation owns its lookup; superseded results cannot open another task. */
export function usePendingTaskNavigation(
  tasks: readonly Task[] | undefined,
  open: (task: Task, target: TaskDetailNavigationTarget | null) => void
) {
  const { navigateToTask, pendingTaskId, pendingTaskTarget, clearPendingTask, returnFromTask } =
    useView();
  useEffect(() => {
    const url = new URL(location.href);
    const run = url.searchParams.get('runTask');
    if (run && !pendingTaskId && tasks) {
      const attempt = url.searchParams.get('attempt');
      const rexViewer = url.searchParams.get('rexViewer') ?? undefined;
      url.searchParams.delete('rexViewer');
      url.searchParams.delete('runTask');
      url.searchParams.delete('attempt');
      history.replaceState(history.state, '', url);
      if (attempt && tasks.some((t) => t.id === run && !t.deletedAt && t.attempt?.id === attempt))
        navigateToTask(run, {
          rexViewer,
          workspace: { version: 1, mode: 'run' },
          timelineAttemptId: attempt,
        });
      else toast({ title: 'Run unavailable' });
      return;
    }
    const review = url.searchParams.get('reviewTask');
    if (review && !pendingTaskId && tasks) {
      const raw = url.searchParams.get('revision');
      url.searchParams.delete('reviewTask');
      url.searchParams.delete('revision');
      history.replaceState(history.state, '', url);
      if (
        raw &&
        /^\d+$/.test(raw) &&
        Number.isSafeInteger(Number(raw)) &&
        tasks.some((t) => t.id === review && !t.deletedAt)
      )
        navigateToTask(review, {
          tab: 'evidence',
          reviewRevision: Number(raw),
          timelineAttemptId: null,
        });
      else toast({ title: 'Review unavailable' });
      return;
    }
    const id = url.searchParams.get('taskChat');
    if (!id || pendingTaskId || !tasks) return;
    url.searchParams.delete('taskChat');
    history.replaceState(history.state, '', url);
    if (tasks.some((t) => t.id === id && !t.deletedAt)) navigateToTask(id, { chat: true });
    else toast({ title: 'Task chat unavailable' });
  }, [tasks, navigateToTask, pendingTaskId]);
  useEffect(() => {
    if (!pendingTaskId) return;
    let active = true;
    const local = tasks?.find((task) => task.id === pendingTaskId);
    if (local) {
      open(local, pendingTaskTarget);
      clearPendingTask();
      return;
    }
    void (async () => {
      try {
        const { api } = await import('@/lib/api');
        if (!active) return;
        const task = await api.tasks.get(pendingTaskId);
        if (!active) return;
        if (task?.id === pendingTaskId) {
          open(task, pendingTaskTarget);
          clearPendingTask();
          return;
        }
      } catch {
        if (!active) return;
      }
      toast({
        variant: 'destructive',
        title: 'Task unavailable',
        description:
          'The requested task could not be opened. Check your access or try the link again.',
      });
      clearPendingTask();
      returnFromTask();
    })();
    return () => {
      active = false;
    };
  }, [pendingTaskId, pendingTaskTarget, tasks, open, clearPendingTask, returnFromTask]);
}
