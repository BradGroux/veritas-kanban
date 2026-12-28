import { linkedDraft } from './plan-apply.js';
import { projectGoals, recheckReason } from './goals.js';
import { permissionFor } from './gates.js';
import { visibleTask } from './links.js';

export function outcomeEvidence(board, source, now = Date.now()) {
  const draft = linkedDraft(source);
  if (!draft?.outcomes.length) return [];
  const tasks = new Map(board.tasks.filter((t) => visibleTask(board, t)).map((t) => [t.id, t]));
  const events = board.goalEvents ?? [];
  const positions = new Map(events.map((event, i) => [event.id, i]));
  const checks = new Map();
  const authors = new Map(board.accounts.map((a) => [a.id, a]));
  for (const goal of projectGoals(events).values()) {
    const attached = new Map();
    for (const row of goal.history)
      if (row.kind === 'attach' || row.kind === 'create')
        attached.set(row.task, positions.get(row.id));
    for (const check of goal.checks.values()) {
      const latest = new Map(check.results.map((r) => [r.task, r]));
      checks.set(check.id, { goal, check, latest, attached });
    }
  }
  return draft.outcomes.map((o) => {
    const binding = checks.get(o.goalCheck);
    const evidence = [...new Set(o.targets)].map((id) => {
      const task = tasks.get(id);
      if (!task) return { status: 'Waiting', reason: 'Task unavailable.' };
      const target = { id, title: task.title };
      if (!binding?.goal.tasks.has(id))
        return { ...target, status: 'Waiting', reason: 'Link a current check to this task.' };
      const { goal, check, latest } = binding;
      const result = latest.get(id);
      const start = Math.max(binding.attached.get(id) ?? 0, o.since ?? Infinity);
      const base = { ...target, check: check.title, method: check.method };
      const grant = permissionFor(task, goal, check, board.accounts, now)?.grant;
      if (grant && positions.get(grant.id) >= start) return { ...base, status: 'Excepted', grant };
      if (!result) return { ...base, status: 'Waiting', reason: 'Record a result.' };
      const author = authors.get(result.actor);
      const record = { ...base, result, author: author?.name ?? 'Former member' };
      const reason =
        positions.get(result.id) < start
          ? 'Repeat the check for this brief.'
          : result.source != null && !task.sources?.[result.source]
            ? 'Replace the missing attachment and repeat the check.'
            : recheckReason(task, goal, check, result, author);
      if (reason) return { ...record, status: 'Stale', reason };
      return {
        ...record,
        status:
          result.outcome === 'Passed'
            ? 'Verified'
            : result.outcome === 'Failed'
              ? 'Failed'
              : 'Waiting',
      };
    });
    const status =
      ['Failed', 'Stale', 'Waiting', 'Excepted'].find((s) =>
        evidence.some((e) => e.status === s)
      ) ?? (evidence.length ? 'Verified' : 'Waiting');
    return { label: o.label, status, evidence };
  });
}

export function outcomePanel(board, t) {
  if (!t.briefs?.length) return '';
  const rows = outcomeEvidence(board, t);
  if (!rows.length) return '';
  const count = (status) => rows.filter((r) => r.status === status).length;
  const details = rows
    .map(
      (row) => `<details class="project-guide" data-outcome-state="${row.status}">
    <summary>${esc(row.label)} · ${row.status} ${I('ChevronDown')}</summary>
    <div class="stack">${
      row.evidence
        .map((e) => {
          const r = e.result;
          return `<section class="stack">
        ${e.id != null ? '<div class="wrap">' + btn('open:' + e.id, esc(e.title), '', 'border') + '</div>' : ''}
        ${e.check ? '<p>' + esc(e.check) + ' · ' + esc(e.method) + ' · ' + e.status + '</p>' : ''}
        ${r ? '<small>Attempt ' + r.attempt + ' · Work version ' + (r.product ?? 0) + ' · Check edition ' + r.edition + ' · ' + esc(e.author) + ' · ' + esc(new Date(r.at).toLocaleString()) + '</small><p>' + esc(r.outcome) + ' · ' + esc(r.note) + '</p>' : ''}
        ${e.reason ? '<p>' + esc(e.reason) + '</p>' : ''}
        ${e.grant ? '<p>' + esc(e.grant.note) + ' · Expires ' + esc(new Date(e.grant.expires).toLocaleString()) + '</p>' : ''}
      </section>`;
        })
        .join('') || '<p>Link a task in the brief.</p>'
    }</div></details>`
    )
    .join('');
  return `<section class="stack" data-outcome-report><h2>Outcomes</h2>
    <p>${count('Verified')} of ${rows.length} verified · ${count('Failed')} failed · ${count('Stale')} stale · ${count('Waiting')} waiting · ${count('Excepted')} excepted</p>
    ${count('Failed') ? '<label class="check"><input type="checkbox" data-failures-only><span>Show failures only</span></label>' : ''}
    ${details}</section>`;
}
if (typeof document !== 'undefined')
  document.addEventListener('change', (event) => {
    if (!event.target.matches('[data-failures-only]')) return;
    const report = event.target.closest('[data-outcome-report]');
    for (const row of report.querySelectorAll('[data-outcome-state]'))
      row.hidden = event.target.checked && row.dataset.outcomeState !== 'Failed';
  });

// Only the edition’s direct links are relevant. Never follow a target’s own links.
export function compareImpact(board, source) {
  const draft = linkedDraft(source);
  if (!draft) return [];
  const evidence = outcomeEvidence(board, source);
  const tasks = new Map(board.tasks.filter((t) => visibleTask(board, t)).map((t) => [t.id, t]));
  return draft.outcomes.map((outcome, i) => {
    const actual = [];
    for (const item of evidence[i].evidence) {
      const task = tasks.get(item.id);
      if (!task) continue;
      const documents = (task.sources ?? []).map((file) => file.name);
      if (task.procedure)
        documents.push(task.procedure.name + ' · Edition ' + (task.procedure.version ?? 1));
      const recorded = source.planReceipts?.some(
        (r) =>
          r.edition === draft.edition &&
          r.rows.some(
            (row) =>
              row.task === task.id &&
              row.outcome === outcome.id &&
              !source.planUndos?.some((u) => u.receipt === r.id && u.removed.includes(row.key))
          )
      );
      actual.push({
        title: task.title,
        documents,
        decision: task.decision || 'No decision',
        status: item.status,
        result: task.output || 'No work product',
        recorded: !!recorded,
      });
    }
    return {
      label: outcome.label,
      expected: outcome.change || outcome.proposal || outcome.label,
      actual,
    };
  });
}
