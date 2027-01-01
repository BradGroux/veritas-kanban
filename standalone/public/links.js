// The workspace and source task scope every link. Targets never carry a workspace selector.
export const linkKinds = Object.freeze({
  dependsOn: ["Depends on", "Required by"],
  related: ["Related to", "Related to"],
  verifies: ["Verifies", "Verified by"],
});
export function visibleTask(board, t) {
  return !!t && t.bin !== "archive" && !board.archived?.includes(t.p);
}
export function linkError(board) {
  const pending = new Map(board.tasks.map((t) => [t.id, 0])),
    edges = new Map();
  if (pending.size !== board.tasks.length) return "Duplicate task ID.";
  const children = new Map(),
    byId = new Map(board.tasks.map((t) => [t.id, t]));
  for (const t of board.tasks)
    if (t.parent != null) {
      const parent = byId.get(t.parent);
      if (!parent || parent.parent != null || parent.id === t.id)
        return "Choose a top-level parent task.";
      if (!children.has(t.parent)) children.set(t.parent, []);
      children.get(t.parent).push(t.id);
    }
  const pairs = new Set();
  for (const task of board.tasks) {
    if (
      task.priority != null &&
      (!Number.isInteger(task.priority) ||
        task.priority < 0 ||
        task.priority > 3)
    )
      return "Invalid priority.";
    if (task.costCents != null && (!Number.isSafeInteger(task.costCents) ||
        task.costCents < 0 || task.costCents > 99999999999))
      return "Enter a task cost between 0 and 999999999.99 USD.";
    const targets = new Set(),
      seen = new Set();
    if (task.links !== undefined && !Array.isArray(task.links))
      return "Invalid links.";
    for (const child of children.get(task.id) ?? []) targets.add(child);
    for (const link of task.links ?? []) {
      if (
        link?.v !== 1 ||
        typeof link.kind !== "string" ||
        !Object.hasOwn(linkKinds, link.kind) ||
        !Number.isSafeInteger(link.target) ||
        Object.keys(link).length !== 3
      )
        return "Invalid task link.";
      if (!pending.has(link.target) || link.target === task.id)
        return "Choose another task in this workspace.";
      const key = link.kind + ":" + link.target;
      if (seen.has(key)) return "These tasks are already linked.";
      seen.add(key);
      if (link.kind === "related") {
        const pair = [task.id, link.target].sort((a, b) => a - b).join(":");
        if (pairs.has(pair)) return "These tasks are already linked.";
        pairs.add(pair);
      }
      if (link.kind === "dependsOn") {
        targets.add(link.target);
      }
    }
    for (const target of targets) pending.set(target, pending.get(target) + 1);
    edges.set(task.id, targets);
  }
  // Iterative topological sort also handles long imported dependency chains.
  const ready = [];
  for (const [id, n] of pending) if (!n) ready.push(id);
  for (const id of ready)
    for (const target of edges.get(id)) {
      const n = pending.get(target) - 1;
      pending.set(target, n);
      if (!n) ready.push(target);
    }
  return ready.length === pending.size
    ? null
    : "This link would create a dependency cycle.";
}
export function connections(board, id) {
  const tasks = new Map(board.tasks.map((t) => [t.id, t]));
  if (!visibleTask(board, tasks.get(id))) return [];
  const rows = [];
  for (const source of board.tasks) {
    if (!visibleTask(board, source)) continue;
    for (const link of source.links ?? []) {
      if (source.id !== id && link.target !== id) continue;
      const target = tasks.get(link.target);
      if (!visibleTask(board, target)) continue;
      const reverse = source.id !== id;
      const other = reverse ? source : target;
      rows.push({
        ...link,
        source: source.id,
        title: other.title,
        other: other.id,
        label: linkKinds[link.kind][+reverse],
      });
    }
  }
  return rows;
}
export function updateLink(board, source, link, add) {
  const from = board.tasks.find((t) => t.id === source);
  const to = board.tasks.find((t) => t.id === link.target);
  if (!visibleTask(board, from) || !visibleTask(board, to))
    return "Task unavailable.";
  const before = from.links || [];
  const same = (x) => x.kind === link.kind && x.target === link.target;
  if (add === before.some(same)) return null;
  const links = add ? [...before, link] : before.filter((x) => !same(x));
  const error = linkError({
    ...board,
    tasks: board.tasks.map((t) => (t === from ? { ...t, links } : t)),
  });
  if (!error) from.links = links;
  return error;
}

// A pin belongs to the project where it was made, even if the task later moves.
export function prunePins(profile, board) {
  if (!profile.pins?.length) return false;
  const projects = new Map(
    board.tasks.filter((t) => visibleTask(board, t)).map((t) => [t.id, t.p]),
  );
  const seen = new Set();
  const kept = profile.pins.filter(({ id, p }) => {
    if (projects.get(id) !== p || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
  if (kept.length === profile.pins.length) return false;
  profile.pins = kept;
  return true;
}

export function waitingOn(t, rows, board) {
  return (t.links ?? [])
    .filter((l) => l.kind === "dependsOn")
    .map((l) => rows.get(l.target))
    .filter((r) => visibleTask(board, r) && r.s !== 3);
}
export function advanceIssue(
  board,
  t,
  destination,
  rows = new Map(board.tasks.map((r) => [r.id, r])),
  parents,
) {
  if (destination <= t.s) return;
  const waiting = waitingOn(t, rows, board);
  if (waiting.length)
    return (
      "Complete " + waiting.map((r) => "VK-" + r.id).join(", ") + " first."
    );
  if (
    destination === 3 &&
    (parents
      ? parents.has(t.id)
      : board.tasks.some(
          (r) => r.parent === t.id && r.s !== 3 && visibleTask(board, r),
        ))
  )
    return "Complete the subtasks first.";
}
export function dependencyError(old, board) {
  const before = new Map(old?.tasks.map((r) => [r.id, r])),
    rows = new Map(board.tasks.map((r) => [r.id, r]));
  const parents = new Set(
    board.tasks
      .filter((r) => r.parent != null && r.s !== 3 && visibleTask(board, r))
      .map((r) => r.parent),
  );
  for (const t of board.tasks) {
    const prior = before.get(t.id);
    if (t.parent != null && !prior && rows.get(t.parent)?.s === 3)
      return "Reopen the parent first.";
    if (!prior || t.s <= prior.s) continue;
    const issue = advanceIssue(board, { ...t, s: prior.s }, t.s, rows, parents);
    if (issue) return issue;
  }
}

// Disambiguate identical titles and issue numbers without opening the tracker.
export function issueLabel(task) {
  const ref = task?.importRef;
  if (!ref) return "";
  if (ref.origin === "github") return "GitHub · " + ref.repo + "#" + ref.externalId;
  return (ref.origin === "jira" ? "Jira" : "Linear") + " · " + ref.externalId;
}

export function destinationLabel(board, task) {
  return [board.projects[task.p], "VK-" + task.id, issueLabel(task), task.title]
    .filter(Boolean).join(" · ");
}
