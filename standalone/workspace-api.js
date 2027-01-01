import {nextDraft, planSummary} from './public/brief-model.js';
import {editionChanges, applicationProblem, ownsReceipt, applySelection, linkedDraft, options, undoSelection, undoPreview} from './public/plan-apply.js';
import {outcomeEvidence} from './public/plan-evidence.js';
import {visibleTask} from './public/links.js';
import {recipeStep, procedureProblem} from './public/playbooks.js';
import {edition} from './public/playbooks.js';
import { z } from "zod";

// A resource is one atomic slice of shared state. Exclude private preferences,
// server-owned recurring schedules and all account credentials.
export const resources = Object.freeze({
  projects: ["projects", "projectInfo", "archived", "demoIds"],
  types: ["types", "order", "swatches"],
  tasks: ["tasks"],
  goals: ["goalEvents"],
  notes: ["workNotes"],
  gallery: ["gallery"],
  deliveries: ["deliveries"],
  templates: ["templates", "templateArchive"],
  procedures: ["sops"],
  actions: ["actions", "removedActions"],
  references: ["resources", "resourceArchive"],
  automation: ["helperProfiles"],
  messages: ["messages"],
});
const index = z.int().nonnegative();
const selection = z.strictObject({
  resource: z.enum(Object.keys(resources)),
  action: z.literal("read"),
  workspace: z.uuid(),
});
const write = z.strictObject({
  workspace: z.uuid(),
  revision: index,
  version: index,
  mutation: z.uuid(),
});
const taskId = { task: index };
const planRead = z.strictObject({workspace:z.uuid(),action:z.literal("preview-plan"),task:index});
export function previewPlan(input,state,check,discussed){
  const {task}=planRead.parse(input);
  const {workspace,revision,version,shared}=state;
  const source=shared?.tasks.find(t=>t.id===task);
  check(source && !source.bin && visibleTask(shared,source),"Task unavailable.",404);
  const draft=linkedDraft(source);
  const editable = ['owner','admin','member'].includes(state.accounts[state.slot]?.role);
  const choices = options(shared,source);
  const reason = !editable ? 'Editing access required.' :
    applicationProblem({...shared, accounts: state.accounts},source,state.slot,workspace,false,draft?.edition) ??
    (choices.length ? null : 'No changes are available. Check the brief and applied work.');
  return {workspace,revision,version,task,edition:draft?.edition??null,
    decision:source.briefs?.at(-1)?.kind??null,
    canApply:reason===null, reason, choices,
    summary:planSummary(shared,draft),
    changes:editionChanges(source),
    progress:outcomeEvidence({...shared,accounts:state.accounts},source),
    applied:(source.planReceipts??[]).map(receipt=>{
      const undone=!!source.planUndos?.some(undo=>undo.receipt===receipt.id);
      const undo=editable && !undone && ownsReceipt(shared,source,receipt,state.slot,workspace)
        ? undoPreview(shared,source,receipt) : [];
      const blocked = undo.some((row,i)=>row.action==='Archive' && discussed.has(receipt.rows[i].task));
      return {id:receipt.id,edition:receipt.edition,undone,undo,
        reason:blocked ? 'A task has a shared discussion. Keep the work and review it with the team.' : null,
        canUndo:!blocked && undo.some(row=>row.action!=='Keep')};
    })};
}
const command = z.discriminatedUnion("action", [
  write.extend({action:z.literal("apply-plan"),task:index,edition:index.positive(),selected:z.array(z.string().min(1).max(64)).min(1).max(10000)}),
  write.extend({action:z.literal("undo-plan"),task:index,receipt:z.uuid()}),
  write.extend({
    action: z.literal("initialize"),
    project: z.string().trim().min(1),
    type: z.string().trim().min(1).default("Work"),
  }),
  write.extend({
    action: z.literal("replace"),
    resource: selection.shape.resource,
    patch: z.record(z.string(), z.unknown()),
  }),
  write.extend({
    action: z.literal("create"),
    title: z.string().trim().min(1).max(500),
    project: index,
    type: index.default(0),
    backlog: z.boolean().default(false),
    priority: index.max(3).default(2),
    desc: z.string().max(16000).default(""),
    date: z.union([z.literal(""), z.iso.date()]).default(""),
    checks: z.array(z.string().trim().min(1)).default([]),
  }),
  write.extend({
    action: z.enum(["archive", "restore", "backlog", "board"]),
    ...taskId,
  }),
]);
export function readResource(input, state) {
  const { resource } = selection.parse(input);
  const { workspace, revision, version, shared } = state;
  return {
    workspace,
    revision,
    version,
    resource,
    data: Object.fromEntries(
      resources[resource]
        .filter((k) => shared?.[k] !== undefined)
        .map((k) => [k, shared[k]]),
    ),
  };
}
export function parseCommand(input) {
  return command.parse(input);
}

// Called only after checking the actor, mutation receipt and both revisions,
// inside the same transaction that validates, journals and saves browser edits.
export function applyCommand(data, change, check, user) {
  check(data, "Initialize the workspace before editing.", 409);
  if (change.action === "apply-plan" || change.action === "undo-plan") {
    check(["owner","admin","member"].includes(user?.role),"Editing access required.",403);
    const {task,workspace,mutation,edition,selected,receipt}=change;
    try {
      data.tasks=change.action==="apply-plan"
        ? applySelection(data,{source:task,edition,selected,id:mutation},user.slot,workspace,false).tasks
        : undoSelection(data,task,receipt,user.slot,workspace).tasks;
    } catch(error){check(false,error.message,409)}
    return;
  }
  if (change.action === "replace") {
    const keys = Object.keys(change.patch);
    check(
      keys.length && keys.every((k) => resources[change.resource].includes(k)),
      "Choose fields from one resource.",
    );
    Object.assign(data, change.patch);
    return;
  }
  if (change.action === "create") {
    const {
      title,
      project: p,
      type,
      priority,
      date,
      desc,
      checks,
      backlog,
    } = change;
    check(
      data.projects[p] && !data.archived?.includes(p) && data.types[type],
      "Choose an active project and task type.",
    );
    const id = data.tasks.reduce((max, t) => Math.max(max, t.id), 0) + 1;
    check(Number.isSafeInteger(id), "Task IDs exhausted.");
    const sop=change.workflow===undefined?null:data.sops?.[change.workflow];
    if(change.workflow!==undefined)check(sop&&!procedureProblem(sop,data.actions,data.removedActions)&&!sop.agent&&!sop.tools?.length&&!sop.allowed?.length&&!sop.steps.some(recipeStep)&&data.types[sop.kind??0],"Review the current procedure first.",409);
    data.tasks.unshift({
      id,
      title,
      p,
      type,
      priority,
      date,
      desc,
      ...(change.executor ? { executor: change.executor } : {}),
      checks: (sop?.steps??checks).map((c) => [c, false]),
      ...(sop?{type:sop.kind??0,procedure:{...edition(sop),libraryIndex:change.workflow,allowed:[]}}:{}),
      bin: backlog ? "backlog" : "",
      s: 0,
      owner: -1,
      reviewer: -1,
      events: [],
      minutes: 0,
      ...(change.prd ? {
        briefs: [nextDraft([], change.prd.values, change.prd.outcomes, user.slot, change.workspace)],
      } : {}),
      output: change.guide ?? "",
    });
    return;
  }
  const row = data.tasks.find((t) => t.id === change.task);
  check(row && !data.archived?.includes(row.p), "Task unavailable.", 404);
  const allowed = {
    archive: ["", "backlog"],
    restore: ["archive"],
    backlog: [""],
    board: ["backlog"],
  };
  check(
    allowed[change.action].includes(row.bin),
    "Invalid task transition.",
    409,
  );
  row.bin = { archive: "archive", restore: "", backlog: "backlog", board: "" }[
    change.action
  ];
}
