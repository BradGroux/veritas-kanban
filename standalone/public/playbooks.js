import { workflowError } from "./workflow.js";
// Used by both storage paths. Object key order can change during schema validation.
function same(a, b) {
  if (a === b) return true;
  if (
    !a ||
    !b ||
    typeof a !== "object" ||
    typeof b !== "object" ||
    Array.isArray(a) !== Array.isArray(b)
  )
    return false;
  return (
    Object.keys(a).length === Object.keys(b).length &&
    Object.keys(a).every((k) => Object.hasOwn(b, k) && same(a[k], b[k]))
  );
}
export function starterProcedures() {
  return [
    {
      name: "Release a patch",
      owner: 0,
      kind: 2,
      purpose: "Ship a verified fix and keep a rollback path.",
      steps: [
        "Run the regression test on the release build.",
        "Record the previous version and rollback command.",
        "Deploy the patch and check the affected workflow.",
        "Record the version and verification result.",
      ],
    },
    {
      name: "Review launch pricing",
      owner: 0,
      kind: 0,
      purpose: "Make sure customers pay the price shown on the launch page.",
      steps: [
        "Get the approved rates from finance.",
        "Compare monthly and annual rates on staging.",
        "Test both totals at checkout.",
        "Record the results for the launch owner.",
      ],
    },
    {
      agent: true,
      name: "Check a release brief",
      owner: 0,
      kind: 2,
      trigger: "A release owner requests a readiness check.",
      scope:
        "Read the chosen project and supplied brief. Never edit tasks or publish.",
      purpose: "Identify missing verification evidence before review.",
      success:
        "Every release requirement has a source or is flagged for review.",
      inputs: "Project ID, release version, brief and required checks.",
      tools: [0, 1],
      steps: [
        "Read the brief and match each requirement to a project record.",
        "  IF an item is unclear THEN look up the cited policy.",
        "  IF the source is unavailable THEN mark the item unresolved.",
        "Return the findings to the release owner.",
      ],
      limits: "Read only. Omit customer data and never infer an approval.",
      exceptions:
        "Retry a timed-out read once. Stop immediately on access denial.",
      escalation:
        "Return unresolved checks to the release owner before sign-off.",
      records:
        "Log action → observation → feedback for each requirement in the project record. Keep for 30 days.",
      schema: JSON.stringify(
        {
          type: "object",
          properties: {
            version: { type: "string" },
            unresolved: { type: "array", items: { type: "string" } },
          },
          required: ["version", "unresolved"],
          additionalProperties: false,
        },
        null,
        2,
      ),
    },
  ];
}
export function edition(s) {
  const { history, ...record } = s;
  return record;
}
export function missingActions(s) {
  if (s?.missingActions?.length) return s.missingActions;
  const prefix = "Unavailable actions omitted · ";
  return typeof s?.limits === "string"
    ? s.limits.split("\n").filter(line => line.startsWith(prefix)).map(line => line.slice(prefix.length))
    : [];
}
// Published action definitions are pinned. Existing tasks retain their original snapshot.
export function procedureProblem(s, actions, removed = []) {
  if (!s || s.retired) return "Choose an active procedure.";
  if (missingActions(s).length)
    return "Edit this SOP to review the missing actions before starting work.";
  if ((s.tools || []).some((k, i) => removed.includes(k) || !actions?.[k] ||
      (s.allowed && !same(s.allowed[i], actions[k]))))
    return "An action changed or was removed. Review the SOP and publish a new edition first.";
}
export function playbookError(old, board, actor, slot) {
  const starters = old && !old.sops ? starterProcedures() : [];
  const prior = old?.sops || [],
    list = board.sops || [];
  if (board.actions?.some(action => action.runner !== undefined &&
      (action.runner !== "checklist.open" || action.effect !== "Read only")))
    return "The checklist worker requires a read-only action.";
  if (old?.actions?.some((action, i) => !same(action, board.actions?.[i])))
    return "Keep existing actions unchanged for published procedures.";
  const resources = board.resources || [];
  const refs = new Set(
    resources.filter((r) => r.kind === "Reference").map((r) => r.id),
  );
  if (
    new Set(resources.map((r) => r.id)).size !== resources.length ||
    new Set(resources.map((r) => r.kind + ":" + r.name.toLowerCase())).size !==
      resources.length ||
    resources.some((r) =>
      r.kind === "Skill"
        ? r.sops.length ||
          !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(r.name) ||
          r.name.length > 64 ||
          /anthropic|claude/.test(r.name) ||
          /[<>]/.test(r.summary) ||
          r.references.some((id) => !refs.has(id))
        : r.references.length || r.sops.some((i) => !list[i]),
    )
  )
    return "Check Library names and links to references and procedures.";
  const removed = new Set(board.removedActions || []);
  if (
    removed.size !== (board.removedActions?.length || 0) ||
    [...removed].some((i) => !board.actions?.[i]) ||
    old?.removedActions?.some(
      (i) =>
        !removed.has(i) &&
        board.actions?.some(
          (a, j) =>
            i !== j &&
            !removed.has(j) &&
            a.name.toLowerCase() === board.actions[i]?.name.toLowerCase(),
        ),
    )
  )
    return "Check action records and duplicate active names.";
  if (list.length < prior.length)
    return "Retire a procedure to keep its history.";
  for (const [i, next] of list.entries()) {
    // A first edit can promote the exact built-in edition on a pre-library board.
    const before = prior[i] ?? (next.version === 2 ? starters[i] : undefined);
    if (same(before, next)) continue;
    // Unversioned starters are populated when the board is initialized.
    if (!old?.sops && !next.version && !next.author && !next.history?.length)
      continue;
    const expected = before ? [...(before.history || []), edition(before)] : [];
    if (
      !same(next.history || [], expected) ||
      next.version !== (before ? (before.version ?? 1) + 1 : 1)
    )
      return "Publish the next version without changing earlier versions.";
    if (
      next.author !== actor ||
      typeof next.change !== "string" ||
      !next.change.trim()
    )
      return "Record the publisher and change summary.";
    if (!next.name.trim() || !next.steps.some((x) => x.trim()))
      return "Enter a procedure name and step.";
    if(!next.retired && !next.agent && next.steps.some(recipeStep)){
      try {recipeFields(next.steps);} catch(error){return error.message;}
    }
    if (next.retired && (!before || before.retired))
      return "Retire an active procedure.";
    if (
      (next.allowed?.length || 0) !== (next.tools?.length || 0) ||
      (next.tools || []).some(
        (slot, j) =>
          (!next.retired && removed.has(slot)) || !board.actions?.[slot] ||
          !same(board.actions[slot], next.allowed?.[j]),
      )
    )
      return "Review the allowed actions before publishing.";
  }
  const tasks = new Map(old?.tasks?.map((t) => [t.id, t]));
  for (const t of board.tasks) {
    const before = tasks.get(t.id);
    const issue = workflowError(before, t, slot);
    if (issue) return issue;
    if (before) {
      if (!same(t.procedure, before.procedure))
        return "The original procedure is fixed for this task.";
      continue;
    }
    const snap = t.procedure;
    if (snap?.libraryIndex == null) continue;
    const current = list[snap.libraryIndex];
    const problem = procedureProblem(current, board.actions, board.removedActions);
    if (problem) return problem;
    const { libraryIndex, ownerName, allowed, ...record } = snap;
    const original = edition(current);
    delete original.allowed;
    delete original.ownerName;
    if (
      !same(record, original) ||
      !same(
        allowed,
        (current.tools || []).map((k) => board.actions?.[k]),
      )
    )
      return "Preview the current procedure before starting a task.";
  }
}

// A recipe is a manual procedure. No values, tools or accounts travel with it.
const operations = ["Plan","Compare","Check","Confirm","Draft","Prepare","Review","Record","Report","Test","Verify"];
const types=["text","number","date"];
export function recipeFrom(task){
  if(!task||task.bin||task.s!==3||!task.checks?.length||task.checks.length>100||
    task.checks.some(([,done])=>!done))return;
  return task.checks.map(([line],i)=>{
    const first=line.trim().split(/\s/)[0].toLowerCase();
    const verb=operations.find(x=>x.toLowerCase()===first)||"Check";
    return verb+" {{text:Item "+(i+1)+"}}";
  });
}
export const recipeStep = line=>/\{\{(?:text|date|number):/.test(line);
export function recipeFields(lines){
  const fields=new Map();
  for(const line of lines){
    const literal=line.replace(/\{\{([a-z]+):([A-Za-z][A-Za-z0-9 ]{0,39})\}\}/g,(_,type,name)=>{
      if(name!==name.trim() || !types.includes(type) || (fields.has(name)&&fields.get(name)!==type))
        throw Error("Give each input one name and one type. Use text, number or date.");
      fields.set(name,type);
      return "";
    });
    if(/\{\{|\}\}/.test(literal))throw Error("Check the input format. For example, {{date:Deadline}}.");
  }
  if(fields.size>100)throw Error("Use up to 100 inputs.");
  return fields;
}
export function fillRecipe(lines,values){
  const fields=recipeFields(lines);
  for(const [name,type] of fields){
    const value=values.get(name)?.trim();
    if(!value || value.length>180 || /[\r\n]|\{\{|\}\}/.test(value) ||
       (type==="number" && (!/^-?\d+(\.\d+)?$/.test(value)||!Number.isFinite(Number(value)))) ||
       (type==="date" && (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) ||
         new Date(value).toISOString().slice(0,10)!==value)))throw Error("Check "+name+".");
  }
  return lines.map(line=>line.replace(/\{\{[a-z]+:([^}]+)\}\}/g,(_,name)=>values.get(name).trim()));
}
