import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Task, VerificationStep } from '@veritas-kanban/shared';
import { ValidationError } from '../middleware/error-handler.js';

export const outcomeInput = z
  .object({
    expectedRevision: z.number().int().nonnegative(),
    objective: z.string().trim().min(1).max(2000),
    relatedTaskIds: z.array(z.string().min(1).max(240)).max(50),
    checks: z
      .array(
        z
          .object({
            id: z.string().min(1).max(240).optional(),
            description: z.string().trim().min(1).max(500),
          })
          .strict()
      )
      .max(256),
  })
  .strict();
type Definition = Omit<z.infer<typeof outcomeInput>, 'expectedRevision'>;

export function reviseOutcome(task: Readonly<Task>, input: Definition) {
  const current = task.outcome;
  const prior = task.verificationSteps ?? [];
  const relatedTaskIds = [...new Set(input.relatedTaskIds)].sort();
  const objectiveChanged = current?.objective !== input.objective;
  const seen = new Set<string>();
  const verificationSteps: VerificationStep[] = input.checks.map((check) => {
    if (!check.id)
      return { id: 'vstep_' + randomUUID(), description: check.description, checked: false };
    const old = prior.find((s) => s.id === check.id);
    if (!old || seen.has(old.id))
      throw new ValidationError('Check IDs must be unique and belong to this task.');
    seen.add(old.id);
    if (!objectiveChanged && old.description === check.description) return old;
    return { id: old.id, description: check.description, checked: false, needsRecheck: true };
  });
  const changed =
    objectiveChanged ||
    JSON.stringify(current?.relatedTaskIds) !== JSON.stringify(relatedTaskIds) ||
    prior.length !== verificationSteps.length ||
    verificationSteps.some((step, i) => step !== prior[i]);
  if (!changed) return {};
  const previous = current?.previous ?? [];
  const snapshot = {
    revision: current?.revision ?? 0,
    objective: current?.objective ?? '',
    relatedTaskIds: current?.relatedTaskIds ?? [],
    checks: structuredClone(prior),
    changedAt: new Date().toISOString(),
  };
  const history = current || prior.length ? [...previous, snapshot] : previous;
  if (Buffer.byteLength(JSON.stringify(history)) > 2_000_000)
    throw new ValidationError(
      'Goal history is full. Keep this task as evidence and start a linked task.'
    );
  return {
    verificationSteps,
    outcome: {
      objective: input.objective,
      relatedTaskIds,
      revision: (current?.revision ?? 0) + 1,
      previous: history,
    },
  };
}
