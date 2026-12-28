import { visibleTask } from "./links.js";

// Shared by SQLite and the offline board. Only new entries may change state.
// Replaying the ordered log binds each result to the wording in effect then.
const fields = {
  create: ["title"],
  revise: ["goal", "title"],
  attach: ["goal"],
  detach: ["goal"],
  add: ["goal", "title", "method"],
  edit: ["goal", "check", "title", "method"],
  allow: ["goal", "check", "revision", "edition", "product", "scope"],
  waive: ["goal", "check", "permission", "note", "expires", "role"],
  revoke: ["goal", "check", "permission"],
  record: ["goal", "check", "outcome", "note", "revision", "edition"],
};
export const referenceKinds = ["Commit", "Pull request", "Test", "Build"];
export function validReference(value) {
  if (
    typeof value !== "string" ||
    value.length > 2048 ||
    !/^https?:\/\//i.test(value)
  )
    return false;
  try {
    const url = new URL(value);
    return (
      !url.username &&
      !url.password &&
      ["http:", "https:"].includes(url.protocol)
    );
  } catch {
    return false;
  }
}
export const methods = ["Human review", "Test", "Artifact", "Other"];
const uuid = (value) =>
  typeof value === "string" &&
  /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(value);
const validText = (text, max) =>
  typeof text === "string" &&
  text.trim() === text &&
  text.length > 0 &&
  text.length <= max;

export function productVersion(t) {
  return typeof t.output === "string" && t.output.trim()
    ? (t.versions?.length || 0) + 1
    : 0;
}
export function projectGoals(events = []) {
  const attempts = new Map(),
    goals = new Map(),
    ids = new Set();
  for (const row of events) {
    if (
      !row ||
      typeof row.kind !== "string" ||
      !Object.hasOwn(fields, row.kind)
    )
      return;
    const { id, kind, task, actor, at, title, method } = row;
    const keys = ["id", "kind", "actor", "at", "task", ...fields[kind]];
    if (kind === "record" && Object.hasOwn(row, "run")) {
      if (typeof row.run !== "string" || !/^[a-f0-9]{64}$/.test(row.run))
        return;
      keys.push("run");
    }
    if (kind === "record" && Object.hasOwn(row, "source")) {
      if (!Number.isSafeInteger(row.source) || row.source < 0) return;
      keys.push("source");
    }
    if (kind === "record" && Object.hasOwn(row, "references")) {
      if (
        !row.references ||
        typeof row.references !== "object" ||
        Array.isArray(row.references) ||
        !Object.keys(row.references).length ||
        Object.entries(row.references).some(
          ([kind, url]) =>
            !referenceKinds.includes(kind) || !validReference(url),
        )
      )
        return;
      keys.push("references");
    }
    if (kind === "record" && Object.hasOwn(row, "product")) {
      if (!Number.isSafeInteger(row.product) || row.product < 0) return;
      keys.push("product");
    }
    if (
      Object.keys(row).length !== keys.length ||
      keys.some((key) => !Object.hasOwn(row, key)) ||
      !uuid(id) ||
      ids.has(id) ||
      !uuid(actor) ||
      !Number.isSafeInteger(at) ||
      at < 0 ||
      at > 8640000000000000 ||
      !Number.isSafeInteger(task) ||
      task < 0 ||
      (keys.includes("title") && !validText(title, 1000)) ||
      (keys.includes("method") && !methods.includes(method))
    )
      return;
    ids.add(id);
    if (kind === "create") {
      goals.set(id, {
        id,
        title,
        revision: 1,
        tasks: new Set([task]),
        checks: new Map(),
        history: [row],
      });
      continue;
    }
    const goal = goals.get(row.goal);
    if (!goal || goal.tasks.has(task) === (kind === "attach")) return;
    goal.history.push(row);
    const check = goal.checks.get(row.check);
    switch (kind) {
      case "attach":
        goal.tasks.add(task);
        break;
      case "detach":
        if (goal.tasks.size === 1) return;
        goal.tasks.delete(task);
        break;
      case "revise":
        if (goal.title === title) return;
        goal.title = title;
        goal.revision++;
        break;
      case "add":
        goal.checks.set(id, { id, title, method, edition: 1, results: [] });
        break;
      case "edit":
        if (!check || (check.title === title && check.method === method))
          return;
        check.title = title;
        check.method = method;
        check.edition++;
        break;
      case "allow":
      case "waive":
      case "revoke": {
        if (!check || check.method !== "Human review") return;
        const permission = checkPermission(
          goal,
          check,
          task,
          goal.history.length - 1,
        );
        if (kind === "allow") {
          if (
            row.revision !== goal.revision ||
            row.edition !== check.edition ||
            !Number.isSafeInteger(row.product) ||
            row.product < 1 ||
            typeof row.scope !== "string"
          )
            return;
        } else {
          if (!permission || row.permission !== permission.id) return;
          if (
            kind === "waive" &&
            (permission.grant ||
              !validText(row.note, 1000) ||
              !["admin", "owner"].includes(row.role) ||
              !Number.isSafeInteger(row.expires) ||
              row.expires <= at ||
              row.expires > at + 86400000)
          )
            return;
        }
        break;
      }
      case "record":
        if (
          !check ||
          !["Passed", "Failed", "Cancelled"].includes(row.outcome) ||
          !validText(row.note, 4000) ||
          row.revision !== goal.revision ||
          row.edition !== check.edition
        )
          return;
        // Number retries in append order, independently for each task and check.
        const key = task + "/" + check.id;
        const attempt = (attempts.get(key) || 0) + 1;
        attempts.set(key, attempt);
        check.results.push({
          attempt,
          ...row,
          objective: goal.title,
          title: check.title,
          method: check.method,
        });
        break;
    }
  }
  return goals;
}
export function recheckReason(task, goal, check, result, author) {
  if (result.task !== task.id) return "This result belongs to another task.";
  if (result.source != null && !task.sources?.[result.source])
    return "The missing attachment cannot verify this result. Repeat the check and record new evidence.";
  if (result.revision !== goal.revision)
    return "The goal changed. Check the revised goal.";
  if (result.edition !== check.edition)
    return "The check changed. Use its latest instructions.";
  if (task.gate?.proof && !result.product)
    return "This check needs a result on the current work product.";
  if ((result.product ?? 0) !== productVersion(task))
    return "The work product changed. Check the latest version.";
  if (!["owner", "admin", "member"].includes(author?.role))
    return "The recorder no longer has editing access. An editor must repeat this check.";
}
export function goalError(old, board, actor) {
  const before = old?.goalEvents ?? [],
    after = board.goalEvents ?? [];
  if (
    !Array.isArray(after) ||
    after.length < before.length ||
    after.length > before.length + 1 ||
    before.some((r, i) => JSON.stringify(r) !== JSON.stringify(after[i]))
  )
    return "Keep prior goal evidence unchanged.";
  // Only an explicitly cited attachment becomes part of the immutable review log.
  if (before.some((r) => r.source != null)) {
    const prior = new Map(old.tasks.map((t) => [t.id, t])),
      current = new Map(board.tasks.map((t) => [t.id, t]));
    for (const r of before) {
      if (r.source == null) continue;
      const saved = prior.get(r.task)?.sources?.[r.source],
        next = current.get(r.task)?.sources?.[r.source];
      if (saved?.name !== next?.name || saved?.bytes !== next?.bytes)
        return "Keep the exact file cited by the check.";
    }
  }
  if (before.length === after.length) return;
  const next = after.at(-1);
  if (!next || next.actor !== actor || !projectGoals(after))
    return "Review the current goal and check before saving.";
  const target = board.tasks.find((t) => t.id === next.task);
  if (!visibleTask(board, target))
    return "Choose an active task for this goal.";
  if (next.source != null && !target.sources?.[next.source])
    return "Choose a file attached to this task.";
  if (next.kind === "record" && (next.product ?? 0) !== productVersion(target))
    return "Review the current work product before recording evidence.";
}

// Resolve only from the task currently visible to this user.
export function evidenceTrail(board, id) {
  const task = board.tasks.find((t) => t.id === id);
  if (!visibleTask(board, task)) return [];
  const entries = new Map();
  const versions = [...(task.versions || []), task.output];
  for (const goal of projectGoals(board.goalEvents).values()) {
    for (const check of goal.checks.values()) {
      const results = check.results.filter((r) => r.task === task.id);
      for (const result of results) {
        const author = board.accounts.find((a) => a.id === result.actor);
        const artifact = result.product
          ? versions[result.product - 1]
          : undefined;
        const reason = recheckReason(task, goal, check, result, author);
        const status = !goal.tasks.has(task.id)
          ? "Detached"
          : result !== results.at(-1)
            ? "Superseded"
            : reason
              ? "Stale"
              : result.outcome;
        entries.set(result.id, {
          result,
          author: author?.name || "Former member",
          artifact,
          status,
          reason: status === "Stale" ? reason : undefined,
        });
      }
    }
  }
  // Client timestamps are informational. Clock skew cannot reorder retries.
  return (board.goalEvents || [])
    .flatMap((row) => entries.get(row.id) || [])
    .reverse();
}

// The trail is newest first. Count distinct attempts since the last pass,
// stopping at changed instructions or a loss of access to the evidence.
export function repeatedFailures(trail, accounts) {
  const editors = new Set(
    accounts
      .filter((a) => ["owner", "admin", "member"].includes(a.role))
      .map((a) => a.id),
  );
  const groups = new Map();
  for (const { result: r, status } of trail) {
    const key = [r.task, r.goal, r.check].join("/");
    if (!groups.has(key))
      groups.set(key, {
        current: r,
        failed: new Map(),
        closed: status !== "Failed",
      });
    const g = groups.get(key);
    if (g.closed) continue;
    if (
      r.revision !== g.current.revision ||
      r.edition !== g.current.edition ||
      !editors.has(r.actor) ||
      r.outcome === "Passed" ||
      status === "Detached"
    ) {
      g.closed = true;
      continue;
    }
    if (r.outcome !== "Failed") continue;
    const ref = r.run || r.id;
    if (!g.failed.has(ref)) g.failed.set(ref, r);
  }
  return [...groups.values()]
    .filter((g) => g.failed.size > 1)
    .map((g) => [...g.failed.values()]);
}

// A permission can issue one grant. A new result or a changed definition ends it.
export function checkPermission(g, c, task, end = g.history.length) {
  let permission;
  for (let i = 0; i < end; i++) {
    const r = g.history[i];
    if (
      r.kind === "revise" ||
      (r.kind === "edit" && r.check === c.id) ||
      (r.kind === "detach" && r.task === task)
    )
      permission = undefined;
    if (r.task !== task || r.check !== c.id) continue;
    if (r.kind === "allow") permission = { ...r };
    if (r.kind === "waive" && permission) permission.grant = r;
    if (r.kind === "revoke" || r.kind === "record") permission = undefined;
  }
  return permission;
}
