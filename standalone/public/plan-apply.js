import { current, preview } from './brief-model.js';
import { visibleTask } from './links.js';

export function linkedDraft(source) {
  const draft = current(source.briefs);
  if (!draft) return;
  const created = new Map();
  for (const receipt of source.planReceipts ?? []) {
    if (receipt.edition !== draft.edition) continue;
    for (const row of receipt.rows) if (row.created) created.set(row.outcome, row.task);
  }
  return {
    ...draft,
    outcomes: draft.outcomes.map((o) =>
      created.has(o.id) ? { ...o, targets: [created.get(o.id)], proposal: '' } : o
    ),
  };
}

export function options(board, source) {
  const draft = current(source.briefs);
  if (!draft) return [];
  const applied = new Set(
    (source.planReceipts ?? [])
      .filter((r) => r.edition === draft.edition)
      .flatMap((r) => r.rows.map((row) => row.key))
  );
  const result = [];
  for (const [group, items] of Object.entries(preview(board, draft))) {
    if (group === 'Needs a decision') continue;
    for (const { task, outcome } of items) {
      const key = outcome.id + '/' + (task?.id ?? 'new');
      if (applied.has(key)) continue;
      if (task && outcome.change && (task.s === 3 || task.s === 2)) continue;
      result.push({
        key,
        task: task?.id ?? null,
        outcome: outcome.id,
        check: outcome.checkId,
        label: outcome.label,
        title: task?.title ?? outcome.proposal,
        add: task ? outcome.change : outcome.proof,
      });
    }
  }
  return result;
}

export function applySelection(board, request, actor, workspace, personal) {
  const { source, edition, selected, id } = request;
  const task = board.tasks.find((t) => t.id === source);
  const decision = task?.briefs?.at(-1);
  if (
    !visibleTask(board, task) ||
    task.bin ||
    !(task.owner === actor || (task.owner < 0 && current(task.briefs)?.actor === actor))
  )
    throw Error('Only the task owner or the author of an unassigned brief can apply work.');
  if (!Array.isArray(selected) || !selected.length || new Set(selected).size !== selected.length)
    throw Error('Select each change once.');
  const prior = task.planReceipts?.find((r) => r.id === id);
  if (prior) {
    if (
      prior.actor !== actor ||
      prior.workspace !== workspace ||
      prior.edition !== edition ||
      JSON.stringify(prior.selected) !== JSON.stringify(selected)
    )
      throw Error('This request already has a different selection.');
    return { tasks: board.tasks, receipt: prior };
  }
  if (
    !decision ||
    decision.kind !== (personal ? 'self' : 'accept') ||
    decision.edition !== edition ||
    decision.workspace !== workspace ||
    current(task.briefs)?.edition !== edition ||
    (!personal && decision.actor !== (task.reviewer >= 0 ? task.reviewer : task.owner))
  )
    throw Error('Review the current edition and assignment again.');
  const available = new Map(options(board, task).map((o) => [o.key, o]));
  const tasks = structuredClone(board.tasks);
  const byId = new Map(tasks.map((t) => [t.id, t]));
  let next = tasks.reduce((n, t) => Math.max(n, t.id), 0);
  const rows = selected.map((key) => {
    const change = available.get(key);
    if (!change) throw Error('Work changed. Open a fresh preview.');
    const created = change.task === null;
    let target = byId.get(change.task);
    if (created) {
      if (!Number.isSafeInteger(++next) || !change.title.trim())
        throw Error('Check the proposed task.');
      target = {
        id: next,
        title: change.title,
        p: task.p,
        type: task.type,
        priority: 2,
        owner: -1,
        reviewer: -1,
        s: 0,
        minutes: 0,
        bin: '',
        date: '',
        desc: '',
        checks: [],
        events: [],
        output: '',
      };
      tasks.unshift(target);
    }
    const added = !!change.add && !target.checks.some(([label]) => label === change.add);
    if (added) target.checks.push([change.add, false]);
    return { key, task: target.id, created, added, outcome: change.outcome, check: change.check };
  });
  const receipt = { id, actor, workspace, edition, selected: [...selected], rows };
  (byId.get(source).planReceipts ??= []).push(receipt);
  return { tasks, receipt };
}
