import { z } from 'zod';
import { parseCommand } from './workspace-api.js';
import { check } from './store.js';

const fields = z.strictObject({
  title: z.string().trim().min(1).max(500),
  desc: z.string().max(12000).optional(),
  revision: z.string().regex(/^(0|[1-9]\d*)$/),
});

// The owner inspects the stored input. Approval names the exact receipt and board revision.
// An external caller never supplies the actor, mutation ID or approval decision.
export function connectionTasks(store, runs) {
  function preview(owner, grant, job) {
    const { receipt, request, policy } = runs.inspect(owner, grant, job);
    check(
      request.action === 'task.create' && policy.approval && policy.maxCents === 0,
      'Choose a request for a new task.'
    );
    const { title, desc, revision } = fields.parse(request.fields);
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
    return {
      receipt,
      caller: policy.caller,
      project,
      destination: state.shared.projects[project],
      title,
      desc: desc ?? '',
      revision: Number(revision),
      version: state.version,
      stale: Number(revision) !== state.revision,
    };
  }
  function accept(owner, grant, job, revision) {
    const item = preview(owner, grant, job);
    if (item.receipt.status === 'succeeded') return item.receipt;
    check(
      !item.stale && item.revision === revision,
      'The project changed. Request a new preview.',
      409
    );
    const command = parseCommand({
      workspace: store.workspace,
      action: 'create',
      title: item.title,
      desc: item.desc,
      revision,
      project: item.project,
      version: item.version,
      mutation: job,
    });
    if (item.receipt.status === 'pending approval') runs.advance(grant, job, 'approve', owner);
    runs.advance(grant, job, 'start');
    try {
      const result = store.write(owner, command, false, 'workspace');
      return runs.advance(grant, job, 'succeeded', owner, 'revision-' + result.revision);
    } catch (error) {
      // A missing reply is not evidence of failure. Never rerun the write here.
      runs.advance(grant, job, 'uncertain', owner);
      throw error;
    }
  }
  function reconcile(owner, grant, job) {
    const { receipt } = runs.inspect(owner, grant, job);
    check(
      ['running', 'uncertain'].includes(receipt.status),
      'Choose a run that needs reconciliation.',
      409
    );
    const { receipt: proof } = store.migrationReceipt(owner, job);
    check(proof, 'No matching workspace receipt. Check the original account.', 409);
    if (receipt.status === 'running') runs.advance(grant, job, 'uncertain', owner);
    return runs.advance(grant, job, 'succeeded', owner, 'revision-' + proof.revision);
  }
  return { preview, accept, reconcile };
}
