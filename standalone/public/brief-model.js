import { stop } from './workflow.js';
import {projectGoals} from './goals.js';
import { visibleTask } from './links.js';
export const fields = {
  audience: 'Audience',
  problem: 'Problem',
  promise: 'Promise',
  exclusions: 'Exclusions',
  evidence: 'Evidence and date',
  baseline: 'Baseline',
  limits: 'Limits',
  deadline: 'Deadline',
  failure: 'What would count as failure?',
  question: 'Open decision',
  answerer: 'Who can answer?',
  cost: 'Cost',
  impact: 'User impact',
  alternatives: 'Alternatives',
  recovery: 'Recovery',
  data: 'Data ownership',
  load: 'Workload',
  dependencies: 'Dependencies',
  compatibility: 'Compatibility',
  rollback: 'Rollback',
};
export const current = (rows) => rows?.findLast((r) => r.kind === 'draft');
const sameProof = (old,o) => old && old.proof === o.proof && old.goalCheck === o.goalCheck;
export function nextDraft(rows, values, outcomes, actor, workspace, eventCount=0) {
  const prior = current(rows);
  return {
    kind: 'draft',
    edition: (prior?.edition || 0) + 1,
    actor,
    workspace,
    values,
    outcomes: outcomes.map((o) => {
      const old = prior?.outcomes.find((x) => x.id === o.id);
      return {
        ...o,
        id: old?.id ?? crypto.randomUUID(),
        checkId: sameProof(old,o) ? old.checkId : crypto.randomUUID(),
        ...(o.goalCheck ? {since: sameProof(old,o) ? old.since : eventCount} : {}),
      };
    }),
  };
}
export function transition(before, after, actor, workspace, personal, reviewer, board) {
  const rows = before?.briefs ?? [],
    log = after.briefs ?? [];
  if (
    !Array.isArray(log) ||
    log.length !== rows.length + 1 ||
    JSON.stringify(log.slice(0, -1)) !== JSON.stringify(rows)
  )
    return false;
  const row = log.at(-1),
    last = rows.at(-1),
    draft = current(rows);
  if (!before || !visibleTask(board, after) || row.actor !== actor || row.workspace !== workspace)
    return false;
  if (row.kind === 'draft') {
    if (row.edition !== (draft?.edition || 0) + 1) return false;
    const seen = new Set(),
      retired = new Set(rows.flatMap((r) => r.outcomes?.flatMap((o) => [o.id, o.checkId]) ?? []));
    const tasks = new Map(board.tasks.map((t) => [t.id, t]));
    const links=new Map();
    if(row.outcomes.some(o=>o.goalCheck)){
      for(const goal of projectGoals(board.goalEvents).values())
        for(const check of goal.checks.values())links.set(check.id,goal.tasks);
    }
    return row.outcomes.every((o) => {
      const old = draft?.outcomes.find((x) => x.id === o.id);
      if (
        seen.has(o.id) ||
        seen.has(o.checkId) ||
        o.id === o.checkId ||
        (!old && retired.has(o.id))
      )
        return false;
      if(o.goalCheck && (!o.targets.length || !o.targets.every(id=>links.get(o.goalCheck)?.has(id)) ||
        o.since!==(sameProof(old,o)?old.since:(board.goalEvents?.length??0))))return false;
      if(!o.goalCheck&&o.since!==undefined)return false;
      if (sameProof(old,o) ? old.checkId !== o.checkId : retired.has(o.checkId))
        return false;
      seen.add(o.id);
      seen.add(o.checkId);
      return (
        new Set(o.targets).size === o.targets.length &&
        o.targets.every((id) => visibleTask(board, tasks.get(id)))
      );
    });
  }
  if (!draft || row.edition !== draft.edition || draft.workspace !== workspace) return false;
  if (row.kind === 'submit') return last.kind === 'draft' && actor === draft.actor;
  if (last.kind !== 'submit' || !row.reason?.trim()) return false;
  if (personal) return row.kind === 'self';
  return (
    reviewer &&
    actor !== draft.actor &&
    before.reviewer === after.reviewer &&
    before.owner === after.owner &&
    (before.reviewer >= 0 ? before.reviewer : before.owner) === actor &&
    ['accept', 'return'].includes(row.kind)
  );
}
export function preview(board, draft, stages = []) {
  const visible = new Map(board.tasks.filter((t) => visibleTask(board, t)).map((t) => [t.id, t]));
  const groups = { Reuse: [], Create: [], Change: [], 'Needs a decision': [] };
  const levels = new Map();
  const scheduled = new Set();
  function prerequisites(task) {
    return task.links?.filter((l) => l.kind === 'dependsOn' && visible.get(l.target)?.s !== 3) ?? [];
  }
  function order(start) {
    const stack = [[start, 0]],
      path = [],
      done = new Set(),
      seen = new Set();
    let hold;
    while (stack.length) {
      const [id, i] = stack.at(-1),
        t = visible.get(id);
      if (!t) return { reason: 'A prerequisite is unavailable.', blocked: true };
      if (i === 0) {
        if (seen.has(id))
          return { blocked: true, reason:
            'Correct the cycle · ' +
            path
              .slice(path.indexOf(id))
              .concat(id)
              .map((n) => visible.get(n).title)
              .join(' → ')
          };
        if (!hold && t.s !== 3) {
          const halted = stop(t);
          if (t.block) hold = 'Resolve the blocker on ' + t.title + '.';
          else if (t.bin === 'backlog') hold = 'Move ' + t.title + ' out of the backlog.';
          else if (halted) hold = (halted === 'Failed' ? 'Retry the failed step on ' : 'Resume work on ') + t.title + '.';
        }
        seen.add(id);
        path.push(id);
      }
      const link = t.links?.[i];
      if (!link) {
        const level = prerequisites(t).reduce(
          (max, l) => Math.max(max, levels.get(l.target) + 1), 0
        );
        levels.set(id, level);
        done.add(id);
        seen.delete(id);
        path.pop();
        stack.pop();
        continue;
      }
      stack.at(-1)[1]++;
      if (link.kind === 'dependsOn' && !done.has(link.target) && visible.get(link.target)?.s !== 3)
        stack.push([link.target, 0]);
    }
    if (hold) return { reason: hold, blocked: true };
    // Add only fully resolved paths. A partial traversal can end at a hidden task.
    const pending = [start];
    while (pending.length) {
      const id = pending.pop();
      const task = visible.get(id);
      if (scheduled.has(id) || task.s === 3) continue;
      scheduled.add(id);
      (stages[levels.get(id)] ??= []).push(task);
      for (const link of prerequisites(task)) pending.push(link.target);
    }
    if (visible.get(start).s === 3) return { reason: 'Complete' };
    const deps = prerequisites(visible.get(start));
    return { reason: deps.length
      ? 'Wait for ' + deps.map((l) => visible.get(l.target).title).join(', ')
      : 'Can start now' };
  }
  for (const outcome of draft.outcomes) {
    if (!outcome.targets.length)
      groups[outcome.proposal ? 'Create' : 'Needs a decision'].push({
        outcome,
        reason: outcome.proposal ? 'Proposed task' : 'No linked task',
      });
    if (!outcome.targets.length && outcome.proposal)
      (stages[0] ??= []).push({ title: outcome.proposal, proposed: true });
    for (const id of outcome.targets) {
      const task = visible.get(id),
        {reason, blocked} = order(id);
      groups[blocked ? 'Needs a decision' : outcome.change ? 'Change' : 'Reuse'].push({
        outcome,
        task,
        reason,
      });
    }
  }
  return groups;
}

// Project only the fields shown in the plan. Never serialize a linked task or its raw links.
export function planSummary(board, draft) {
  if (!draft) return null;
  const stages = [];
  const groups = preview(board, draft, stages);
  const values = draft.values ?? {};
  const rows = Object.entries(groups).flatMap(([group, items]) =>
    items.map(({outcome, task, reason}) => ({
      group, outcome: outcome.id, label: outcome.label,
      title: task?.title || outcome.proposal || reason,
      owner: task?.owner ?? -1, result: outcome.change || outcome.label,
      reason, proof: outcome.proof, verifier: outcome.verifier,
      recovery: values.rollback || values.recovery || null,
    }))
  );
  return {
    baseline: values.baseline || null,
    openDecision: values.question ? {question: values.question, answerer: values.answerer || null} : null,
    rows,
    stages: stages.map(tasks => tasks.map(task => ({title: task.title, proposed: !!task.proposed}))),
  };
}
