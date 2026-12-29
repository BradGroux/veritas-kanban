// Shared by SQLite and the browser-only board. Never serialize an arbitrary task into history.
export const fields = {
  agentStatus: "Agent status shared",
  briefSubmission: "Brief submitted for approval",
  galleryEntry: "Gallery edition",
  newlyBlocked: "Work blocked",
  links: "Linked tasks",
  priority: "Priority",
  parent: "Parent task",
  title: "Title",
  desc: "Description",
  date: "Due date",
  owner: "Owner",
  reviewer: "Reviewer",
  watchers: "Watchers",
  executor: "Task agent",
  type: "Type",
  p: "Project",
  s: "Status",
  bin: "Location",
  costCents: "Task cost (US cents)",
  minutes: "Minutes",
  block: "Blocker",
  checks: "Checklist",
  output: "Work product",
  decision: "Decision",
  events: "Activity",
  started: "Timer",
  procedure: "Procedure",
  goalResult: "Check result",
  delivery: "Delivery",
  gate: "Review rules",
  commits: "Commit evidence",
  importRef: "Import",
  archivedAt: "Archive date",
  points: "Estimate",
  versions: "Earlier work products",
  handoff: "Handoff",
  requirements: "Expected work",
  sources: "Attachments",
};
export const editable = [
  "title",
  "desc",
  "date",
  "owner",
  "reviewer",
  "type",
  "priority",
  "points",
];
const restricted =
  /(?:\b(?:bearer|password|secret|token|api[_ -]?key|claim[_ -]?key|claim[_ -]?token|access[_ -]?key|cookie|session[_ -]?key|authorization|credential|private[_ -]?key)\b|(?:^|[^a-z0-9])(?:~?\/|[a-z]:\\)|:\/\/|[\w-]{32,})/i;
export function visibleValue(field, value) {
  if (value === undefined || value === null) return null;
  if (field === "galleryEntry" || field === "briefSubmission") return Number.isSafeInteger(value) && value > 0 ? value : null;
  if (field === "agentStatus") return ["completed","failed"].includes(value) ? value : null;
  if (field === "newlyBlocked") return value === 1 ? 1 : null;
  if (field === "goalResult")
    return typeof value === "string" &&
      /^#[1-9][0-9]* · (Passed|Failed|Cancelled)( · Session [a-f0-9]{10})?$/.test(
        value,
      )
      ? value
      : null;
  if (
    [
      "checks",
      "output",
      "block",
      "decision",
      "events",
      "procedure",
      "gate",
      "commits",
      "importRef",
      "versions",
      "handoff",
      "requirements",
      "sources",
    ].includes(field)
  )
    return null;
  if (typeof value === "number") return value;
  return typeof value === "string" &&
    value.length <= 4096 &&
    !restricted.test(value)
    ? value
    : null;
}
function resultLabel(event, index) {
  const session = event.run ? " · Session " + event.run.slice(0, 10) : "";
  return "#" + (index + 1) + " · " + event.outcome + session;
}
// Resolve by position in the append-only log, never by the shortened session digest.
export function recordedResult(row, events) {
  const label = visibleValue("goalResult", row.delta.goalResult?.[1]);
  if (!label) return;
  const index = Number(label.split(" ")[0].slice(1)) - 1;
  const event = events?.[index];
  if (
    event?.kind === "record" &&
    event.task === row.task &&
    event.actor === row.actor &&
    resultLabel(event, index) === label
  )
    return event.id;
}
export function changes(old, board, actor, revision, at) {
  const prior = new Map((old?.tasks || []).map((t) => [t.id, t]));
  const rows = [];
  // The append-only evidence log retains the full reference in the same write.
  const index = old?.goalEvents?.length ?? 0;
  const added = board.goalEvents?.[index];
  const delivery = board.deliveries?.[old?.deliveries?.length ?? 0];
  const plan = delivery && board.deliveries.find(row=>row.id===delivery.delivery && row.kind==="preview");
  const galleryIndex = old?.gallery?.length ?? 0;
  const entry = board.gallery?.[galleryIndex];
  for (const task of board.tasks) {
    const previous = prior.get(task.id);
    const delta = {};
    for (const field of Object.keys(fields)) {
      if (["goalResult","delivery","galleryEntry","newlyBlocked","briefSubmission","agentStatus"].includes(field)) continue;
      const a =
          field === "priority" && previous
            ? (previous.priority ?? 2)
            : previous?.[field],
        b = field === "priority" ? (task.priority ?? 2) : task[field];
      if (JSON.stringify(a) === JSON.stringify(b)) continue;
      delta[field] = [visibleValue(field, a), visibleValue(field, b)];
    }
    if (
      added?.kind === "record" &&
      added.task === task.id &&
      added.actor === actor
    ) {
      delta.goalResult = [null, resultLabel(added, index)];
    }
    if (delivery?.actor === actor && plan?.items.some(item=>item.id===task.id))
      delta.delivery = [null, delivery.kind];
    if (entry?.actor === actor && !entry.withdraw && entry.task === task.id && entry.project === task.p)
      delta.galleryEntry = [null, galleryIndex + 1];
    const notice = task.agentNotices?.at(-1);
    if (notice && task.agentNotices.length === (previous?.agentNotices?.length ?? 0) + 1 &&
        visibleValue("agentStatus",notice.status)) delta.agentStatus = [null, notice.status];
    const submitted = task.briefs?.at(-1);
    if (submitted?.kind === "submit" && task.briefs.length === (previous?.briefs?.length ?? 0) + 1 &&
        Number.isSafeInteger(submitted.edition) && submitted.edition > 0)
      delta.briefSubmission = [null, submitted.edition];
    if (task.block && task.s !== 3 && (!previous?.block || previous.s === 3))
      delta.newlyBlocked = [null, 1];
    if (Object.keys(delta).length)
      rows.push({
        task: task.id,
        revision,
        at,
        actor,
        created: !previous,
        delta,
      });
  }
  return rows;
}
export function proposed(row, field) {
  if (!row || row.created || !editable.includes(field)) return null;
  const value = visibleValue(field, row.delta[field]?.[0]);
  return typeof value === "string" || Number.isSafeInteger(value)
    ? value
    : null;
}
