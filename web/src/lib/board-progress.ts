import { nextBoardCheck, type Task, type BoardTask } from '@veritas-kanban/shared';

const reasons = {
  'waiting-on-feedback': 'Waiting on feedback',
  'technical-snag': 'Technical snag',
  prerequisite: 'Waiting on a prerequisite',
  other: 'Blocked',
};

/** Derive the label from current status, even when a move retains historical blocker notes. */
export function boardProgress(
  task: Task & { boardSummary?: BoardTask['boardSummary'] },
  category: string,
  dependency?: string
) {
  if (task.status === 'done') return 'Completed';
  if (task.status === 'cancelled') return 'Cancelled';
  if (task.status === 'blocked') {
    const reason = task.blockedReason;
    return reason?.note?.trim() || dependency || (reason && reasons[reason.category]) || 'Blocked';
  }
  if (dependency) return dependency;
  const summary = task.boardSummary;
  const next = summary?.nextCheck ?? nextBoardCheck(task);
  if (next) return next;
  const total = summary
    ? summary.verificationTotal + summary.subtaskTotal
    : (task.verificationSteps?.length ?? 0) + (task.subtasks?.length ?? 0);
  const finished = summary
    ? summary.verificationChecked + summary.subtaskCompleted
    : (task.verificationSteps?.filter((step) => step.checked).length ?? 0) +
      (task.subtasks?.filter((step) => step.completed).length ?? 0);
  return total && finished === total ? 'Ready for review' : category;
}
