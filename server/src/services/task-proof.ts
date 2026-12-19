import type { Task } from '@veritas-kanban/shared';
import { isDeepStrictEqual } from 'node:util';
import {
  parseTaskEnvelope,
  parseCompletionResultForEnvelope,
} from '../schemas/task-envelope-schemas.js';

// Compare the stored completion contract against today's requirements. A
// provider saying "done" or a manually ticked box is not verified output.
export function verifiedOutput(task: Task) {
  const a = task.attempt;
  if (!a?.taskEnvelope || !a.completionResult || a.id === task.staleProofAttemptId) return false;
  try {
    const envelope = parseTaskEnvelope(a.taskEnvelope);
    const result = parseCompletionResultForEnvelope(a.completionResult, envelope);
    if (
      result.status !== 'success' ||
      result.taskId !== task.id ||
      result.attemptId !== a.id ||
      envelope.subject.title !== task.title ||
      envelope.subject.objective !== (task.outcome?.objective ?? task.title)
    )
      return false;
    const steps = task.verificationSteps ?? [];
    if (
      steps.length !== envelope.verificationGates.length ||
      steps.some((s, i) => {
        const gate = envelope.verificationGates[i];
        return (
          !s.checked ||
          gate.id !== s.id ||
          gate.description !== s.description ||
          gate.outcomeRevision !== task.outcome?.revision
        );
      })
    )
      return false;
    return result.evidence.some(
      (e) =>
        e.verified &&
        e.source === 'harness' &&
        ['verification', 'file-change', 'artifact', 'commit'].includes(e.kind)
    );
  } catch {
    return false;
  }
}

const inputs: (keyof Task)[] = [
  'title',
  'description',
  'type',
  'project',
  'agent',
  'outcome',
  'blockedBy',
  'dependencies',
  'executionPolicy',
];
export function requirementsChanged(before: Task, after: Task) {
  if (inputs.some((k) => !isDeepStrictEqual(before[k], after[k]))) return true;
  const criteria = (t: Task) =>
    t.subtasks?.map(({ id, title, acceptanceCriteria }) => ({ id, title, acceptanceCriteria }));
  const checks = (t: Task) =>
    t.verificationSteps?.map(({ id, description }) => ({ id, description }));
  return (
    !isDeepStrictEqual(criteria(before), criteria(after)) ||
    !isDeepStrictEqual(checks(before), checks(after))
  );
}
