import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { check, digest, token } from './store.js';

const number = z.string().regex(/^(0|[1-9]\d*)$/).refine(s => Number.isSafeInteger(Number(s)));
export const briefFields = z.strictObject({ task: number, revision: number, edition: number });
const base = { workspace: z.string(), version: z.literal(1) };
const fieldNames = ['audience', 'problem', 'promise', 'exclusions', 'outcomes', 'label', 'proof', 'verifier'];
const message = z.discriminatedUnion('command', [
  z.strictObject({ ...base, command: z.literal('pull') }),
  z.strictObject({
    ...base, command: z.literal('complete'), job: z.uuid(), attempt: z.uuid(),
    missing: z.array(z.enum(fieldNames)).max(fieldNames.length),
  }),
]);
const worker = 'Brief checker';

// Only the latest saved edition in the approved project can be shared.
// Strip private notes, references, task links and all other board data.
function selection(board, request) {
  const task = board.shared.tasks.find(t => String(t.id) === request.fields.task &&
    String(t.p) === request.project && !t.bin && !board.shared.archived?.includes(t.p));
  const draft = task?.briefs?.findLast(b => b.kind === 'draft');
  if (!draft || String(draft.edition) !== request.fields.edition) return null;
  const { audience, problem, promise, exclusions } = draft.values;
  return {
    title: task.title, destination: board.shared.projects[task.p],
    brief: { edition: draft.edition, audience, problem, promise, exclusions,
      outcomes: draft.outcomes.map(({label, proof, verifier}) => ({label, proof, verifier})) },
  };
}

export function briefJobs(store, runs) {
  // Worker codes are separate from caller codes and never stored on disk.
  const tickets = new Map();
  function expire() {
    for (const [id, ticket] of tickets) if (ticket.deadline <= Date.now()) tickets.delete(id);
    runs.expire();
  }
  function stop(grant) {
    for (const [id, ticket] of tickets) {
      if (grant && ticket.grant !== grant) continue;
      tickets.delete(id);
      if (!ticket.result && ticket.deadline > Date.now()) runs.advance(ticket.grant, ticket.job, 'failed', null, 'Worker access ended');
    }
  }
  function preview(owner, grant, job) {
    const { request, receipt, policy } = runs.inspect(owner, grant, job);
    check(request.action === 'brief.review' && request.approver === owner.id,
      'Only the requesting connection’s owner can review this brief.', 403);
    const board = store.read(owner);
    const selected = selection(board, request);
    return {
      receipt, task: Number(request.fields.task), revision: Number(request.fields.revision),
      stale: !selected || String(board.revision) !== request.fields.revision,
      caller: policy.caller, expires: policy.expires, worker,
      title: 'Brief unavailable', brief: null, ...selected,
    };
  }
  function accept(owner, key, grant, job, revision, reason) {
    expire();
    const item = preview(owner, grant, job);
    if (item.receipt.status !== 'pending approval') return item.receipt;
    check(!item.stale && item.revision === revision, 'Review the current brief first.', 409);
    const policy = runs.manage(owner, 'inspect', grant);
    const workerCode = token();
    const receipt = runs.approveAndStart(grant, job, owner, reason);
    tickets.set(digest(workerCode), {
      session: digest(key), issuer: owner.id, generation: policy.generation, grant, job,
      deadline: receipt.deadline,
    });
    return { ...receipt, workerCode };
  }
  function exchange(code, raw) {
    expire();
    const ticket = tickets.get(digest(code));
    check(ticket, 'Worker access ended.', 403);
    const data = message.parse(raw);
    const owner = store.sessionByHash(ticket.session);
    check(owner?.role === 'owner' && owner.id === ticket.issuer && data.workspace === store.workspace,
      'Worker access ended.', 403);
    const { grant, job, deadline } = ticket;
    const policy = runs.manage(owner, 'inspect', grant);
    check(!policy.pausedAll && policy.state === 'active' && policy.generation === ticket.generation,
      'Worker access ended.', 403);
    if (data.command === 'complete') {
      check(ticket.attempt && ticket.attempt === data.attempt && job === data.job,
        'Use the assigned attempt.', 409);
      check(new Set(data.missing).size === data.missing.length, 'Report each field once.');
      const result = data.missing.length ? 'Missing: ' + data.missing.join(', ') : 'No missing fields';
      if (ticket.result) {
        check(result === ticket.result, 'This attempt already finished.', 409);
      } else {
        const item = preview(owner, grant, job);
        check(item.receipt.status === 'running', 'This review ended.', 409);
        const receipt = runs.advance(grant, job, item.stale ? 'failed' : 'succeeded', null,
          item.stale ? 'Brief changed' : result);
        if (receipt.status !== 'succeeded') tickets.delete(digest(code));
        check(receipt.status === 'succeeded', 'The brief changed or the review expired.', 409);
        ticket.result = result;
      }
      return { version: 1, job, status: 'succeeded' };
    }
    check(!ticket.attempt, 'This review was already claimed.', 409);
    const item = preview(owner, grant, job);
    check(item.receipt.status === 'running', 'This review ended.', 409);
    if (item.stale) {
      tickets.delete(digest(code));
      runs.advance(grant, job, 'failed', null, 'Brief changed');
      check(false, 'The brief changed. Request a new review.', 409);
    }
    ticket.attempt = randomUUID();
    return { version: 1, job, attempt: ticket.attempt, deadline, worker, brief: item.brief };
  }
  return { preview, accept, exchange, stop, expire, validate(board, request) {
    check(selection(board, request), 'Choose the latest saved brief in this project.', 409);
  } };
}
