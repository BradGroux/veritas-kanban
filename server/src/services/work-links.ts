import type { Task, WorkLinkV1, WorkLinksV1 } from '@veritas-kanban/shared';
import { NotFoundError, ValidationError } from '../middleware/error-handler.js';

// Normalize old one-sided records and reverse indexes into dependent -> prerequisite.
export function dependencyGraph(tasks: Task[]) {
  const graph = new Map(
    tasks.map((t) => [
      t.id,
      new Set([...(t.dependencies?.depends_on ?? []), ...(t.blockedBy ?? [])]),
    ])
  );
  for (const t of tasks) for (const id of t.dependencies?.blocks ?? []) graph.get(id)?.add(t.id);
  return graph;
}

export function assertAcyclic(
  graph: ReturnType<typeof dependencyGraph>,
  source: string,
  targets: string[]
) {
  const seen = new Set<string>();
  const stack = [...targets];
  while (stack.length) {
    const id = stack.pop();
    if (id === undefined) break;
    if (id === source) throw new ValidationError('Adding this dependency would create a cycle');
    if (seen.has(id)) continue;
    seen.add(id);
    for (const next of graph.get(id) ?? []) stack.push(next);
  }
}

/** Pass only active tasks readable by this principal. No unresolved counts or placeholders. */
export function workLinks(tasks: Task[], taskId: string): WorkLinksV1 {
  const task = tasks.find((t) => t.id === taskId);
  if (!task) throw new NotFoundError('Task not found');
  const graph = dependencyGraph(tasks);
  const links = new Map<string, WorkLinkV1>();
  function add(kind: WorkLinkV1['kind'], targetId: string) {
    if (!targetId) return;
    const pair =
      kind === 'supports'
        ? ['requirement', targetId, taskId]
        : kind === 'blocks'
          ? ['depends_on', targetId, taskId]
          : [kind, taskId, targetId];
    const id = 'v1.' + Buffer.from(JSON.stringify(pair)).toString('base64url');
    links.set(id, { version: 1, workspaceId: 'local', id, taskId, kind, targetId });
  }
  for (const [id, edges] of graph) {
    if (graph.get(taskId)?.has(id)) add('depends_on', id);
    if (edges.has(taskId)) add('blocks', id);
  }
  for (const other of tasks) {
    if (task.outcome?.relatedTaskIds.includes(other.id)) add('requirement', other.id);
    if (other.outcome?.relatedTaskIds.includes(taskId)) add('supports', other.id);
  }
  for (const a of task.attempts ?? []) add('attempt', a.id);
  if (task.attempt) add('attempt', task.attempt.id);
  for (const check of task.verificationSteps ?? []) add('check', check.id);
  for (const commit of task.commitEvidence ?? []) if (!commit.unlinked) add('commit', commit.id);
  return {
    version: 1,
    taskId,
    links: [...links.values()].sort((a, b) => a.id.localeCompare(b.id)),
  };
}

export function editPair(
  task: Task,
  target: Task,
  kind: 'depends_on' | 'blocks' | 'both',
  remove: boolean,
  all: Task[]
) {
  const graph = dependencyGraph(all);
  if (!remove) {
    const [source, destination] = kind === 'blocks' ? [target.id, task.id] : [task.id, target.id];
    assertAcyclic(graph, source, [destination]);
  }
  function edit(current: Task, other: string, forward: boolean) {
    const dependencies = { ...current.dependencies };
    let blockedBy = current.blockedBy;
    let changed = false;
    for (const direction of ['depends_on', 'blocks'] as const) {
      if (kind !== 'both' && (direction === kind) !== forward) continue;
      const ids = dependencies[direction] ?? [];
      if (ids.includes(other) === remove) {
        dependencies[direction] = remove ? ids.filter((id) => id !== other) : [...ids, other];
        changed = true;
      }
      if (remove && direction === 'depends_on' && blockedBy?.includes(other)) {
        blockedBy = blockedBy.filter((id) => id !== other);
        changed = true;
      }
    }
    return changed
      ? {
          ...current,
          ...(current.review?.human ? { review: undefined } : {}),
          ...(current.attempt ? { staleProofAttemptId: current.attempt.id } : {}),
          dependencies,
          blockedBy,
          revision: (current.revision ?? 1) + 1,
          updated: new Date().toISOString(),
        }
      : current;
  }
  return [edit(task, target.id, true), edit(target, task.id, false)] as const;
}
