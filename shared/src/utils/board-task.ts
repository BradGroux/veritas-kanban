import type { Task } from '../types/task.types.js';
import { evaluateTaskReadiness, type TaskReadinessSummary } from './task-readiness.js';

export function isEligibleTaskPerson(
  role: string,
  kind: 'assignee' | 'reviewer' | 'watcher'
): boolean {
  if (['owner', 'admin', 'member'].includes(role)) return true;
  if (role === 'reviewer') return kind !== 'assignee';
  return role === 'read-only' && kind === 'watcher';
}

export interface TaskExecutionSummary {
  taskId: string;
  state: 'queued' | 'working' | 'waiting' | 'expired' | 'released';
  session: string;
}

/** Card projection only. Never place this in the full-task/detail query cache. */
export interface BoardTask extends Task {
  boardSummary: {
    subtaskTotal: number;
    subtaskCompleted: number;
    verificationTotal: number;
    verificationChecked: number;
    nextCheck?: string;
    nextStep?: string;
    missingProof?: string;
    /** Resolved display only. Never infer human ownership from an agent. */
    assigneeName?: string;
    reviewDecision?: NonNullable<Task['review']>['decision'];
    reviewLabel?: string;
    watching?: boolean;
    execution?: TaskExecutionSummary;
    attachmentCount: number;
    deliverableCount: number;
    awaitingReview: boolean;
    attempt?: Pick<NonNullable<Task['attempt']>, 'status' | 'agent'>;
    checkpoint?: Pick<NonNullable<Task['checkpoint']>, 'step' | 'resumeCount'>;
    readiness:
      | (Pick<TaskReadinessSummary, 'ready' | 'percent'> & {
          missingRequired: Array<{ label: string }>;
        })
      | null;
  };
}

// Only the first outstanding step travels with the board. Recompute it from
// the source arrays so reordering two unchecked steps also updates the preview.
export function nextBoardCheck(
  task: Pick<Task, 'verificationSteps' | 'subtasks'>
): string | undefined {
  const text =
    task.verificationSteps?.find((step) => !step.checked)?.description ||
    task.subtasks?.find((step) => !step.completed)?.title;
  return text?.trim().slice(0, 160) || undefined;
}

/** Full checklists, run transcripts and artifact bodies stay in detail. */
export function toBoardTask(task: Task): BoardTask {
  const next = task.subtasks?.find((s) => !s.completed);
  const missingProof = next?.acceptanceCriteria?.find((_, i) => !next.criteriaChecked?.[i]);
  const readiness = task.type === 'code' ? evaluateTaskReadiness(task, { isCodeTask: true }) : null;
  return {
    id: task.id,
    title: task.title,
    description: task.description.slice(0, 400),
    type: task.type,
    status: task.status,
    priority: task.priority,
    project: task.project,
    sprint: task.sprint,
    dueDate: task.dueDate,
    assignment: task.assignment,
    agent: task.agent,
    created: task.created,
    updated: task.updated,
    revision: task.revision,
    position: task.position,
    boardRank: task.boardRank,
    blockedBy: task.blockedBy,
    dependencies: task.dependencies,
    blockedReason: task.blockedReason
      ? { ...task.blockedReason, note: task.blockedReason.note?.slice(0, 400) }
      : undefined,
    timeTracking: task.timeTracking
      ? {
          totalSeconds: task.timeTracking.totalSeconds,
          isRunning: task.timeTracking.isRunning,
          entries: [],
        }
      : undefined,
    boardSummary: {
      subtaskTotal: task.subtasks?.length ?? 0,
      subtaskCompleted: task.subtasks?.filter((item) => item.completed).length ?? 0,
      verificationTotal: task.verificationSteps?.length ?? 0,
      verificationChecked: task.verificationSteps?.filter((item) => item.checked).length ?? 0,
      nextCheck: nextBoardCheck(task),
      nextStep: next?.title.slice(0, 160),
      missingProof: missingProof?.slice(0, 160),
      attachmentCount: task.attachments?.length ?? 0,
      deliverableCount: task.deliverables?.length ?? 0,
      ...(task.assignment?.reviewerId && task.review?.decision
        ? { reviewDecision: task.review.decision }
        : {}),
      awaitingReview:
        (!!task.assignment?.reviewerId || (task.reviewComments?.length ?? 0) > 0) &&
        !task.review?.decision,
      attempt: task.attempt
        ? { status: task.attempt.status, agent: task.attempt.agent }
        : undefined,
      checkpoint: task.checkpoint
        ? { step: task.checkpoint.step, resumeCount: task.checkpoint.resumeCount }
        : undefined,
      readiness: readiness
        ? {
            ready: readiness.ready,
            percent: readiness.percent,
            missingRequired: readiness.missingRequired.map((check) => ({ label: check.label })),
          }
        : null,
    },
  };
}
