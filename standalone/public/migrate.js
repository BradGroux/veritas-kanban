// Only explicitly mapped fields cross the boundary. Never replay legacy events as new decisions.
import { linkError } from "./links.js";
export const migrationLimit = 64 * 1024 * 1024;
function requireValue(value, message = "Check the 6.4 task export.") {
  if (!value) throw Error(message);
}
function text(value) {
  requireValue(
    typeof value === "string" && !value.includes("\0") && value.trim(),
  );
  return value;
}
function list(value) {
  requireValue(value == null || Array.isArray(value));
  return value ?? [];
}
const mapped = new Set(
  "id title description project type status priority subtasks verificationSteps dependencies blockedBy timeTracking comments".split(
    " ",
  ),
);
export function planMigration(board, raw) {
  requireValue(
    new TextEncoder().encode(raw).length <= migrationLimit,
    "Use a 6.4 export up to 64 MiB.",
  );
  let rows;
  try {
    rows = JSON.parse(raw.replace(/^\uFEFF/, ""));
  } catch {
    throw Error("Choose tasks.json from the 6.4 export.");
  }
  requireValue(
    Array.isArray(rows) && rows.length,
    "Choose the nonempty data/sqlite/tasks.json file.",
  );
  const data = structuredClone(board),
    tasks = [],
    report = [],
    ids = new Map(),
    edges = new Map(),
    projects = new Map(),
    scopes = new Set();
  const names = new Set(data.projects.map((p) => p.toLowerCase()));
  const known = new Set(data.tasks.map((t) => t.legacyId).filter(Boolean));
  let next = data.tasks.reduce((n, t) => Math.max(n, t.id), 0);
  function project(name) {
    if (!projects.has(name)) {
      const label = "6.4 · " + (name ?? "Unassigned");
      requireValue(
        !names.has(label.toLowerCase()),
        "Project name collision. Use a fresh destination.",
      );
      names.add(label.toLowerCase());
      projects.set(name, data.projects.push(label) - 1);
    }
    return projects.get(name);
  }
  function type(name) {
    const i = data.types.findIndex(
      (t) => t.toLowerCase() === name.toLowerCase(),
    );
    if (i >= 0) return i;
    data.order?.push(data.types.length);
    return data.types.push(name) - 1;
  }
  for (const row of rows) {
    requireValue(
      row &&
        typeof row.task_json === "string" &&
        ["active", "archived", "backlog"].includes(row.storage_state),
      "Select 6.4 data/sqlite/tasks.json, not a task list or database.",
    );
    scopes.add(text(row.workspace_id));
    requireValue(scopes.size === 1, "Export one workspace at a time.");
    requireValue(
      /^task_[a-zA-Z0-9_-]+$/.test(text(row.id)) && !ids.has(row.id),
      "Invalid or duplicate source ID.",
    );
    ids.set(row.id, null);
    if (row.deleted_at != null) {
      report.push({
        source: row.id,
        disposition: "Deleted · retained only in backup",
      });
      continue;
    }
    requireValue(!known.has(row.id), "Already imported. No tasks changed.");
    let t;
    try {
      t = JSON.parse(row.task_json);
    } catch {
      throw Error("Invalid task JSON for " + row.id);
    }
    requireValue(
      t?.id === row.id &&
        t.title === row.title &&
        t.status === row.status &&
        t.type === row.type &&
        t.priority === row.priority &&
        (t.project ?? null) === (row.project ?? null),
      "Source columns disagree for " + row.id,
    );
    requireValue(!t.deletedAt, "Resolve inconsistent deletion state in 6.4.");
    const checks = [
      ...list(t.subtasks).map((c) => [text(c.title), c.completed]),
      ...list(t.verificationSteps).map((c) => [text(c.description), c.checked]),
    ];
    requireValue(checks.every((c) => typeof c[1] === "boolean"));
    const priority = ["critical", "high", "medium", "low"].indexOf(t.priority);
    const seconds = t.timeTracking?.totalSeconds ?? 0;
    requireValue(
      priority >= 0 &&
        Number.isFinite(seconds) &&
        seconds >= 0 &&
        typeof t.description === "string",
    );
    const comments = list(t.comments).map(
      (c) => text(c.timestamp) + " · " + text(c.author) + "\n" + text(c.text),
    );
    const status = text(t.status);
    const s =
      status === "done" && checks.every((c) => c[1])
        ? 3
        : status === "in-progress"
          ? 1
          : 0;
    const notes = [
      "6.4 · " + row.id + " · " + status,
      t.description,
      ...comments,
    ];
    const task = {
      id: ++next,
      legacyId: t.id,
      p: project(t.project ? text(t.project) : null),
      type: type(text(t.type)),
      title: text(t.title),
      desc: notes.filter(Boolean).join("\n\n"),
      priority,
      s,
      owner: -1,
      reviewer: -1,
      date: "",
      minutes: Math.floor(seconds / 60),
      checks,
      events: [],
      output: "",
      bin:
        row.storage_state === "archived"
          ? "archive"
          : row.storage_state === "backlog"
            ? "backlog"
            : "",
    };
    if (
      status === "blocked" ||
      status === "cancelled" ||
      !["todo", "in-progress", "done"].includes(status) ||
      (status === "done" && s !== 3)
    )
      task.block = "Review 6.4 status · " + status;
    ids.set(t.id, task);
    tasks.push(task);
    edges.set(task, {
      needs: [...list(t.blockedBy), ...list(t.dependencies?.depends_on)],
      blocks: list(t.dependencies?.blocks),
    });
    report.push({
      source: t.id,
      target: "VK-" + task.id,
      project: data.projects[task.p],
      title: task.title,
      from: status,
      to: task.block
        ? "To do · blocked"
        : s === 3
          ? "Done"
          : s
            ? "In progress"
            : "To do",
      area: task.bin || "board",
      comments: comments.length,
      checks: checks.length,
      backupFields: Object.keys(t).filter((k) => !mapped.has(k)),
    });
  }
  function depend(from, to) {
    requireValue(
      from && to,
      "A prerequisite is missing or deleted. Reconcile the source before importing.",
    );
    const links = (from.links ??= []);
    if (!links.some((l) => l.target === to.id))
      links.push({ v: 1, kind: "dependsOn", target: to.id });
  }
  for (const [task, { needs, blocks }] of edges) {
    for (const id of needs) depend(task, ids.get(id));
    for (const id of blocks) depend(ids.get(id), task);
  }
  data.tasks.push(...tasks);
  const error = linkError(data);
  requireValue(!error, error);
  requireValue(
    new TextEncoder().encode(JSON.stringify(data)).length <
      8 * 1024 * 1024 - 1024,
    "Converted board exceeds the save limit. Keep the original workspace.",
  );
  return {
    data,
    tasks,
    report,
    workspace: [...scopes][0],
    projects: projects.size,
  };
}
