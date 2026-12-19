import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { isEligibleTaskPerson, type Task, type HumanReview } from '@veritas-kanban/shared';
import type { IdentityService } from './identity-service.js';
import type { AuthContext } from '../middleware/auth.js';
import { ConflictError, ForbiddenError } from '../middleware/error-handler.js';

type Directory = Pick<IdentityService, 'resolveActiveMembership'>;
export const humanDecision = z.strictObject({
  action: z.literal('review-work'),
  expectedRevision: z.number().int().nonnegative(),
  attemptId: z.string().min(1).max(240).nullable(),
  decision: z.enum(['approved', 'changes-requested', 'rejected']),
  alternatives: z.string().trim().max(1000).optional(),
  summary: z.string().trim().max(2000).optional(),
});
export type DecisionInput = z.infer<typeof humanDecision>;

export function taskMember(task: Task, kind: 'assignee' | 'reviewer', directory: Directory) {
  const assignment = task.assignment;
  const id = kind === 'assignee' ? assignment?.assigneeId : assignment?.reviewerId;
  if (!id || !assignment) return null;
  const member = directory.resolveActiveMembership(id, assignment.workspaceId);
  return member &&
    member.workspace.createdAt === assignment.workspaceCreatedAt &&
    isEligibleTaskPerson(member.membership.role, kind)
    ? member
    : null;
}

export function liveReview(task: Task, directory: Directory) {
  if (!task.assignment?.reviewerId) return task.review?.human ? undefined : task.review;
  const record = task.review?.human;
  if (
    !record ||
    record.reviewerId !== task.assignment.reviewerId ||
    record.decision !== task.review?.decision ||
    record.attemptId !== (task.attempt?.id ?? null) ||
    record.action !== 'review-work'
  )
    return undefined;
  const member = taskMember(task, 'reviewer', directory);
  return member && member.membership.updatedAt === record.membershipUpdatedAt
    ? task.review
    : undefined;
}

export function decide(
  task: Task,
  auth: AuthContext | undefined,
  input: DecisionInput,
  directory: Directory
) {
  const member = requireReviewer(task, auth, directory);
  return recordDecision(task, input, member, directory);
}

export function eligibleReviewer(task: Task, auth: AuthContext | undefined, directory: Directory) {
  const member = taskMember(task, 'reviewer', directory);
  if (
    !member ||
    !auth ||
    auth.role === 'agent' ||
    auth.workspaceRole === 'agent' ||
    auth.workspaceId !== member.workspace.id ||
    auth.userId !== member.user.id ||
    !(
      (auth.actorType === 'user' && auth.authMethod === 'session') ||
      (auth.isLocalhost &&
        (auth.authMethod === 'localhost-bypass' || auth.authMethod === 'disabled'))
    )
  )
    return null;
  return member;
}

export function requireReviewer(task: Task, auth: AuthContext | undefined, directory: Directory) {
  const member = eligibleReviewer(task, auth, directory);
  if (!member)
    throw new ForbiddenError('Only the assigned human reviewer can decide this request.');
  return member;
}

function recordDecision(
  task: Task,
  input: DecisionInput,
  member: ReturnType<typeof requireReviewer>,
  directory: Directory
) {
  if (
    task.status === 'done' ||
    task.status === 'cancelled' ||
    liveReview(task, directory)?.decision ||
    input.expectedRevision !== (task.revision ?? 0) ||
    input.attemptId !== (task.attempt?.id ?? null)
  )
    throw new ConflictError('Review changed or already decided. Refresh the task.');
  const previous = task.reviewHistory?.at(-1);
  const human: HumanReview = {
    ...(previous ? { supersedesRevision: previous.reviewedRevision } : {}),
    ...(input.alternatives ? { alternatives: input.alternatives } : {}),
    action: 'review-work',
    decision: input.decision,
    decidedAt: new Date().toISOString(),
    reviewedRevision: input.expectedRevision,
    attemptId: input.attemptId,
    reviewerId: member.user.id,
    membershipUpdatedAt: member.membership.updatedAt,
    ...(input.summary ? { summary: input.summary } : {}),
  };
  return {
    review: { decision: human.decision, decidedAt: human.decidedAt, summary: human.summary, human },
    reviewHistory: [...(task.reviewHistory ?? []), human],
    updatedBy: 'user:' + member.user.id,
  };
}

const material: (keyof Task)[] = [
  'title',
  'description',
  'type',
  'project',
  'agent',
  'assignment',
  'subtasks',
  'verificationSteps',
  'outcome',
  'git',
  'github',
  'deliverables',
  'attachments',
  'commitEvidence',
  'reviewComments',
  'reviewScores',
  'dependencies',
  'blockedBy',
  'executionPolicy',
];
export function changedForReview(old: Task, next: Task) {
  return (
    material.some((key) => !isDeepStrictEqual(old[key], next[key])) ||
    old.attempt?.id !== next.attempt?.id ||
    old.attempt?.status !== next.attempt?.status ||
    !isDeepStrictEqual(old.attempt?.completionResult, next.attempt?.completionResult) ||
    old.status !== next.status
  );
}
