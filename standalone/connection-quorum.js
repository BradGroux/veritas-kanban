import { z } from 'zod';
import { material } from './review-rounds.js';
import { eligible } from './public/assignments.js';
import { check } from './store.js';

export const quorumRequest = z.strictObject({
  revision: z.string().regex(/^(0|[1-9]\d*)$/),
  task: z
    .string()
    .regex(/^[1-9]\d*$/)
    .refine((n) => Number.isSafeInteger(Number(n))),
  question: z.string().trim().min(1).max(2000),
});

// The app can propose a question. Only the assigned person sees the candidates,
// picks the reviewers and opens the first round of a completed result.
export function quorumPreview(store, state, owner, task, question) {
  const review = store.reviewRound(owner, { command: 'read', task: task.id });
  const authors = [task.owner, task.briefs?.findLast((b) => b.kind === 'draft')?.actor];
  const choices = state.accounts.flatMap(({ id, name, username, role }, index) =>
    !authors.includes(index) && eligible({ role }, 'reviewer') ? [{ id, name, username }] : []
  );
  const blocked = !review.canOwn
    ? 'Only the assigned reviewer can open a round. Check the task assignment.'
    : review.current
      ? 'This task already has a review. Open Results to continue it.'
      : !review.resultReady
        ? 'Add a result and 1 to 200 checks before requesting a review.'
        : choices.length < 2
          ? 'Two eligible reviewers are required.'
          : '';
  return {
    question,
    blocked,
    choices: blocked ? [] : choices,
    ...(!blocked
      ? {
          output: task.output,
          checks: material(state.shared, task).checks.map(({ title }) => title),
        }
      : {}),
  };
}

const result = (task) => 'Review opened for VK-' + task;

export function openQuorum(store, runs, owner, grant, job, item, reason, selection) {
  check(!item.quorum.blocked, item.quorum.blocked, 409);
  const { seats, deadline } = z
    .strictObject({
      seats: z.array(z.uuid()).length(2),
      deadline: z.int().positive().max(8640000000000000),
    })
    .parse(selection);
  let started = false;
  try {
    store.reviewRound(
      owner,
      {
        task: item.task,
        command: 'open',
        previous: null,
        mode: 'result',
        revision: item.revision,
        question: item.quorum.question,
        seats,
        deadline,
      },
      {
        job,
        beforeCommit() {
          runs.approveAndStart(grant, job, owner, reason);
          started = true;
        },
      }
    );
  } catch (error) {
    if (started) runs.advance(grant, job, 'uncertain', owner);
    throw error;
  }
  return runs.advance(grant, job, 'succeeded', owner, result(item.task));
}

export function recoverQuorum(store, runs, owner, grant, job, receipt, request) {
  const task = Number(request.fields.task);
  check(request.approver === owner.id, 'Only the assigned owner can reconcile this request.', 403);
  const round = store.reviewRound(owner, { command: 'read', task, id: job });
  check(
    round.id === job &&
      round.owner === owner.id &&
      round.mode === 'result' &&
      round.question === request.fields.question,
    'Check the original review before continuing.',
    409
  );
  if (receipt.status === 'running') runs.advance(grant, job, 'uncertain', owner);
  return runs.advance(grant, job, 'succeeded', owner, result(task));
}
