import { z } from 'zod';
import { isEligibleTaskPerson, type TaskAssignment } from '@veritas-kanban/shared';
import { ValidationError } from '../middleware/error-handler.js';
import type { IdentityService } from './identity-service.js';

const id = z.string().trim().min(1).max(200);
export const assignmentSchema = z.strictObject({
  workspaceId: id,
  workspaceCreatedAt: id,
  assigneeId: id.optional(),
  reviewerId: id.optional(),
  watcherIds: z.array(id).max(100).optional(),
});

// The workspace id alone is "local" on every installation. Bind references
// to the original workspace record so importing tasks cannot assign its owner
// to a different installation's local-user.
export function validateAssignment(
  value: TaskAssignment,
  identities: Pick<IdentityService, 'resolveActiveMembership'>
): TaskAssignment {
  const result = assignmentSchema.safeParse(value);
  if (!result.success) throw new ValidationError('Invalid task assignment', result.error.issues);
  const assignment = result.data;
  const { workspaceId, workspaceCreatedAt, assigneeId, reviewerId, watcherIds = [] } = assignment;
  if (!assigneeId && !reviewerId && !watcherIds.length)
    throw new ValidationError('Use null to remove a task assignment');
  if (new Set(watcherIds).size !== watcherIds.length)
    throw new ValidationError('Duplicate task watcher');
  function check(userId: string, kind: 'assignee' | 'reviewer' | 'watcher') {
    const person = identities.resolveActiveMembership(userId, workspaceId);
    if (
      !person ||
      person.workspace.createdAt !== workspaceCreatedAt ||
      !isEligibleTaskPerson(person.membership.role, kind)
    ) {
      throw new ValidationError('Choose an eligible workspace member for ' + kind);
    }
  }
  if (assigneeId) check(assigneeId, 'assignee');
  if (reviewerId) check(reviewerId, 'reviewer');
  for (const userId of watcherIds) check(userId, 'watcher');
  return assignment;
}
