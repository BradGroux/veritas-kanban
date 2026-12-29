import { requirements, requirementsDraft } from './connection-prd.js';
import { quorumRequest, quorumPreview, openQuorum, recoverQuorum } from './connection-quorum.js';
import { tutorial, tutorialDraft } from './connection-guide.js';
import { adapters, helperChoices } from './public/assignments.js';
import { procedureProblem } from './public/playbooks.js';
import { z } from 'zod';
import { parseCommand } from './workspace-api.js';
import { check, digest } from './store.js';

export const fields = z.strictObject({
  title: z.string().trim().min(1).max(500),
  desc: z.string().max(12000).optional(),
  revision: z.string().regex(/^(0|[1-9]\d*)$/),
});

export const createFields = fields.extend({ executor: z.enum(adapters).optional() });

export const changes = fields
  .partial({ title: true })
  .extend({
    task: z
      .string()
      .regex(/^[1-9]\d*$/)
      .refine((v) => Number.isSafeInteger(Number(v))),
  })
  .refine((v) => v.title !== undefined || v.desc !== undefined, 'Include a title or description.');

export function currentWorkflow(board, pin) {
  const sop = pin && board?.sops?.[pin.index];
  return !!sop && digest(JSON.stringify(sop)) === pin.hash &&
    !procedureProblem(sop, board.actions, board.removedActions) &&
    !sop.agent && !sop.tools?.length && !sop.allowed?.length;
}

// The owner inspects the stored input. Approval names the exact receipt and board revision.
// An external caller never supplies the actor, mutation ID or approval decision.
export function connectionTasks(store, runs, engines = [], capacity = () => ({})) {
  function preview(owner, grant, job) {
    const { receipt, request, policy } = runs.inspect(owner, grant, job);
    if (receipt.status === 'pending approval') {
      check(request.approver === owner.id,
        'Only the assigned owner can review this request. For an older request, cancel and resubmit.', 403);
    }
    check(
      ['task.create', 'task.update', 'workflow.start', 'quorum.request', 'guide.generate', 'prd.generate'].includes(request.action) &&
        policy.approval &&
        policy.maxCents === 0,
      'Choose a task request.'
    );
    const updating = request.action === 'task.update';
    const guide = request.action === 'guide.generate';
    const quorum = request.action === 'quorum.request';
    const prd = request.action === 'prd.generate';
    const schema = quorum ? quorumRequest : prd ? requirements : guide ? tutorial : updating ? changes : request.action === 'task.create' ? createFields : fields;
    const { title, desc, revision, task, executor } = schema.parse(request.fields);
    const state = store.read(owner),
      project = Number(request.project);
    check(
      Number.isSafeInteger(project) &&
        String(project) === request.project &&
        state.shared?.projects[project] &&
        !state.shared.archived?.includes(project),
      'Choose an active project.',
      409
    );
    if (executor) check(policy.executor === executor, 'Review the allowed agent.', 409);
    const workflow = policy.workflow;
    const sop = workflow && state.shared.sops?.[workflow.index];
    // Owners can still explain a refusal. Never show or run another edition's steps.
    const workflowBlocked = request.action === 'workflow.start' && !currentWorkflow(state.shared, workflow);
    const prior =
      (updating || quorum) &&
      state.shared.tasks.find(
        (t) => t.id === Number(task) && t.p === project && ['', 'backlog'].includes(t.bin ?? '')
      );
    check((!updating && !quorum) || prior, 'Task unavailable in this project.', 409);
    return {
      ...(quorum ? {
        task: prior.id,
        quorum: quorumPreview(store, state, owner, prior, request.fields.question),
      } : {}),
      ...(updating
        ? {
            task: prior.id,
            previous: { title: prior.title, desc: prior.desc ?? '' },
            ...(request.baseline ? { baseline: request.baseline } : {}),
            patch: {
              ...(title !== undefined ? { title } : {}),
              ...(desc !== undefined ? { desc } : {}),
            },
          }
        : {}),
      ...(workflow ? { workflow: { ...workflow, steps: workflowBlocked ? [] : sop.steps } } : {}),
      ...(workflowBlocked ? { workflowBlocked: true } : {}),
      ...(prd ? { prd: requirementsDraft(request.fields) } : {}),
      ...(guide ? { guide: tutorialDraft(request.fields, policy.caller, digest(JSON.stringify(request.fields))) } : {}),
      ...(executor ? { executor } : {}),
      receipt,
      caller: policy.caller,
      expires: policy.expires,
      project,
      destination: state.shared.projects[project],
      title: title ?? prior.title,
      desc: desc ?? prior?.desc ?? '',
      revision: Number(revision),
      version: state.version,
      stale: workflowBlocked || Number(revision) !== state.revision,
    };
  }
  function accept(owner, grant, job, revision, reason, selection) {
    const item = preview(owner, grant, job);
    if (item.receipt.status === 'succeeded') return item.receipt;
    check(!item.workflowBlocked, 'The procedure changed. Return or reject this request.', 409);
    check(
      !item.stale && item.revision === revision,
      'The project changed. Request a new preview.',
      409
    );
    if (item.quorum) return openQuorum(store, runs, owner, grant, job, item, reason, selection);
    const command = item.task
      ? {
          workspace: store.workspace,
          action: 'edit',
          mutation: job,
          revision,
          version: item.version,
          task: item.task,
          patch: item.patch,
        }
      : parseCommand({
          workspace: store.workspace,
          action: 'create',
          title: item.title,
          desc: item.desc,
          revision,
          project: item.project,
          version: item.version,
          mutation: job,
        });
    // Only the host can add the validated Library selection after parsing.
    const queue = item.executor ? capacity() : {};
    if (item.executor) {
      const choice = helperChoices(store.read(owner).shared, { p: item.project, type: 0 }, [], engines, queue)
        .find(c => c.agent && c.key === item.executor);
      check(choice && !choice.limits.length, 'Agent unavailable. Check its workload and project settings.', 409);
      command.executor = item.executor;
    }
    if (item.prd) command.prd = { values: item.prd.values, outcomes: item.prd.outcomes };
    if (item.guide) command.guide = item.guide.text;
    if (item.workflow) command.workflow = item.workflow.index;
    if (item.receipt.status === 'pending approval')
      runs.approveAndStart(grant, job, owner, reason);
    else runs.advance(grant, job, 'start');
    try {
      const result = item.task
        ? store.taskOperation(owner, command, 'tasks')
        : store.write(owner, command, false, 'workspace', engines, queue);
      return runs.advance(
        grant,
        job,
        'succeeded',
        owner,
        'VK-' + (item.task ?? store.createdTask(owner, result.revision)) + '@' + result.revision
      );
    } catch (error) {
      // A missing reply is not evidence of failure. Never rerun the write here.
      runs.advance(grant, job, 'uncertain', owner);
      throw error;
    }
  }
  function reconcile(owner, grant, job) {
    const { receipt, request } = runs.inspect(owner, grant, job);
    check(
      ['running', 'uncertain'].includes(receipt.status),
      'Choose a run that needs reconciliation.',
      409
    );
    if (request.action === 'quorum.request')
      return recoverQuorum(store, runs, owner, grant, job, receipt, request);
    const { receipt: proof } = store.migrationReceipt(owner, job);
    check(proof, 'No matching workspace receipt. Check the original account.', 409);
    if (receipt.status === 'running') runs.advance(grant, job, 'uncertain', owner);
    return runs.advance(
      grant,
      job,
      'succeeded',
      owner,
      'VK-' +
        (request.fields.task ?? store.createdTask(owner, proof.revision)) +
        '@' +
        proof.revision
    );
  }
  return { preview, accept, reconcile };
}
