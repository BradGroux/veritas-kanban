import { nextBoardCheck, type Task } from '@veritas-kanban/shared';

const reasons = {
  'waiting-on-feedback': 'Waiting on feedback',
  'technical-snag': 'Technical snag',
  prerequisite: 'Waiting on a prerequisite',
  other: 'Blocked',
};
function currentStep(task: Task, index: Map<string, Task>) {
  if (task.status === 'done' || task.status === 'cancelled') return;
  const dependency = task.blockedBy
    ?.map((id) => index.get(id))
    .find((t) => t && t.status !== 'done')?.title;
  if (task.status === 'blocked') {
    const reason = task.blockedReason;
    return (
      reason?.note?.trim().slice(0, 400) ||
      dependency ||
      (reason && reasons[reason.category]) ||
      'Blocked'
    );
  }
  return dependency || nextBoardCheck(task);
}

/** Search permitted active records only. Return no matching private text or history. */
export function findActiveTasks(
  tasks: Task[],
  query: string,
  projects: Map<string, string>,
  types: Map<string, string>
) {
  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length || words.length > 32 || query.length > 256) return [];
  const active = tasks.filter((t) => !t.deletedAt && (!t.project || projects.has(t.project)));
  const index = new Map(active.map((t) => [t.id, t]));
  const hits = [];
  for (const task of active) {
    const step = currentStep(task, index);
    const text = [
      task.title,
      task.id,
      task.description,
      task.project,
      projects.get(task.project ?? ''),
      task.type,
      types.get(task.type),
      task.sprint,
      task.priority,
      task.status,
      step,
      task.lessonTags?.join(' '),
      task.comments?.map((c) => c.text).join(' '),
      task.outcome?.objective,
      task.importedIssue?.externalId,
      task.importedIssue?.repository,
    ]
      .join(' ')
      .toLowerCase();
    if (words.every((word) => text.includes(word)))
      hits.push({ id: task.id, title: task.title, step, revision: task.revision ?? 1 });
    if (hits.length === 40) break;
  }
  return hits;
}
