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
// Report the location of omitted metadata, never the values in the archive.
function backupFields(task) {
  const fields = Object.keys(task).filter((key) => !mapped.has(key));
  function omitted(value, path, converted) {
    for (const key of Object.keys(value ?? {}))
      if (!converted.includes(key)) fields.push(path + "." + key);
  }
  for (const [group, converted] of [
    ["subtasks", ["title", "completed"]],
    ["verificationSteps", ["description", "checked"]],
    ["comments", ["author", "timestamp", "text"]],
  ])
    list(task[group]).forEach((item, i) => omitted(item, group + "[" + i + "]", converted));
  omitted(task.dependencies, "dependencies", ["depends_on", "blocks"]);
  omitted(task.timeTracking, "timeTracking", ["totalSeconds"]);
  if (task.timeTracking?.totalSeconds % 60)
    fields.push("timeTracking.totalSeconds");
  return fields;
}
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
  const attachments = [];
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
    for (const metadata of list(t.attachments)) {
      requireValue(metadata && typeof metadata === "object");
      attachments.push({ task, metadata });
    }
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
      sourceType: t.type,
      type: data.types[task.type],
      sourcePriority: t.priority,
      priority: ["Urgent", "High", "Normal", "Low"][task.priority],
      sourceSeconds: seconds,
      minutes: task.minutes,
      discardedSeconds: seconds % 60,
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
      backupFields: backupFields(t),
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
  return {
    data,
    attachments,
    tasks,
    report,
    workspace: [...scopes][0],
    projects: projects.size,
  };
}

// File handles come only from the user's selection. Never resolve an exported path.
export async function attachSelected(plan, files) {
  if (!files.length) return;
  requireValue(
    globalThis.crypto?.subtle,
    "Use HTTPS or localhost to verify attachments.",
  );
  const byName = new Map();
  for (const { task, metadata } of plan.attachments) {
    const { filename } = metadata;
    requireValue(
      typeof filename === "string" && !byName.has(filename),
      "Ambiguous attachment name. Reconcile the backup.",
    );
    byName.set(filename, { task, metadata });
  }
  let total = plan.data.tasks.reduce(
    (sum, t) => sum + (t.sources ?? []).reduce((n, f) => n + f.bytes.length, 0),
    0,
  );
  const approved = [];
  for (const file of files) {
    const entry = byName.get(file.name);
    requireValue(
      entry,
      "Choose each original stored attachment once, using its stored filename.",
    );
    const { task, metadata: m } = entry;
    byName.delete(file.name);
    requireValue(
      m.validationStatus === "valid" &&
        ["active", "archived"].includes(m.retentionStatus ?? "active") &&
        file.size === m.size &&
        file.size > 0 &&
        file.size <= 262144 &&
        typeof m.originalName === "string" &&
        m.originalName.length > 0 &&
        m.originalName.length <= 512 &&
        !/[\/\\\0]/.test(m.originalName),
      "Only verified attachments up to 256 KiB can move. Retain other files in the backup.",
    );
    const bytes = new Uint8Array(await file.arrayBuffer());
    const hash = Array.from(
      new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
      (n) => n.toString(16).padStart(2, "0"),
    ).join("");
    requireValue(
      hash === m.sha256,
      "Attachment checksum mismatch. Check your original files.",
    );
    let binary = "";
    for (let i = 0; i < bytes.length; i += 8192)
      binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    const encoded = btoa(binary);
    total += encoded.length;
    requireValue(total <= 2796204, "The board attachment allowance is full.");
    approved.push({ task, file: { name: m.originalName, bytes: encoded } });
  }
  for (const { task, file } of approved) (task.sources ??= []).push(file);
}

// Deliberately exclude descriptions, transcripts, file bodies and arbitrary legacy fields.
export function reconciliation(plan, phase, revision) {
  const files = new Map();
  for (const { task, metadata } of plan.attachments) {
    if (!files.has(task.id)) files.set(task.id, []);
    files.get(task.id).push({
      id: metadata.id ?? null,
      storedName: metadata.filename,
      name: metadata.originalName,
      sha256: metadata.sha256,
      disposition: plan.selected.has(metadata.filename)
        ? "selected"
        : "backup only",
    });
  }
  return {
    format: "veritas-64-reconciliation",
    version: 1,
    phase,
    sourceWorkspace: plan.workspace,
    backupId: plan.backupId ?? null,
    destination: plan.destination,
    baseRevision: plan.revision,
    committedRevision: revision ?? null,
    capacity: plan.capacity,
    scope:
      "Tasks and selected files only. Compare other records with the private bundle inventory.",
    rows: plan.report.map((row) => {
      const task = plan.tasksById.get(row.source);
      if (!task) return row;
      return {
        ...row,
        disposition: phase === "committed" ? "imported" : phase,
        dependencies: (task.links ?? []).map((link) => "VK-" + link.target),
        attachments: files.get(task.id) ?? [],
        reviewStatus: task.block || null,
      };
    }),
  };
}

// Count UTF-8 bytes of the save envelope, including existing work and selected files.
export function capacity(plan, name, limit) {
  const bytes = new TextEncoder().encode(
    JSON.stringify({
      mutation: "00000000-0000-0000-0000-000000000000",
      revision: plan.revision,
      version: plan.version,
      name,
      data: plan.data,
    }),
  ).length;
  return { bytes, limit, fits: bytes <= limit };
}
