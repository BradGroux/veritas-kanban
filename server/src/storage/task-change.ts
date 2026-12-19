import { isDeepStrictEqual } from 'node:util';
import type { Task } from '@veritas-kanban/shared';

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
  'comments',
  'observations',
  'attachments',
  'deliverables',
  'review',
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
