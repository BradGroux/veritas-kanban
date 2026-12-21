// Shared by the host and the personal board's IndexedDB writer.
export const intervals = {
  hourly: 3600000,
  daily: 86400000,
  weekly: 604800000,
};
export const kinds = {
  task: "Scheduled work",
  queue: "Queue monitor",
  report: "Scheduled report",
};
export const stages = ["To do", "In progress", "In review", "Done"];
const active = (board, p) =>
  !!board.projects[p] && !board.archived?.includes(p);

export function validRule(r) {
  return (
    !!r &&
    typeof r.id === "string" &&
    /^[a-f0-9-]{36}$/.test(r.id) &&
    typeof r.title === "string" &&
    r.title.trim().length > 0 &&
    r.title.length <= 120 &&
    Number.isSafeInteger(r.actor) &&
    r.actor >= 0 &&
    Number.isSafeInteger(r.project) &&
    r.project >= 0 &&
    typeof r.kind === "string" &&
    (r.last === undefined ||
      (Number.isSafeInteger(r.last) &&
        r.last >= 0 &&
        r.last < 8640000000000000)) &&
    Object.hasOwn(kinds, r.kind) &&
    typeof r.paused === "boolean" &&
    (r.kind === "queue"
      ? Number.isInteger(r.stage) &&
        r.stage >= 0 &&
        r.stage <= 2 &&
        Number.isInteger(r.threshold) &&
        r.threshold >= 1 &&
        r.threshold <= 999 &&
        typeof r.triggered === "boolean"
      : typeof r.frequency === "string" &&
        Object.hasOwn(intervals, r.frequency) &&
        Number.isSafeInteger(r.next) &&
        r.next >= 0 &&
        r.next < 8640000000000000)
  );
}
function advance(r, now) {
  const step = intervals[r.frequency];
  if (r.next <= now) r.next += (Math.floor((now - r.next) / step) + 1) * step;
}
export function configure(board, command, actor, now) {
  const rules = (board.recurring ??= []);
  const { action, id } = command;
  if (action === "add") {
    if (rules.length >= 50) return "Remove an unused schedule first.";
    const { title, project, kind, stage, threshold, frequency } = command;
    const rule = {
      id: crypto.randomUUID(),
      title: typeof title === "string" ? title.trim() : "",
      project,
      kind,
      actor,
      paused: false,
      ...(kind === "queue"
        ? { stage, threshold, triggered: false }
        : { frequency, next: command.next ?? now }),
    };
    if (!validRule(rule)) return "Check the name, project and trigger.";
    if (!active(board, project)) return "Choose an active project.";
    rules.push(rule);
    return;
  }
  const i = rules.findIndex((r) => r.id === id);
  if (i < 0) return "Recurring work no longer exists.";
  const rule = rules[i];
  if (action === "remove") rules.splice(i, 1);
  else if (action === "pause") rule.paused = true;
  else if (action === "resume") {
    if (!active(board, rule.project))
      return "Restore this project before resuming.";
    rule.actor = actor;
    rule.paused = false;
    if (rule.kind !== "queue") advance(rule, now);
  } else return "Unknown schedule action.";
}
function pauseInactive(board, accounts) {
  let changed = false;
  for (const rule of board.recurring || []) {
    if (
      !rule.paused &&
      (!active(board, rule.project) ||
        !["owner", "admin"].includes(accounts[rule.actor]?.role))
    ) {
      rule.paused = true;
      changed = true;
    }
  }
  return changed;
}
// One run per missed window, even if the host was asleep for a week.
// A queue alert rearms only after a sample below its threshold.
export function runDue(board, accounts, now) {
  if (!board?.recurring?.length) return false;
  let changed = pauseInactive(board, accounts);
  const at = new Date(now).toISOString();
  const snapshot = board.tasks.slice();
  let nextId = snapshot.reduce((max, t) => Math.max(max, t.id), 0);
  for (const r of board.recurring) {
    if (r.paused || (r.kind !== "queue" && r.next > now)) continue;
    const counts = [0, 0, 0, 0];
    for (const t of snapshot) if (t.p === r.project && !t.bin) counts[t.s]++;
    if (r.kind === "queue") {
      const above = counts[r.stage] >= r.threshold;
      if (above === r.triggered) continue;
      changed = true;
      r.triggered = above;
      if (!above) continue;
    } else advance(r, now);
    if (r.kind === "task") {
      board.tasks.unshift({
        id: ++nextId,
        title: r.title,
        p: r.project,
        s: 0,
        type: 0,
        owner: -1,
        reviewer: -1,
        minutes: 0,
        date: "",
        bin: "",
        checks: [],
        desc: "",
        output: "",
        events: [[r.actor, "Created by schedule · " + r.title, at, "activity"]],
      });
    } else {
      const details =
        r.kind === "queue"
          ? stages[r.stage] + " · " + counts[r.stage] + " waiting"
          : stages.map((s, i) => s + " " + counts[i]).join(" · ");
      board.messages.push([
        r.actor,
        kinds[r.kind] + " · " + r.title + " · " + details,
        at,
        r.project + 1,
      ]);
    }
    changed = true;
    r.last = now;
  }
  return changed;
}
