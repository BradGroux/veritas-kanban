import { eligible } from './assignments.js';
import { current, preview, fields } from './brief-model.js';
import { visibleTask } from './links.js';

export function linkedDraft(source, draft = current(source.briefs)) {
  if (!draft) return;
  const created = new Map();
  for (const receipt of source.planReceipts ?? []) {
    if (receipt.edition !== draft.edition) continue;
    for (const row of activeRows(source, receipt))
      if (row.created) created.set(row.outcome, row.task);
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
      .flatMap((r) => activeRows(source, r).map((row) => row.key))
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

function ownsPlan(board, task, actor) {
  return visibleTask(board, task) && !task.bin &&
    (task.owner === actor || (task.owner < 0 && current(task.briefs)?.actor === actor));
}
export function applicationProblem(board, task, actor, workspace, personal, edition) {
  const decision = task?.briefs?.at(-1);
  if (!decision) return 'Prepare a brief in Plan first.';
  if (!ownsPlan(board,task,actor))
    return 'Only the task owner or the author of an unassigned brief can apply work.';
  if (decision.kind !== (personal ? 'self' : 'accept') ||
      decision.edition !== edition || decision.workspace !== workspace ||
      current(task.briefs)?.edition !== edition ||
      (!personal && decision.actor !== (task.reviewer >= 0 ? task.reviewer : task.owner)))
    return 'Review the current edition and assignment again.';
  if (!personal && board.accounts && !eligible(board.accounts[decision.actor], 'reviewer'))
    return 'The reviewer no longer has review access. Choose a reviewer and submit a new edition.';
  return null;
}
export function ownsReceipt(board, source, receipt, actor, workspace) {
  return !!receipt && receipt.workspace === workspace &&
    visibleTask(board,source) && !source.bin &&
    (source.owner === actor || (source.owner < 0 && receipt.actor === actor));
}
export function applySelection(board, request, actor, workspace, personal) {
  const { source, edition, selected, id } = request;
  const task = board.tasks.find((t) => t.id === source);
  if (!ownsPlan(board,task,actor))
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
  const problem = applicationProblem(board,task,actor,workspace,personal,edition);
  if (problem) throw Error(problem);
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
      target = proposedTask(next, change.title, task, personal ? actor : -1);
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

export function editionChanges(source) {
  if (!source.briefs?.length) return [];
  const accepted = new Set(
    source.briefs.filter((r) => ['accept', 'self'].includes(r.kind)).map((r) => r.edition)
  );
  const latest = current(source.briefs);
  const prior = source.briefs.findLast(
    (r) => r.kind === 'draft' && r.edition < latest.edition && accepted.has(r.edition)
  );
  if (!prior) return [];
  const before = new Map(linkedDraft(source, prior).outcomes.map((o) => [o.id, o]));
  const rows = [];
  for (const [key, label] of Object.entries(fields)) {
    const from = prior.values[key] ?? '';
    const to = latest.values[key] ?? '';
    if (from !== to)
      rows.push({ label, state: !from ? 'Added' : !to ? 'Removed' : 'Changed', from, to });
  }
  for (const o of latest.outcomes) {
    const old = before.get(o.id);
    before.delete(o.id);
    if (!old) rows.push({ label: o.label, state: 'Added' });
    else if (old.checkId !== o.checkId) rows.push({ label: o.label, state: 'Check changed' });
    else if (
      old.label !== o.label ||
      old.verifier !== o.verifier ||
      old.change !== o.change ||
      old.proposal !== o.proposal ||
      JSON.stringify([...old.targets].sort()) !== JSON.stringify([...o.targets].sort())
    )
      rows.push({ label: o.label, state: 'Changed' });
  }
  for (const o of before.values()) rows.push({ label: o.label, state: 'Removed' });
  return rows;
}

function activeRows(task, receipt) {
  const removed = task.planUndos?.find((u) => u.receipt === receipt.id)?.removed ?? [];
  return receipt.rows.filter((row) => !removed.includes(row.key));
}
function sharedTasks(board) {
  const shared = new Set((board.goalEvents ?? []).map((e) => e.task));
  for (const task of board.tasks) {
    if (task.parent != null) shared.add(task.parent);
    for (const link of task.links ?? []) shared.add(link.target);
    for (const draft of task.briefs ?? [])
      for (const o of draft.outcomes ?? []) for (const id of o.targets) shared.add(id);
    for (const receipt of task.planReceipts ?? [])
      for (const row of activeRows(task, receipt)) if (!row.created) shared.add(row.task);
  }
  for (const item of board.deliveries ?? [])
    for (const ref of item.plan?.items ?? []) shared.add(ref.id);
  return shared;
}
export function undoPreview(board, source, receipt) {
  const draft = source.briefs.find((r) => r.kind === 'draft' && r.edition === receipt.edition);
  const shared = sharedTasks(board);
  const tasks = new Map(board.tasks.map((t) => [t.id, t]));
  return receipt.rows.map((row) => {
    const t = tasks.get(row.task);
    const outcome = draft.outcomes.find((o) => o.id === row.outcome);
    const result = {
      key: row.key,
      action: 'Keep',
      title: visibleTask(board, t) ? t.title : 'Unavailable task',
    };
    if (!visibleTask(board, t) || t.bin || !outcome) return result;
    if (!row.created) {
      if (!row.added) result.action = 'Unlink';
      return result;
    }
    const initial = proposedTask(row.task, outcome.proposal, source);
    initial.checks.push([outcome.proof, false]);
    // A personal board gives new tasks to its owner. Earlier ones had none.
    if (t.owner === receipt.actor &&
        source.briefs.some((r) => r.kind === 'self' && r.edition === receipt.edition))
      initial.owner = receipt.actor;
    const unchanged =
      Object.keys(initial).length === Object.keys(t).length &&
      Object.keys(initial).every((k) => JSON.stringify(initial[k]) === JSON.stringify(t[k]));
    if (unchanged && !shared.has(t.id)) result.action = 'Archive';
    return result;
  });
}
export function undoSelection(board, sourceId, receiptId, actor, workspace) {
  const source = board.tasks.find((t) => t.id === sourceId);
  const receipt = source?.planReceipts?.find((r) => r.id === receiptId);
  if (!ownsReceipt(board,source,receipt,actor,workspace))
    throw Error('Check the assignment and applied edition.');
  const prior = source.planUndos?.find((u) => u.receipt === receiptId);
  if (prior) return { tasks: board.tasks, undo: prior };
  const actions = undoPreview(board, source, receipt);
  const tasks = structuredClone(board.tasks);
  const byId = new Map(tasks.map((t) => [t.id, t]));
  const removed = [];
  for (const [index, row] of actions.entries()) {
    if (row.action === 'Keep') continue;
    if (row.action === 'Archive') byId.get(receipt.rows[index].task).bin = 'archive';
    removed.push(row.key);
  }
  if (!removed.length) throw Error('No unchanged additions can be undone.');
  const undo = { actor, receipt: receiptId, removed };
  (byId.get(sourceId).planUndos ??= []).push(undo);
  return { tasks, undo };
}

function proposedTask(id, title, task, owner = -1) {
  return {
    id,
    title,
    p: task.p,
    type: task.type,
    priority: 2,
    owner,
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
}

// Called only for existing tasks on a revision-checked save. Transfers start fresh.
export const planningHistory = ['briefs', 'planReceipts', 'planUndos'];
export function preservePersonalHistory(old, board) {
  if (!old) return;
  for (const k of ['workNotes', 'gallery', 'goalEvents', 'deliveries', 'procedureDrafts']) {
    if (board[k] === undefined && old[k] !== undefined) board[k] = old[k];
  }
  const tasks = new Map(board.tasks.map((t) => [t.id, t]));
  for (const prior of old.tasks) {
    const current = tasks.get(prior.id);
    for (const field of planningHistory) {
      const history = prior[field];
      if (!history?.length) continue;
      if (!current) return 'Archive tasks to keep their planning history.';
      if (current[field] === undefined) current[field] = history;
      else if (
        !Array.isArray(current[field]) ||
        history.length > current[field].length ||
        history.some((item, i) => JSON.stringify(item) !== JSON.stringify(current[field][i]))
      )
        return 'Keep earlier plan editions and decisions. Open the latest version to make a change.';
    }
  }
}
