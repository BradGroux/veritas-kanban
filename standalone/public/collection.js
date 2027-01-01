import { reviewEvidence } from './review.js';
import { productVersion } from './goals.js';
import { readiness } from './deliveries.js';
import { eligible } from './assignments.js';

export const collections = ['Onboarding', 'Support', 'Release'];
export function curator(board, project, accounts, actor) {
  const owner = board.projectInfo?.[project]?.owner;
  const user = accounts.find((a) => a.id === actor);
  return (
    !!user &&
    eligible(user, 'owner') &&
    (owner >= 0 ? accounts[owner]?.id === actor : user.role === 'owner')
  );
}
export function approvedEdition(board, task, accounts) {
  if (!task || task.decision !== 'Approved' || readiness(board, task, accounts)) return;
  const index = task.events.findLastIndex((e) => e[3] === 'decision');
  const event = task.events[index];
  if (
    !event ||
    !/^Approved(?: · |$)/.test(event[1]) ||
    !eligible(accounts[event[0]], 'reviewer') ||
    (task.reviewer >= 0 && task.reviewer !== event[0]) ||
    event[5]?.product !== productVersion(task) ||
    JSON.stringify(event[4]) !== JSON.stringify(reviewEvidence(task))
  )
    return;
  return index;
}
export function guideCopy(guide) {
  return [
    guide.title,
    guide.audience,
    ...guide.steps.map((s) =>
      ['[' + s.time + 's] ' + s.title, s.action, 'Look for “' + s.outcome + '”.', s.note]
        .filter(Boolean)
        .join('\n')
    ),
    'Recording · ' + guide.video,
  ].join('\n\n');
}
export function entries(board, project, collection) {
  const latest = new Map();
  for (const e of board.gallery ?? [])
    if (e.project === project && e.collection === collection) {
      if (e.withdraw) latest.delete(e.task);
      else {
        const previous = board.gallery[e.replaces];
        if (previous && latest.get(previous.task) === previous) latest.delete(previous.task);
        latest.set(e.task, e);
      }
    }
  return latest;
}
// Derive rollback notices from immutable history without storing a second status.
export function restoredEntries(board, project, collection) {
  const seen = new Set(), restored = new Set();
  for (const entry of board.gallery ?? []) {
    if (entry.project !== project || entry.collection !== collection || entry.withdraw) continue;
    const key = entry.task + '/' + entry.edition;
    if (entry.replaces !== undefined && seen.has(key)) restored.add(entry);
    seen.add(key);
  }
  return restored;
}
export function currentTask(board, entry, accounts) {
  const t = board.tasks.find((t) => t.id === entry.task && t.p === entry.project);
  return t &&
    Number.isInteger(entry.edition) &&
    approvedEdition(board, t, accounts) === entry.edition
    ? t
    : undefined;
}
export function validEntry(e) {
  return (
    e &&
    (!Object.hasOwn(e,'replaces') || (!e.withdraw && Number.isSafeInteger(e.replaces) && e.replaces>=0)) &&
    Object.keys(e).filter(k=>k!=='replaces').sort().join(',') ===
      'actor,at,audience,collection,edition,project,task,withdraw' &&
    typeof e.actor === 'string' &&
    typeof e.withdraw === 'boolean' &&
    collections.includes(e.collection) &&
    [e.at, e.project, e.task, e.edition].every((n) => Number.isSafeInteger(n) && n >= 0) &&
    typeof e.audience === 'string' &&
    e.audience.trim().length > 0 &&
    e.audience.length <= 120
  );
}
export function galleryError(old, board, accounts, actor) {
  const before = old?.gallery ?? [],
    after = board.gallery ?? [];
  if (
    !Array.isArray(after) ||
    after.length > 5000 ||
    after.length < before.length ||
    after.length > before.length + 1 ||
    before.some((e, i) => JSON.stringify(e) !== JSON.stringify(after[i]))
  )
    return 'Keep gallery history intact.';
  if (before.length === after.length) return;
  const e = after.at(-1);
  if (
    !validEntry(e) ||
    actor !== e.actor ||
    !curator(old, e.project, accounts, actor) ||
    !curator(board, e.project, accounts, actor)
  )
    return 'Only the project owner can change this collection.';
  const active = entries(old, e.project, e.collection);
  const prior = active.get(e.task);
  if (e.replaces !== undefined) {
    const target = before[e.replaces];
    if (prior || !target || target.task===e.task || active.get(target.task)!==target)
      return 'Check which entry to replace. The collection changed.';
  }
  if (e.withdraw) {
    if (!prior || prior.edition !== e.edition || prior.audience !== e.audience)
      return 'Check the current entry before withdrawing it.';
  } else if (
    !currentTask(old, e, accounts) ||
    !currentTask(board, e, accounts) ||
    (prior?.edition === e.edition && prior.audience === e.audience)
  )
    return 'Select a new approved edition or audience.';
}
