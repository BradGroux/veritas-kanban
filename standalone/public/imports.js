// No network access. Keep the input local until a reviewed batch is applied.
export const limit = 1024 * 1024;
const maximum = 500;
const defaults = {
  jira: ["Issue key", "Summary"],
  linear: ["ID", "Title"],
  github: ["number", "title"],
};
function valid(ok, reason) {
  if (!ok) throw Error(reason);
}
export function csv(text) {
  const rows = [];
  let row = [],
    field = "",
    quoted = false,
    closed = false;
  function cell() {
    valid(row.length < 128, "Use at most 128 columns.");
    row.push(field);
    field = "";
    closed = false;
  }
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c !== '"') field += c;
      else if (text[i + 1] === '"') {
        field += '"';
        i++;
      } else {
        quoted = false;
        closed = true;
      }
    } else if (c === ",") cell();
    else if (c === "\r" || c === "\n") {
      if (c === "\r" && text[i + 1] === "\n") i++;
      cell();
      if (row.length > 1 || row[0].trim()) rows.push(row);
      valid(rows.length <= maximum + 1, "Use at most 500 issues.");
      row = [];
    } else if (c === '"' && !field && !closed) quoted = true;
    else {
      valid(!closed && c !== '"', "Check CSV quoting.");
      field += c;
    }
  }
  valid(!quoted, "Close the quoted CSV field.");
  if (field || row.length || closed) {
    cell();
    rows.push(row);
  }
  return rows;
}
export function parseIssues(origin, raw) {
  valid(Object.hasOwn(defaults, origin), "Choose an export format.");
  valid(
    typeof raw === "string" && new TextEncoder().encode(raw).length <= limit,
    "Use a file up to 1 MB.",
  );
  const text = raw.replace(/^\uFEFF/, "");
  valid(!text.includes("\0"), "Use UTF-8 text.");
  let headers, rows;
  if (origin === "github") {
    headers = defaults.github;
    try {
      rows = JSON.parse(text);
    } catch {
      throw Error("Check the GitHub JSON syntax.");
    }
    valid(Array.isArray(rows), "Use a JSON array of issues.");
  } else {
    [headers, ...rows] = csv(text);
    valid(
      headers?.length >= 2,
      "Include a header row and at least two columns.",
    );
    headers = headers.map((h) => h.trim());
  }
  valid(rows.length > 0 && rows.length <= maximum, "Include 1 to 500 issues.");
  const mapping = defaults[origin].map((name) =>
    headers.findIndex((h) => h.toLowerCase() === name.toLowerCase()),
  );
  return { origin, headers, rows, mapping };
}
const key = (p, ref) =>
  JSON.stringify([p, ref.origin, ref.repo, ref.externalId]);
export function previewIssues(
  board,
  p,
  input,
  mapping = input.mapping,
  repository = "",
) {
  valid(
    board.projects[p] && !board.archived?.includes(p),
    "Choose an active project.",
  );
  const { origin, headers, rows } = input;
  const [id, title] = mapping;
  valid(
    id !== title &&
      mapping.every((i) => Number.isInteger(i) && i >= 0 && i < headers.length),
    "Map two different columns.",
  );
  const imported = new Map(
    board.tasks
      .filter((t) => t.importRef)
      .map((t) => [key(t.importRef.project ?? t.p, t.importRef), t]),
  );
  const seen = new Set(imported.keys());
  return rows.map((r, i) => {
    const row = i + 1;
    let repo = "",
      externalId,
      name;
    if (origin === "github") {
      if (!r || typeof r !== "object" || Array.isArray(r))
        return { row, error: "Expected an issue object" };
      if (
        "pull_request" in r ||
        r.__typename === "PullRequest" ||
        r.isPullRequest === true
      )
        return { row, error: "Pull requests are unsupported" };
      if (!Number.isSafeInteger(r.number) || r.number <= 0)
        return { row, error: "Invalid issue number" };
      const scope =
        r.repository?.nameWithOwner ??
        r.repository?.full_name ??
        r.repository ??
        r.repository_url ??
        repository;
      repo =
        typeof scope === "string"
          ? scope
              .trim()
              .replace(/^https:\/\/api\.github\.com\/repos\//i, "")
              .toLowerCase()
          : "";
      if (!/^[a-z0-9-]{1,100}\/[a-z0-9._-]{1,100}$/.test(repo))
        return { row, error: "Use owner/repository" };
      externalId = String(r.number);
      name = r.title;
    } else {
      if (r.length !== headers.length)
        return { row, error: "Column count differs from header" };
      externalId = r[id].trim();
      name = r[title];
    }
    if (!externalId || externalId.length > 128 || /[\r\n]/.test(externalId))
      return { row, error: "Missing or invalid ID" };
    if (
      typeof name !== "string" ||
      !name.trim() ||
      name.length > 500 ||
      name.includes("\0")
    )
      return { row, error: "Enter a title of up to 500 characters" };
    const ref = { origin, externalId, repo };
    const identity = key(p, ref);
    const duplicate = seen.has(identity);
    seen.add(identity);
    const result = { row, ref, title: name.trim(), duplicate };
    const prior = imported.get(identity);
    if (prior && prior.p === p && !prior.bin &&
        prior.title !== result.title && prior.importRef.title !== result.title) {
      result.comparison = {
        task: prior.id,
        original: prior.importRef.title,
        current: prior.title,
        conflict: prior.title !== prior.importRef.title,
      };
    }
    return result;
  });
}

function importedTask(id, ref) {
  return {
    id,
    p: ref.project,
    title: ref.title,
    s: 0,
    owner: -1,
    reviewer: -1,
    type: ref.type,
    minutes: 0,
    date: "",
    bin: "",
    checks: [],
    events: [],
    importRef: ref,
  };
}
export function applyIssues(board, p, input, mapping, repo, batch) {
  const rows = previewIssues(board, p, input, mapping, repo);
  let next = board.tasks.reduce((n, t) => Math.max(t.id, n), 0);
  const tasks = [];
  for (const row of rows) {
    if (row.error || row.duplicate) continue;
    const ref = {
      ...row.ref,
      project: p,
      batch,
      title: row.title,
      type: board.order?.[0] ?? 0,
    };
    tasks.push(importedTask(++next, ref));
  }
  valid(tasks.length, "No new issues to import.");
  board.tasks.push(...tasks);
  return tasks;
}
export function rollbackCandidates(board, batch, project) {
  const linked = new Set(
    board.tasks.flatMap((t) => (t.links ?? []).map((l) => l.target)),
  );
  return board.tasks.filter((t) => {
    const ref = t.importRef;
    if (
      !ref ||
      ref.batch !== batch ||
      ref.project !== project ||
      linked.has(t.id) ||
      board.archived?.includes(t.p)
    )
      return false;
    const original = importedTask(t.id, ref);
    return (
      Object.keys(t).length === Object.keys(original).length &&
      Object.entries(original).every(
        ([k, v]) => JSON.stringify(v) === JSON.stringify(t[k]),
      )
    );
  });
}
export function importError(old, board) {
  const batches = new Map(),
    existing = new Set(old?.tasks.map((t) => t.importRef?.batch));
  const ids = new Set(),
    previous = new Map(old?.tasks.map((t) => [t.id, t]));
  for (const t of board.tasks) {
    const ref = t.importRef;
    const before = previous.get(t.id);
    if (before && JSON.stringify(before.importRef) !== JSON.stringify(ref))
      return "Keep the original import reference.";
    if (!ref) continue;
    if (
      !board.projects[ref.project] ||
      (!before &&
        (ref.project !== t.p ||
          board.archived?.includes(t.p) ||
          t.title !== ref.title))
    )
      return "Invalid import destination or title.";
    if (
      ref.origin === "github"
        ? !/^[a-z0-9-]{1,100}\/[a-z0-9._-]{1,100}$/.test(ref.repo) ||
          !/^[1-9]\d*$/.test(ref.externalId)
        : ref.repo !== ""
    )
      return "Invalid repository scope.";
    if (!before && existing.has(ref.batch))
      return "Use a new batch for this import.";
    const group = batches.get(ref.batch) ?? {
      origin: ref.origin,
      project: ref.project,
      count: 0,
    };
    if (
      ++group.count > maximum ||
      group.origin !== ref.origin ||
      group.project !== ref.project
    )
      return "Invalid import batch.";
    batches.set(ref.batch, group);
    const identity = key(ref.project, ref);
    if (ids.has(identity)) return "This issue was already imported.";
    ids.add(identity);
  }
}
