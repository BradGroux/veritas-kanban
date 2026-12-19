import { createHash } from 'node:crypto';
import type {
  AdmissionQueueEntry,
  AdmissionReservation,
  Task,
  TaskExecutionSummary,
} from '@veritas-kanban/shared';
import { normalizeWorkspaceId } from './task-envelope-service.js';

// Display-only correlation across the Board and Run. This is not a credential.
function summary(
  task: Task,
  attemptId: string,
  state: TaskExecutionSummary['state']
): TaskExecutionSummary {
  const session = createHash('sha256')
    .update(JSON.stringify([task.id, attemptId]))
    .digest('hex')
    .slice(0, 10);
  return { taskId: task.id, state, session };
}

export function executionSummaries(
  tasks: Task[],
  reservations: AdmissionReservation[],
  queue: AdmissionQueueEntry[],
  now: number
): TaskExecutionSummary[] {
  const byTask = new Map(tasks.map((task) => [task.id, task]));
  const results = new Map<string, TaskExecutionSummary>();
  for (const record of reservations) {
    const task = byTask.get(record.request.taskId);
    const attempt = task?.attempt;
    if (
      !task ||
      !attempt ||
      attempt.id !== record.attemptId ||
      attempt.admissionReservationId !== record.id ||
      record.request.workspaceId !==
        (attempt.taskEnvelope?.workspace.workspaceId ??
          normalizeWorkspaceId(task.project?.trim() || task.git?.repo || task.id))
    )
      continue;
    const state =
      record.state !== 'active'
        ? record.state
        : Date.parse(record.lease.expiresAt) <= now
          ? 'expired'
          : task.status === 'blocked' || attempt.status !== 'running'
            ? 'waiting'
            : 'working';
    results.set(task.id, summary(task, attempt.id, state));
  }
  for (const item of queue) {
    const task = byTask.get(item.request.taskId);
    if (
      !task ||
      !['queued', 'leased', 'requeued'].includes(item.state) ||
      item.request.workspaceId !==
        normalizeWorkspaceId(task.project?.trim() || task.git?.repo || task.id)
    )
      continue;
    const current = results.get(task.id);
    if (current?.state === 'working' || current?.state === 'waiting' || current?.state === 'queued')
      continue;
    const state =
      item.state === 'leased' && item.lease
        ? Date.parse(item.lease.expiresAt) <= now
          ? 'expired'
          : 'waiting'
        : 'queued';
    results.set(task.id, summary(task, item.attemptId, state));
  }
  return [...results.values()];
}
