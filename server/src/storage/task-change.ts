import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { Task, TaskFieldChange } from '@veritas-kanban/shared';

// Only these scalar values may enter protected recovery storage. Never copy
// arbitrary objects, session data, local paths or agent output into history.
const recoverable = ['title', 'description', 'priority', 'status', 'dueDate'] as const;
const metadataOnly = [
  'assignment',
  'agent',
  'project',
  'sprint',
  'type',
  'blockedReason',
  'blockedBy',
  'dependencies',
  'subtasks',
  'verificationSteps',
  'outcome',
  'comments',
  'observations',
  'commitEvidence',
  'attachments',
  'deliverables',
  'review',
  'reviewHistory',
  'exceptionHistory',
  'reviewComments',
  'attempt',
  'checkpoint',
  'git',
  'github',
  'timeTracking',
  'boardRank',
  'position',
  'executionPolicy',
] as const;

type FieldChange =
  | { field: (typeof recoverable)[number]; before: string | null; after: string | null }
  | { field: (typeof metadataOnly)[number]; redacted: true };

export function taskChanges(previous: Task | null, next: Task): FieldChange[] {
  const changes: FieldChange[] = [];
  for (const field of recoverable) {
    const before = previous?.[field] ?? null;
    const after = next[field] ?? null;
    if (before !== after) changes.push({ field, before, after });
  }
  for (const field of metadataOnly) {
    if (!isDeepStrictEqual(previous?.[field], next[field])) changes.push({ field, redacted: true });
  }
  return changes;
}

const storedChanges = z.array(
  z.union([
    z.object({
      field: z.enum(recoverable),
      before: z.string().nullable(),
      after: z.string().nullable(),
    }),
    z.object({ field: z.enum(metadataOnly), redacted: z.literal(true) }),
  ])
);

// Reconstruct the public shape even for records from a restored database.
export function readTaskChanges(json: string, showValues: boolean): TaskFieldChange[] {
  const fields = storedChanges.parse(JSON.parse(json));
  return showValues ? fields : fields.map(({ field }) => ({ field, redacted: true }));
}
