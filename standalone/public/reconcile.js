// Work from the acknowledged snapshot, never from the live, mutable board.
import { visibleTask, linkError, prunePins } from "./links.js";
import { workflowError } from "./workflow.js";
import { planningHistory } from "./plan-apply.js";
import { gateError } from "./gates.js";

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const changed = (a, b) =>
  [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(
    (k) => !same(a[k], b[k]),
  );
const prefix = (a, b) =>
  a.length <= b.length && a.every((v, i) => same(v, b[i]));
const index = (rows) => new Map(rows.map((t) => [t.id, t]));

function membership(base, mine, latest) {
  const removed = new Set(base.filter((x) => !mine.includes(x)));
  return [
    ...new Set([
      ...latest.filter((x) => !removed.has(x)),
      ...mine.filter((x) => !base.includes(x)),
    ]),
  ];
}

// Checklist rows have no stable IDs. Never guess after a reorder or deletion.
function checklist(base, mine, latest) {
  if (mine.length < base.length || latest.length < base.length) return;
  if (new Set(base.map((row) => row[0])).size !== base.length) return;
  const rows = latest.slice();
  for (let i = 0; i < base.length; i++) {
    if (base[i][0] !== mine[i][0] || base[i][0] !== latest[i][0]) return;
    if (same(base[i], mine[i])) continue;
    if (!same(base[i], latest[i]) && !same(mine[i], latest[i])) return;
    rows[i] = mine[i];
  }
  return rows.concat(mine.slice(base.length));
}

function combine(field, base, mine, latest) {
  if (field === "checks") return checklist(base, mine, latest);
  const a = base ?? [],
    b = mine ?? [],
    c = latest ?? [];
  if (field === "watchers") return membership(a, b, c);
  if (field === "links")
    return membership(
      a.map((v) => JSON.stringify(v)),
      b.map((v) => JSON.stringify(v)),
      c.map((v) => JSON.stringify(v)),
    ).map((v) => JSON.parse(v));
  if (
    ["sources", "requirements"].includes(field) &&
    prefix(a, b) &&
    prefix(a, c)
  )
    return c.concat(b.slice(a.length));
}

const protectedFields = ["procedure", "importRef", "commits", "legacyId"];
const independent = [
  "title",
  "desc",
  "date",
  "priority",
  "costCents",
  "points",
  "handoff",
  "type",
  "owner",
  "reviewer",
  "watchers",
  "executor",
  "links",
];
const workflowKinds = [
  "decision",
  "step-failed",
  "step-retried",
  "work-cancelled",
  "work-resumed",
];

export function planTasks(base, local, latest, slot) {
  if (!base?.tasks || !latest?.tasks) return;
  const prior = index(base.tasks),
    current = index(latest.tasks);
  // A plan and its work must be retried together, never as field edits.
  for (const task of local.tasks) {
    const before = prior.get(task.id);
    if (planningHistory.some((key) => !same(before?.[key] ?? [], task[key] ?? [])))
      return {
        blocked:
          "Download your copy to keep these edits. Reload, then open Preview work in Plan to check the latest edition.",
      };
  }
  const changes = [];
  const extras = changed(base, local).filter(
    (k) => !["tasks", "accounts", "invites", "people", "pins"].includes(k),
  );
  // Never carry a stale workspace, library, access or settings snapshot forward.
  if (
    extras.some(
      (k) => !["draft", "taskDraft", "draftSteps", "goalEvents"].includes(k),
    ) ||
    local.people[slot] !== base.people[slot] ||
    local.tasks.length < base.tasks.length
  )
    return;
  const added = local.tasks.filter((t) => !prior.has(t.id));
  if (
    added.length > 1 ||
    local.tasks.length !== base.tasks.length + added.length
  )
    return;
  if (!added.length && extras.some((k) => k !== "goalEvents")) return;
  if (
    added.length &&
    extras.some((k) => !same(base[k], latest[k]) && !same(local[k], latest[k]))
  )
    return;
  let remap;
  if (added.length) {
    const t = added[0];
    if (
      !visibleTask(latest, t) ||
      t.importRef ||
      t.legacyId ||
      extras.includes("goalEvents")
    )
      return;
    const id = Math.max(0, ...current.keys()) + 1;
    remap = { from: t.id, to: id };
    changes.push({
      id,
      fields: ["title"],
      mine: t,
      latest: {},
      create: true,
      conflict: true,
      apply(board) {
        board.tasks.unshift({ ...t, id });
        for (const key of extras) board[key] = local[key];
      },
    });
  }
  if (extras.includes("goalEvents")) {
    const old = base.goalEvents ?? [],
      events = local.goalEvents;
    if (!prefix(old, events) || events.length !== old.length + 1) return;
    const event = events.at(-1);
    if (
      !same(old, latest.goalEvents ?? []) ||
      !same(prior.get(event.task), current.get(event.task))
    )
      return {
        blocked:
          "Check results changed. Review the latest evidence before recording this result.",
      };
    changes.push({
      id: event.task,
      fields: ["goalEvents"],
      mine: local,
      latest,
      conflict: true,
      apply(board) {
        board.goalEvents = events;
      },
    });
  }
  for (const mine of local.tasks) {
    const old = prior.get(mine.id);
    if (!old || same(old, mine)) continue;
    const live = current.get(mine.id);
    const id = mine.id;
    // In a bulk archive another writer may already have archived this row.
    if (
      old.bin !== "archive" &&
      mine.bin === "archive" &&
      live?.bin === "archive" &&
      changed(old, mine).every((k) =>
        ["bin", "archivedAt", "events"].includes(k),
      )
    )
      continue;
    if (
      !live ||
      (!visibleTask(latest, live) &&
        !(old.bin === "archive" && same(old, live))) ||
      latest.archived?.includes(mine.p)
    )
      return {
        blocked:
          "VK-" +
          id +
          " is no longer active. Review the archive before editing.",
      };
    if (!prefix(old.events, mine.events) || !prefix(old.events, live.events))
      return;
    const events = mine.events.slice(old.events.length);
    const keys = changed(old, mine).filter((k) => k !== "events");
    if (keys.some((k) => protectedFields.includes(k))) return;
    if (
      keys.includes("type") &&
      local.types?.[mine.type] !== latest.types?.[mine.type]
    )
      return { blocked: "Task types changed. Choose a current type." };
    const remote = changed(old, live).filter((k) => k !== "events");
    const evidence = events.some((e) => workflowKinds.includes(e[3]));
    if (
      keys.includes("started") &&
      remote.some((k) => ["minutes", "started"].includes(k))
    )
      return {
        blocked:
          "The timer changed. Check the latest time before starting or stopping it again.",
      };
    if (
      keys.includes("links") &&
      mine.links?.some(
        (link) =>
          !visibleTask(latest, current.get(link.target)) &&
          !old.links?.some((l) => same(l, link)),
      )
    )
      return { blocked: "A linked task was archived. Choose an active task." };
    if (
      (evidence &&
        (!same(old, live) || !same(base.goalEvents, latest.goalEvents))) ||
      (mine.s === 3 && old.s !== 3 && remote.length) ||
      (remote.includes("decision") &&
        live.decision &&
        live.decision !== "Earlier decision · review updated work" &&
        keys.length) ||
      (live.s === 3 && old.s !== 3 && keys.length)
    )
      return {
        blocked:
          "VK-" +
          id +
          " changed during review. Check the latest work before making a new decision.",
      };
    if (
      keys.includes("requirements") &&
      remote.some((k) => ["versions", "output"].includes(k))
    )
      return {
        blocked:
          "The work product changed. Review the latest version before confirming delivery.",
      };
    const values = Object.create(null);
    let conflict =
      (old.s === 3 && mine.s !== 3) ||
      (keys.includes("bin") && !same(old.events, live.events)) ||
      (remote.length > 0 &&
        (keys.includes("bin") ||
          keys.includes("s") ||
          remote.includes("s") ||
          remote.includes("bin") ||
          remote.includes("p")));
    for (const k of keys) {
      if (same(mine[k], live[k])) continue;
      let value = mine[k];
      if (remote.includes(k)) {
        const merged = combine(k, old[k], mine[k], live[k]);
        if (merged === undefined) conflict = true;
        else value = merged;
      }
      values[k] = value;
    }
    // Accepting a competing work product creates a version after the latest one.
    if (
      keys.includes("output") &&
      remote.some((k) => ["output", "versions"].includes(k))
    ) {
      if (live.output === mine.output) delete values.versions;
      else {
        values.versions = [
          ...(live.versions ?? []),
          ...(live.output ? [live.output] : []),
        ];
        conflict = true;
      }
    }
    const fields = Object.keys(values);
    const groups =
      fields.length > 1 &&
      fields.every((k) => independent.includes(k)) &&
      events.every((e) => e[1] === "Edited task")
        ? fields.map((k) => [k])
        : [fields];
    const comments = events.filter((e) => e[3] === "comment");
    if (!fields.length && !comments.length && !evidence && keys.length)
      continue;
    for (const group of groups) {
      changes.push({
        id,
        fields: group.length ? group : ["events"],
        mine,
        latest: live,
        overlap: group.some((k) => remote.includes(k)),
        conflict:
          groups.length === 1
            ? conflict
            : (old.s === 3 && mine.s !== 3) ||
              group.some((k) => remote.includes(k)) ||
              remote.some((k) => ["s", "bin", "p"].includes(k)),
        apply(board, targets, logged) {
          const task = targets.get(id);
          for (const k of group) {
            if (values[k] === undefined) delete task[k];
            else task[k] = values[k];
          }
          if (!logged.has(id))
            task.events.push(
              ...(group.length || evidence || !keys.length ? events : comments),
            );
          logged.add(id);
        },
      });
    }
  }
  if (!changes.length && same(base.tasks, local.tasks)) return;
  return {
    changes,
    remap,
    build(selected) {
      const board = structuredClone(latest),
        targets = index(board.tasks),
        logged = new Set();
      for (const change of selected) change.apply(board, targets, logged);
      prunePins(board, board);
      const error = linkError(board);
      if (error) throw Error(error);
      for (const id of logged) {
        const task = targets.get(id),
          before = current.get(id);
        const issue = workflowError(before, task, slot);
        if (issue) throw Error(issue);
      }
      const gate = gateError(
        latest,
        board,
        board.accounts,
        board.accounts[slot],
      );
      if (gate) throw Error(gate);
      return board;
    },
  };
}
