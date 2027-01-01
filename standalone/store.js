import { validWorkflowRecord } from './public/automation.js';
import {startStream,journalPage} from './connection-events.js';
import {noteError} from './public/work-notes.js';
import {galleryError} from './public/collection.js';
import { reviewRounds } from './review-rounds.js';
import {applySelection,undoSelection,planningHistory} from "./public/plan-apply.js";
import {fields as briefFields, transition as validBrief} from "./public/brief-model.js";
import {deliveryError} from "./public/deliveries.js";
import { applyCommand } from "./workspace-api.js";
import {auditPage,recordWorkspace} from "./audit.js";
import { notifyTasks, noticePrefs, pruneInbox } from "./notifications.js";
import { proposed as settingsUpdate } from "./public/transfer.js";
import { gateError } from "./public/gates.js";
import {
  checkPermission,
  goalError,
  productVersion,
  projectGoals,
} from "./public/goals.js";
import { playbookError } from "./public/playbooks.js";
import { importError } from "./public/imports.js";
import {
  workspaceActionAllowed,
  assignedReviewer,
  requiresDecision,
} from "./public/access.js";
import { assignmentError } from "./public/assignments.js";
import { reportHistory } from "./public/metrics.js";
import { activityPage, pageSize } from "./public/activity-data.js";
import { configure, runDue, validRule } from "./public/recurrence.js";
import { validateArchive } from "./public/archive.js";
import { rooms } from "./rooms.js";
import { edge, list, edit, assign, taskEdit } from "./link-contract.js";
import {
  linkError,
  updateLink,
  connections,
  visibleTask,
  prunePins,
} from "./public/links.js";
import { feed, record, unpack, fingerprint } from "./journal.js";
import { proposed } from "./public/history.js";
import {
  saveSnapshot,
  initialize,
  backup,
  inspectBackup,
  restore,
  refuseIncomplete,
} from "./recovery.js";
import { reviewEvidence } from "./public/review.js";
import { isDeepStrictEqual as equal } from "node:util";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import {
  randomBytes,
  randomUUID,
  createHash,
  scrypt,
  timingSafeEqual,
} from "node:crypto";
import { promisify } from "node:util";
import { z } from "zod";
import { projectIcons, projectPalette } from "./public/project-icons.js";

export function check(test, message = "Invalid request.", status = 400) {
  if (!test) throw Object.assign(new Error(message), { status });
}
export const token = () => randomBytes(32).toString("base64url");
export const digest = (value) =>
  createHash("sha256").update(value).digest("hex");
const derive = promisify(scrypt);
export async function hash(password, salt = token()) {
  check(
    typeof password === "string" &&
      password.length >= 12 &&
      password.length <= 256,
    "Use 12 to 256 characters.",
  );
  const bytes = await derive(password, salt, 64, {
    N: 32768,
    r: 8,
    p: 3,
    maxmem: 67108864,
  });
  return salt + "." + bytes.toString("hex");
}
const index = z.int().nonnegative(),
  person = z.int().min(-1),
  text = z.string(),
  names = z.array(text.trim().min(1)).min(1);
const decisionInfo = z.strictObject({
  at: z.int().nonnegative().max(8640000000000000),
  alternatives: text.max(2000),
  goalCount: index,
  product: index,
});
const event = z.union([
  z.tuple([
    index,
    text,
    text,
    z.literal("decision"),
    z.record(text, z.unknown()),
    decisionInfo,
  ]),
  z.tuple([index, text, text]),
  z.tuple([index, text, text, z.union([index, text])]),
  z.tuple([
    index,
    text,
    text,
    z.literal("decision"),
    z.record(text, z.unknown()),
  ]),
]);
const tool = z.object({
  name: text,
  usage: text,
  inputs: text.max(4000).optional(),
  output: text.max(4000).optional(),
  limits: text.max(4000).optional(),
  failure: text.max(4000).optional(),
  effect: z.enum(["Read only", "Create or update", "Send or publish", "Delete"]).optional(),
  approval: z.enum(["Ask before each use", "No approval for reads"]).optional(),
  runner: z.literal("checklist.open").optional(),
}).refine(t => (!t.runner && t.approval !== "No approval for reads") || t.effect === "Read only");
const snapshot = z.looseObject({
  name: text,
  steps: z.array(text),
  owner: person.optional(),
  kind: index.optional(),
  version: index.optional(),
  tools: z.array(index).optional(),
  missingActions: z.array(z.string().trim().min(1)).max(100).optional(),
  allowed: z.array(tool).optional(),
});
const procedure = snapshot.extend({ history: z.array(snapshot).optional() });
const template = z.tuple([text, text]).rest(
  z.object({
    taskTitle: text,
    projectId: person,
    kind: index,
    assignee: person,
    reviewBy: person,
    description: text,
    days: text,
  }),
);
const briefText = z.string().max(2000);
const briefBase = {actor:index, edition:z.int().positive(), workspace:z.string().min(1)};
const briefRow = z.discriminatedUnion("kind", [
  z.strictObject({...briefBase, kind:z.literal("draft"),
    values:z.strictObject(Object.fromEntries(Object.keys(briefFields).map(k=>[k,briefText]))),
    outcomes:z.array(z.strictObject({
      id:z.uuid(), checkId:z.uuid(), goalCheck:z.uuid().optional(), since:index.optional(), label:briefText.trim().min(1), proof:briefText.trim().min(1),
      verifier:briefText.trim().min(1), targets:z.array(index).max(100), proposal:briefText, change:briefText
    })).min(1).max(100)
  }),
  z.strictObject({...briefBase,kind:z.literal("submit")}),
  z.strictObject({...briefBase,kind:z.enum(["accept","return"]),reason:briefText.trim().min(1),correction:briefText.trim().min(1).optional()})
]);
const task = z.looseObject({
  agentNotices: z.array(z.strictObject({
    ref: z.string().regex(/^[0-9a-f]{64}$/),
    project: index,
    status: z.enum(["completed","failed"]),
  })).optional(),
  briefs:z.array(briefRow).optional(),
  planUndos:z.array(z.strictObject({actor:index,receipt:z.uuid(),removed:z.array(z.string().max(64)).min(1).max(10000)})).optional(),
  planReceipts:z.array(z.strictObject({
    id:z.uuid(), actor:index, workspace:z.uuid(), edition:z.int().positive(),
    selected:z.array(z.string().max(64)).min(1).max(10000),
    rows:z.array(z.strictObject({key:z.string().max(64),task:index,created:z.boolean(),added:z.boolean(),outcome:z.uuid(),check:z.uuid()})).min(1).max(10000)
  })).optional(),
  parent:index.optional(), priority:index.max(3).optional(),
  gate: z
    .strictObject({ proof: index.max(3), approval: z.boolean() })
    .optional(),
  commits: z
    .array(
      z.object({
        hash: z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/),
        date: text,
        project: index,
        repo: text.optional(),
      }),
    )
    .optional(),
  links: z.array(edge).optional(),
  importRef: z
    .strictObject({
      origin: z.enum(["jira", "linear", "github"]),
      externalId: text.trim().min(1).max(128),
      repo: text.max(201),
      project: index,
      batch: z.uuid(),
      title: text.min(1).max(500),
      type: index,
    })
    .optional(),
  watchers: z.array(z.uuid()).optional(),
  executor: z.enum(["Veritas", "My harness"]).nullable().optional(),
  id: index,
  p: index,
  title: text,
  s: index.max(3),
  owner: person,
  reviewer: person,
  type: index,
  costCents: z.int().min(0).max(99999999999).nullable().optional(),
  minutes: z.number().nonnegative(),
  date: text,
  archivedAt: z.number().int().nonnegative().optional(),
  points: z.number().int().min(0).max(9999).optional(),
  bin: z.enum(["", "archive", "backlog"]),
  checks: z.array(
    z.union([
      z.tuple([text, z.boolean()]),
      z.tuple([text, z.boolean(), z.enum(["Veritas", "My harness"])]),
    ]),
  ),
  events: z.array(event),
  started: index.nullish(),
  versions: z.array(text).optional(),
  handoff: text.optional(),
  legacyId: z
    .string()
    .regex(/^task_[a-zA-Z0-9_-]+$/)
    .optional(),
  requirements: z
    .array(
      z.object({
        title: text.trim().min(1),
        version: index.positive().nullable(),
      }),
    )
    .optional(),
  sources: z
    .array(
      z.object({
        name: text.min(1).max(512),
        bytes: z.base64().min(4).max(349528),
      }),
    )
    .optional(),
  procedure: procedure.optional(),
});
const resource=z.object({
      id: z.uuid(),
      kind: z.enum(["Skill", "Reference"]),
      versions:z.array(z.object({name:text,summary:text,body:text,examples:text,tests:text,references:z.array(z.uuid()),at:z.int()})).optional(),
      name: text.trim().min(1).max(120),
      summary: text.trim().min(1).max(1024),
      body: text.trim().min(1).max(32000),
      examples: text.max(8000),
      tests: text.max(8000),
      references: z.array(z.uuid()),
      sops: z.array(index),
    });
const shared = z
  .object({
    projects: names,
    helperProfiles: z
      .array(
        z.strictObject({
          project: index,
          key: z.string().min(1).max(64),
          types: z.array(index).max(256),
          maxOpen: index.max(999),
          suspended: z.boolean(),
          budgetHold: z.boolean(),
          limits: z.string().max(300),
        }),
      )
      .max(2000)
      .optional(),
    recurring: z.array(z.custom(validRule)).max(50).optional(),
    types: names,
    tasks: z.array(task),
    messages: z.array(event),
    templates: z.array(template),
    workNotes: z.array(z.unknown()).max(5000).optional(),
    gallery: z.array(z.unknown()).max(5000).optional(),
    deliveries: z.array(z.unknown()).max(5000).optional(),
    goalEvents: z
      .array(z.unknown())
      .refine((rows) => !!projectGoals(rows), "Invalid goal history.")
      .optional(),
    order: z.array(index).optional(),
    projectInfo: z
      .array(
        z
          .looseObject({
            manager: person,
            landing: index.max(4),
            icon: z.enum(Object.keys(projectIcons)).optional(),
            color: z.enum(Object.keys(projectPalette)).optional(),
            owner: person.optional(),
            repository: text.optional(),
            environment: text.optional(),
            components: text.optional(),
            dependencies: text.optional(),
            runbooks: text.optional(),
            dataHandling: text.optional(),
            guide: text.optional(),
          })
          .nullable(),
      )
      .optional(),
    demoIds: z.array(index.max(5).nullable()).optional(),
    archived: z.array(index).optional(),
    actions: z.array(tool).optional(),
    removedActions: z.array(index).optional(),
    resources:z.array(resource).optional(),
    workflows: z.array(z.unknown().refine(validWorkflowRecord)).max(100).optional(),
    resourceArchive:z.array(z.object({item:resource,links:z.array(z.uuid())})).optional(),
    templateArchive:z.array(template).optional(),
    sops: z.array(procedure).optional(),
    swatches: z
      .record(text, z.union([index.max(11), text.regex(/^#[a-f0-9]{6}$/i)]))
      .optional(),
  })
  .refine((board) => !linkError(board), "Invalid task relationships.");
const productModeId = z.enum([
  "board-only",
  "agent-ready",
  "solo-coding",
  "pm-orchestration",
  "qa-review",
  "research",
  "operations",
  "advanced",
  "custom",
]);
const personal = z.object({
  avatar: z.string().max(49152).regex(/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+={0,2}$/).nullish(),
  ...noticePrefs,
  checklistDrafts: z.array(template).optional(),
  procedureDrafts: z.array(snapshot).optional(),
  dark: z.boolean(),
  systemTheme: z.boolean().optional(),
  notify: z.boolean(),
  hideDemos: z.boolean().optional(),
  hideHelp: z.boolean().optional(),
  automation: z.boolean().optional(),
  boardOnly: z.boolean().optional(),
  productMode: z
    .object({
      selectedMode: productModeId,
      lastSelectedAt: z.string().max(64).optional(),
      dismissedHints: z.array(z.string().max(256)).max(256),
    })
    .optional(),
  previousMode: productModeId.exclude(["board-only"]).optional(),
  defaultAgent: z.enum(["Veritas", "My harness"]).optional(),
  collapsed: z.boolean().optional(),
  boardDefaults: z
    .object({
      layout: z.enum(["project", "cards", "list"]).optional(),
      compact: z.boolean().optional(),
      expanded: z.boolean().optional(),
      due: z.boolean().optional(),
      owner: z.boolean().optional(),
      checks: z.boolean().optional(),
      activity: z.boolean().optional(),
    })
    .optional(),
  projectViews: z
    .record(
      z.string().regex(/^(0|[1-9]\d*)$/),
      z.object({
        layout: index.max(6).optional(),
        tasks: index.max(3).optional(),
        compact: z.boolean().optional(),
        sortBy: index.max(6).optional(),
        descending: z.boolean().optional(),
        stage: z.number().int().min(-1).max(3).optional(),
        filter: index.optional(),
        collapsed: z.boolean().optional(),
      }),
    )
    .optional(),
  pins: z.array(z.object({ id: index, p: index })).optional(),
  highlight: index.max(5).optional(),
  views: z.array(
    z.object({ title: text, p: index, view: index.max(6), filter: person, tasks:index.max(3).optional() }),
  ),
  alerts: z.array(index),
  draft: text.optional(),
  draftSteps: text.optional(),
  taskDraft: z.record(text, z.unknown()).optional(),
  chats: z
    .array(
      z.looseObject({
        id: z.uuid(),
        title: text,
        project: person,
        task: index.optional(),
        unread: z.boolean().optional(),
        messages: z.array(
          z.looseObject({
            author: text,
            body: text,
            time: text,
            proposedTask: text.max(120).optional(),
            proposedTitle: z.strictObject({ task: index, before: text, after: text.trim().min(1).max(120) }).optional(),
            proposedProcedure: z.strictObject({ index, name: text, edition: index }).optional(),
          }),
        ),
      }),
    )
    .optional(),
});
const defaults = { dark: false, notify: true, views: [], alerts: [] };
// Compare the entire snapshot so adding new fields never grants editing rights.
// verifyHistory separately validates authors, prior activity and review evidence.
function verifyReviewer(old, board, user) {
  const allowed =
    old &&
    board.tasks.length === old.tasks.length &&
    equal({ ...board, tasks: old.tasks,workNotes:old.workNotes }, {...old,workNotes:old.workNotes}) &&
    board.tasks.every((task, i) => {
      const prior = old.tasks[i];
      const added = task.events.slice(prior.events.length);
      if (!added.every((e) => e[3] === "comment" || e[3] === "decision"))
        return false;
      const expected = { ...prior, events: task.events };
      if (prior.reviewer === user.slot && ["accept","return"].includes(task.briefs?.at(-1)?.kind))
        expected.briefs = task.briefs;
      if (added.some((e) => e[3] === "decision")) {
        if (
          prior.reviewer !== user.slot ||
          prior.bin ||
          old.archived?.includes(prior.p)
        )
          return false;
        expected.s = task.s;
        expected.decision = task.decision;
      }
      return equal(task, expected);
    });
  check(
    allowed,
    "Reviewers can comment and decide their assigned reviews.",
    403,
  );
}

function verifyHistory(old, board, user, gitChange, directory, workspace, discussed, initialBriefTask) {
  const tasks = new Map(board.tasks.map((t) => [t.id, t]));
  const prefix = (before, after) =>
    check(
      before.length <= after.length &&
        before.every((e, i) => equal(e, after[i])),
      "Keep earlier activity intact.",
    );
  const messages = old?.messages ?? [];
  prefix(messages, board.messages);
  for (const e of board.messages.slice(messages.length))
    check(e[0] === user.slot, "Message author mismatch.", 403);
  sourceStats(board);
  const legacyIds = new Set();
  const previous = new Map((old?.tasks ?? []).map((t) => [t.id, t]));
  for (const id of previous.keys())
    check(tasks.has(id), "Archive tasks to preserve their history.");
  for (const t of board.tasks) {
    const prior = previous.get(t.id);
    if (!equal(prior?.planUndos,t.planUndos)) {
      const undo=t.planUndos?.at(-1);
      check(prior && undo && !["viewer","reviewer"].includes(user.role),"Only the owner can undo work.",409);
      let result;
      try { result=undoSelection(old,t.id,undo.receipt,user.slot,workspace); }
      catch { check(false,"Check the latest undo preview.",409); }
      for(const row of result.tasks) {
        if(row.bin==="archive" && previous.get(row.id)?.bin!=="archive") {
          check(!discussed(row.id),"A task has a shared discussion. Keep the work and review it with the team.",409);
          row.archivedAt=tasks.get(row.id)?.archivedAt;
        }
      }
      check(equal({...old,tasks:result.tasks},board),"The work changed. Preview undo again.",409);
    }
    if (!equal(prior?.planReceipts, t.planReceipts)) {
      const receipt=t.planReceipts?.at(-1);
      check(prior && receipt && !["viewer","reviewer"].includes(user.role),"Review the plan before applying changes.",409);
      const assignee=prior.reviewer>=0?prior.reviewer:prior.owner;
      check(assignedReviewer({...prior,reviewer:assignee},assignee,directory),"Check the assigned reviewer again.",409);
      let result;
      try {
        result=applySelection(old,{...receipt,source:t.id},user.slot,workspace,false);
      } catch {
        check(false,"The plan changed. Open a fresh preview.",409);
      }
      check(equal(result.tasks,board.tasks) && equal(old.projects,board.projects)
        && equal(old.archived,board.archived),"Save other changes first and review the selection again.",409);
    }
    if (!equal(prior?.briefs, t.briefs)) {
      const deciding = ["accept","return"].includes(t.briefs?.at(-1)?.kind);
      check(user.role !== "reviewer" || deciding, "Only review the assigned brief.",403);
      // A connector can seed a single draft when creating a task. Ordinary
      // saves must still begin with an existing task and its actual history.
      const start = !prior && initialBriefTask === t.id ? { ...t, briefs: [] } : prior;
      check(validBrief(start,t,user.slot,workspace,false,
        prior && assignedReviewer({...prior, reviewer: prior.reviewer < 0 ? prior.owner : prior.reviewer},user.slot,directory), board),
        "Review the latest brief and check your assignment.",409);
    }
    if (t.legacyId) {
      check(!legacyIds.has(t.legacyId), "Duplicate task link.");
      legacyIds.add(t.legacyId);
    }
    if (prior)
      check(t.legacyId === prior.legacyId, "Task links cannot change.");
    const products = [...(t.versions || []), t.output];
    for (const r of t.requirements || [])
      check(
        r.version === null ||
          (typeof products[r.version - 1] === "string" &&
            products[r.version - 1].trim()),
        "Select an existing work product.",
      );
    if (t.s === 3)
      check(
        !(t.requirements || []).some((r) => r.version === null),
        "Deliver all expected work first.",
      );
    const events = prior?.events ?? [];
    prefix(events, t.events);
    if (prior)
      check(
        equal(t.procedure, prior.procedure),
        "The original procedure is fixed for this task.",
      );
    const added = t.events.slice(events.length);
    if (!gitChange)
      check(
        equal(t.commits, prior?.commits) && !added.some((e) => e[3] === "git"),
        "Use Git to change commit evidence.",
        403,
      );
    for (const e of added)
      check(
        e[0] === user.slot &&
          [
            "activity",
            "decision",
            "comment",
            "git",
            "step-failed",
            "step-retried",
            "work-cancelled",
            "work-resumed",
          ].includes(e[3]),
        "Activity author or type mismatch.",
        403,
      );
    const decisions = added.filter((e) => e[3] === "decision");
    if (decisions.length) {
      check(
        decisions.length === 1 && prior?.s === 2,
        "Send this task to review first.",
      );
      check(
        assignedReviewer(prior, user.slot, directory),
        "Only the assigned reviewer can decide.",
        403,
      );
      const e = decisions[0];
      // A product version alone cannot distinguish retries on unchanged work.
      // The immutable goal log prefix fixes every check and its full run ID.
      if (e[5] || board.goalEvents?.some(row => row.task === t.id && row.kind === "record"))
        check(
          e[5]?.product === productVersion(prior) &&
            e[5].product === productVersion(t) &&
            e[5].goalCount === (old.goalEvents?.length ?? 0) &&
            e[5].goalCount === (board.goalEvents?.length ?? 0),
          "Review the latest check results before deciding.",
          409,
        );
      check(
        equal(e[4], reviewEvidence(prior)) && equal(e[4], reviewEvidence(t)),
        "Review the current work before deciding.",
        409,
      );
      const label = t.s === 3 ? "Approved" : "Changes requested";
      check(
        (t.s === 1 || t.s === 3) &&
          t.decision === label &&
          (e[1] === label || e[1].startsWith(label + " · ")),
        "Invalid review decision.",
      );
    } else {
      check(
        !t.decision ||
          t.decision === prior?.decision ||
          t.decision === "Earlier decision · review updated work",
        "Record a review decision first.",
      );
      if (t.s === 3 && prior?.s !== 3)
        check(
          t.reviewer === -1 && !(prior && requiresDecision(prior)),
          "Review is required.",
        );
      if (t.s === 3 && prior?.s === 3 &&
          (prior.decision === "Approved" ||
            prior.events.findLast(e => e[3] === "decision")?.[1].startsWith("Approved")))
        check(
          equal(reviewEvidence(t), reviewEvidence(prior)),
          "Reopen before changing approved work.",
        );
    }
    prefix(prior?.versions ?? [], t.versions ?? []);
    if (prior?.output && prior.output !== t.output)
      check(
        t.versions?.[prior.versions?.length ?? 0] === prior.output,
        "Keep the prior work product.",
      );
    if (t.s === 3 && prior?.s !== 3)
      check(
        !t.block && t.checks.every((c) => c[1]),
        "Resolve blockers and finish checks before completion.",
      );
  }
}
const base = ` CREATE TABLE IF NOT EXISTS users (slot INTEGER PRIMARY KEY, id TEXT UNIQUE, username TEXT UNIQUE, name TEXT, role TEXT, password TEXT, recovery TEXT, prefs TEXT, version INTEGER DEFAULT 0);
 CREATE TABLE IF NOT EXISTS sessions (key TEXT PRIMARY KEY, user TEXT REFERENCES users(id), expires INTEGER);
 CREATE TABLE IF NOT EXISTS invites (id TEXT PRIMARY KEY, key TEXT UNIQUE, label TEXT, expires INTEGER);
 CREATE TABLE IF NOT EXISTS board (id INTEGER PRIMARY KEY CHECK(id=1), revision INTEGER, data TEXT);
 INSERT OR IGNORE INTO board VALUES(1,0,NULL);`;
// Use the same attachment limits on normal writes and recovered snapshots.
function sourceStats(board) {
  let encoded = 0,
    files = 0,
    bytes = 0,
    archivedFiles = 0;
  const archived = new Set(board.archived);
  for (const task of board.tasks) {
    for (const file of task.sources || []) {
      const size = Buffer.byteLength(file.bytes, "base64");
      check(size <= 262144, "Source file is larger than 256 KiB.");
      encoded += file.bytes.length;
      check(encoded <= 2796204, "Source file storage is full.");
      files++;
      bytes += size;
      if (task.bin === "archive" || archived.has(task.p)) archivedFiles++;
    }
  }
  return { files, bytes, archivedFiles };
}
const models = { shared, personal, sourceStats };
export const verifyWorkspaceBackup = (file) => inspectBackup(file, models);
export const backupWorkspace = (dir, file) => backup(dir, file, models);
export const restoreWorkspace = (file, dest) =>
  restore(file, dest, models, base);
export function storage(dir, clock = Date.now, reviewerRegistry = () => []) {
  refuseIncomplete(dir);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const sql = new DatabaseSync(join(dir, "veritas.sqlite"));
  try {
    initialize(sql, dir, models, base);
  } catch (err) {
    sql.close();
    throw err;
  }

  const get = (q, ...values) => sql.prepare(q).get(...values),
    run = (q, ...values) => sql.prepare(q).run(...values);
  const board = () => get("SELECT * FROM board");
  const initial = () =>
    !get("SELECT 1 FROM users") &&
    !get("SELECT owner FROM installation").owner &&
    !get("SELECT 1 FROM audit WHERE action IN ('setup','restore')");
  const bump = () => run("UPDATE board SET revision=revision+1");
  const transaction = (fn) => {
    sql.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      sql.exec("COMMIT");
      return result;
    } catch (e) {
      sql.exec("ROLLBACK");
      throw e;
    }
  };
  const {
    id: workspace,
    host,
    name: teamName,
  } = get("SELECT * FROM installation");
  let privateRounds;
  const rounds=()=>privateRounds??=reviewRounds(dir,workspace,clock,reviewerRegistry);
  const team = host ? { host, name: teamName } : null;
  const audit = (actor, action, target = null, queue = false) =>
    run(
      "INSERT INTO " +
        (queue ? "pending_audit" : "audit") +
        " VALUES(?,?,?,?,?,?)",
      randomUUID(),
      workspace,
      actor,
      action,
      target,
      Date.now(),
    );
  // Revocation and its receipt commit together. Draining the receipt can be retried independently.
  function drain() {
    try {
      transaction(() => {
        run("INSERT INTO audit SELECT * FROM pending_audit");
        run("DELETE FROM pending_audit");
      });
    } catch {
      console.error("Access audit delivery pending. Retry on restart.");
    }
  }
  function deny(actor, action, target, fn) {
    let result;
    try {
      result = transaction(() => {
        const receipt = fn();
        audit(actor, action, target, true);
        return receipt;
      });
    } catch (error) {
      if (error.status) throw error;
      check(
        false,
        "Access change could not be saved. Retry before assuming access has ended.",
        503,
      );
    }
    drain();
    return result;
  }
  drain();
  const expire = () => {
    run("DELETE FROM sessions WHERE expires<=? OR idle<=?", clock(), clock());
    run("DELETE FROM invites WHERE accepted IS NULL AND expires<=?", clock());
  };
  const day = 86400000;
  function session(key, touch = false) {
    return sessionByHash(digest(key), touch);
  }
  function sessionByHash(hashKey, touch = false) {
    const now = clock();
    const u = get(
      `SELECT users.*, sessions.idle AS idleUntil FROM sessions JOIN users ON users.id=sessions.user
      JOIN installation ON installation.id=sessions.workspace
      WHERE sessions.key=? AND sessions.workspace=? AND sessions.expires>? AND sessions.idle>?
        AND users.credential=sessions.credential
        AND ((users.slot=0 AND users.role='owner' AND installation.owner=users.id)
           OR (users.slot>0 AND users.role IN ('admin','member','reviewer','viewer')))`,
      hashKey,
      workspace,
      now,
      now,
    );
    if (touch && u && u.idleUntil < now + day)
      run("UPDATE sessions SET idle=? WHERE key=?", now + day, hashKey);
    return u;
  }
  function issue(id, oldKey, client = "Browser") {
    if (oldKey) run("DELETE FROM sessions WHERE key=?", digest(oldKey));
    const key = token(),
      now = clock();
    check(
      run(
        `INSERT INTO sessions(key,user,expires,workspace,credential,idle,client)
        SELECT ?,id,?,?,credential,?,? FROM users WHERE id=? AND role IN ('owner','admin','member','reviewer','viewer')`,
        digest(key),
        now + 14 * day,
        workspace,
        now + day,
        client,
        id,
      ).changes,
      "Account unavailable.",
      403,
    );
    check(session(key), "Account unavailable.", 403);
    return key;
  }
  async function auth(action, b, oldKey, client) {
    check(["setup", "join", "login", "recover"].includes(action));
    check(
      !team || action !== "setup",
      "Only the host operator can create team ownership.",
      403,
    );
    const username = String(b.username || "")
      .trim()
      .toLowerCase();
    check(
      /^[a-z0-9][a-z0-9._-]{1,47}$/.test(username),
      "Use 2–48 letters, numbers, periods, dashes or underscores.",
    );
    const user = get("SELECT * FROM users WHERE username=?", username);
    const password = await hash(
      b.password,
      action === "login" || (action === "join" && team)
        ? user?.password?.split(".")[0]
        : undefined,
    );
    return transaction(() => {
      expire();
      const recovery = token();
      const invitation =
        team && action === "join"
          ? get(
              "SELECT * FROM invites WHERE key=? AND username=? AND accepted IS NULL AND expires>?",
              digest(String(b.code)),
              username,
              clock(),
            )
          : null;
      if (team && action === "join") {
        check(
          invitation &&
            invitation.recipient &&
            run(
              "UPDATE invites SET key=NULL,accepted=? WHERE id=? AND accepted IS NULL",
              clock(),
              invitation.id,
            ).changes,
          "Invalid or expired invitation.",
          403,
        );
        if (user) {
          check(
            user.id === invitation.recipient &&
              user.role === invitation.role &&
              user.password &&
              timingSafeEqual(
                Buffer.from(password),
                Buffer.from(user.password),
              ) &&
              get(
                "SELECT 1 FROM users WHERE id=? AND password=? AND role=? AND role!='removed'",
                user.id,
                password,
                invitation.role,
              ),
            "Invalid or expired invitation.",
            403,
          );
          audit(user.id, "join", invitation.id);
          bump();
          return { actor: user.id, accepted: true };
        }
      }
      const id = user?.id || invitation?.recipient || randomUUID();
      if (action === "setup" || action === "join") {
        const name = String(b.name || "").trim();
        check(name && name.length <= 100, "Enter a display name.");
        if (action === "setup")
          check(initial(), "This workspace already has an owner.", 409);
        else if (!team)
          check(
            run(
              "DELETE FROM invites WHERE key=? AND expires>?",
              digest(String(b.code)),
              Date.now(),
            ).changes,
            "Invalid or expired invitation.",
            403,
          );
        check(
          !user && !get("SELECT 1 FROM users WHERE username=?", username),
          "Username already in use.",
          409,
        );
        const slot =
          action === "setup" ? 0 : get("SELECT max(slot)+1 AS n FROM users").n;
        if (action === "join")
          check(
            slot > 0 &&
              get(
                "SELECT 1 FROM users JOIN installation ON users.id=installation.owner WHERE role='owner' AND slot=0",
              ),
            "Owner unavailable.",
            403,
          );
        if (action === "setup")
          check(
            run("UPDATE installation SET owner=? WHERE owner IS NULL", id)
              .changes,
          );
        run(
          "INSERT INTO users(slot,id,username,name,role,password,recovery,prefs) VALUES(?,?,?,?,?,?,?,?)",
          slot,
          id,
          username,
          name,
          slot ? invitation?.role || "member" : "owner",
          password,
          digest(recovery),
          JSON.stringify(defaults),
        );
        bump();
      } else if (action === "recover") {
        check(
          run(
            "UPDATE users SET recovery=?,password=?,credential=credential+1 WHERE id=? AND recovery=? AND role<>'removed'",
            digest(recovery),
            password,
            id,
            digest(String(b.code)),
          ).changes,
          "Invalid username or recovery key.",
          403,
        );
        run("DELETE FROM sessions WHERE user=?", id);
      } else {
        check(
          user?.password &&
            timingSafeEqual(
              Buffer.from(password),
              Buffer.from(user.password),
            ) &&
            get("SELECT 1 FROM users WHERE id=? AND password=?", id, password),
          "Incorrect username or password.",
          403,
        );
      }
      audit(id, action, invitation?.id || id);
      if (invitation) return { actor: id, recovery, accepted: true };
      const key = issue(id, oldKey, client);
      return {
        key,
        actor: id,
        recovery: action === "login" ? undefined : recovery,
      };
    });
  }
  const discussion = rooms(sql, workspace, transaction, clock, check);
  function read(u) {
    const { revision, data } = board();
    const sharedBoard = JSON.parse(data);
    const { unread, threads } = discussion.summary(u.id, sharedBoard);
    const accounts = sql
      .prepare("SELECT id,username,name,role FROM users ORDER BY slot")
      .all();
    const photos = Object.fromEntries(sql.prepare(
      "SELECT slot, json_extract(prefs,'$.avatar') AS photo FROM users WHERE role!='removed' AND slot!=? AND json_type(prefs,'$.avatar')='text'"
    ).all(u.slot).map(row=>[row.slot,row.photo]));
    const invites = ["owner", "admin"].includes(u.role)
      ? sql
          .prepare(
            "SELECT id,label,expires,username,role,accepted FROM invites WHERE accepted IS NOT NULL OR expires>? ORDER BY rowid DESC",
          )
          .all(clock())
      : [];
    return {
      workspace,
      team,
      slot: u.slot,
      revision,
      version: u.version,
      accounts,
      ...(Object.keys(photos).length ? { photos } : {}),
      invites,
      ...(["owner", "admin"].includes(u.role)
        ? {
            agentTokens: sql
              .prepare(
                "SELECT id,label,expires FROM agent_tokens WHERE expires>? ORDER BY rowid",
              )
              .all(clock()),
          }
        : {}),
      shared: sharedBoard,
      roomUnread: unread,
      taskUnread: threads,
      prefs: JSON.parse(u.prefs),
    };
  }
  function activeTask(content, id) {
    const task = content?.tasks.find((t) => t.id === id);
    check(content && visibleTask(content, task), "Task unavailable.", 404);
    return task;
  }
  function taskOperation(u, input, resource) {
    const base = { workspace: z.literal(workspace) };
    if (input.action === "list") {
      const { task } = list
        .extend({ ...base, action: z.literal("list") })
        .parse(input);
      const { data, revision } = board(),
        content = JSON.parse(data);
      const row = activeTask(content, task);
      if (resource === "tasks")
        return {
          workspace,
          task,
          revision,
          version: u.version,
          title: row.title,
          desc: typeof row.desc === "string" ? row.desc : "",
          date: row.date,
        };
      if (resource === "assignments") {
        const members = sql
          .prepare("SELECT id,username,role FROM users ORDER BY slot")
          .all();
        return {
          revision,
          version: u.version,
          task,
          workspace,
          owner: members[row.owner]?.id ?? null,
          reviewer: members[row.reviewer]?.id ?? null,
          watchers: row.watchers ?? [],
          executor: row.executor ?? null,
          members: members.filter((m) => m.role !== "removed"),
        };
      }
      return {
        revision,
        version: u.version,
        links: connections(content, task),
      };
    }
    check(
      !["viewer", "reviewer"].includes(u.role),
      "Editing access required.",
      403,
    );
    const schema =
      resource === "tasks"
        ? taskEdit.extend({ action: z.literal("edit") })
        : resource === "assignments"
          ? assign.extend({ action: z.literal("assign") })
          : edit;
    const change = schema.extend(base).parse(input);
    return write(u, change, false, true);
  }
  function write(
    u,
    b,
    restoreField = false,
    taskChange = false,
    engines = [],
    queue = {},
    gitChange = false,
    maximumBytes = 8388608,
  ) {
    return transaction(() => {
      const state = board();
      const current = get(
        "SELECT version,role,credential FROM users WHERE id=?",
        u.id,
      );
      check(
        current &&
          current.role === u.role &&
          current.credential === u.credential &&
          current.role !== "removed",
        "Access changed.",
        403,
      );
      const mutation =
        b.mutation === undefined ? null : z.uuid().parse(b.mutation);
      const signature =
        mutation &&
        fingerprint(taskChange ? { linkChange: true, b } : { restoreField, b });
      if (mutation) {
        const receipt = get(
          "SELECT * FROM mutations WHERE actor=? AND request=?",
          u.id,
          mutation,
        );
        if (receipt) {
          check(
            receipt.fingerprint === signature,
            "This request ID has been used.",
            409,
          );
          return { revision: receipt.revision, version: receipt.version };
        }
      }
      check(
        b.revision === state.revision &&
          b.version === current.version &&
          current.version === u.version,
        "A newer version is available. Reload before editing again.",
        409,
      );
      let initialBriefTask;
      if (taskChange) {
        let data = JSON.parse(state.data);
        if (taskChange === "workspace" && b.action === "initialize") {
          check(!data && u.role === "owner", "Owner and empty workspace required.", 403);
          data = {projects:[b.project],types:[b.type],tasks:[],messages:[],templates:[]};
        } else if (taskChange === "workspace") {
          if (b.action === "replace")
            b.patch = z.strictObject(shared.shape).partial().parse(b.patch);
          applyCommand(data, b, check, u);
          if (b.action === "create" && b.prd) initialBriefTask = data.tasks[0].id;
        } else if (b.action === "edit") {
          const task = activeTask(data, b.task);
          check(task.s !== 3, "Reopen the task before editing.");
          const changed = Object.keys(b.patch).filter(
            (key) => (task[key] ?? "") !== b.patch[key],
          );
          check(changed.length, "Task fields are unchanged.");
          if (task.decision && changed.some((key) => key !== "date"))
            task.decision = "Earlier decision · review updated work";
          for (const key of changed) task[key] = b.patch[key];
        } else if (b.action === "assign") {
          const task = activeTask(data, b.task);
          let changed = false;
          for (const field of ["owner", "reviewer"]) {
            if (!(field in b.patch)) continue;
            const id = b.patch[field];
            const slot =
              id === null
                ? -1
                : get(
                    "SELECT slot FROM users WHERE id=? AND role!='removed'",
                    id,
                  )?.slot;
            check(slot !== undefined, "Choose an active workspace member.");
            if (task[field] !== slot) {
              task[field] = slot;
              changed = true;
            }
          }
          if (
            b.patch.watchers &&
            JSON.stringify(task.watchers ?? []) !==
              JSON.stringify(b.patch.watchers)
          ) {
            task.watchers = b.patch.watchers;
            changed = true;
          }
          check(changed, "Assignments are unchanged.");
        } else {
          check(data, "Task unavailable.", 404);
          const error = updateLink(data, b.task, b.link, b.action === "add");
          check(!error, error);
        }
        b = { ...b, name: u.name, data: { ...data, ...JSON.parse(u.prefs) } };
      }
      if (restoreField) {
        check(
          !["viewer", "reviewer"].includes(u.role),
          "Editing access required.",
          403,
        );
        const row = get(
          "SELECT * FROM journal WHERE seq=? AND task=?",
          index.parse(b.seq),
          index.parse(b.task),
        );
        const value = proposed(row && unpack(row), b.field);
        const data = JSON.parse(state.data);
        const target = data?.tasks.find((t) => t.id === b.task);
        check(
          target &&
            value !== null &&
            target[b.field] !== value &&
            target.s !== 3,
          "Field cannot be restored.",
        );
        target[b.field] = value;
        b = { ...b, name: u.name, data: { ...data, ...JSON.parse(u.prefs) } };
      }
      // Old clients omit newer fields. Explicit [] or null clears them.
      if (state.data && Array.isArray(b.data?.tasks)) {
        const saved = JSON.parse(state.data);
        const prior = new Map(saved.tasks.map((t) => [t.id, t]));
        const tasks = b.data.tasks.map((t) => {
          const original = prior.get(t?.id);
          if (!original) return t;
          if (original.executor && t.executor === null)
            check(
              u.role === "owner",
              "Only the owner can clear the task agent.",
              403,
            );
          const row = { ...t };
          for (const key of [
            ...planningHistory,
            "gate",
            "parent",
            "priority",
            "costCents",
            "links",
            "watchers",
            "executor",
            "importRef",
            "commits",
          ])
            if (row[key] === undefined && original[key] !== undefined)
              row[key] = original[key];
          return row;
        });
        b = {
          ...b,
          data: {
            ...(saved.resourceArchive?{resourceArchive:saved.resourceArchive}:{}),
            ...(saved.templateArchive?{templateArchive:saved.templateArchive}:{}),
            ...(saved.resources ? {resources: saved.resources} : {}),
            ...(saved.workflows ? {workflows: saved.workflows} : {}),
            ...(saved.removedActions ? { removedActions: saved.removedActions } : {}),
            ...(saved.workNotes ? {workNotes:saved.workNotes} : {}),
            ...(saved.gallery ? {gallery:saved.gallery} : {}),
            ...(saved.deliveries ? {deliveries: saved.deliveries} : {}),
            ...(saved.goalEvents ? { goalEvents: saved.goalEvents } : {}),
            ...(saved.helperProfiles
              ? { helperProfiles: saved.helperProfiles }
              : {}),
            ...b.data,
            tasks,
          },
        };
      }
      const content = shared.parse(b.data),
        prefs = personal.parse(b.data);
      // Task extension fields may round-trip, but only admission owns execution state.
      for (const row of content.tasks) {
        for (const key of [
          "holder",
          "holders",
          "lease",
          "claimToken",
          "attemptId",
          "queueId",
          "sessionId",
        ])
          delete row[key];
      }
      check(
        prefs.defaultAgent === JSON.parse(u.prefs).defaultAgent,
        "Change the default agent in Settings.",
        403,
      );
      // Routing metadata is server-owned. The user controls only read state and preferences.
      const storedPrefs = JSON.parse(u.prefs);
      if (prefs.procedureDrafts === undefined && storedPrefs.procedureDrafts)
        prefs.procedureDrafts=storedPrefs.procedureDrafts;
      if (prefs.avatar === undefined && storedPrefs.avatar)
        prefs.avatar = storedPrefs.avatar;
      if (storedPrefs.notices) prefs.notices = storedPrefs.notices;
      else delete prefs.notices;
      const knownAlerts = new Set([
        ...storedPrefs.alerts,
        ...(prefs.notices ?? []).map((n) => n.task),
      ]);
      prefs.alerts = [
        ...new Set(prefs.alerts.filter((id) => knownAlerts.has(id))),
      ];
      pruneInbox(prefs, content, u);
      prunePins(prefs, content);
      const directory = sql
        .prepare("SELECT id,role,username FROM users ORDER BY slot")
        .all();
      const members = directory.length;
      check(
        content.tasks.every(
          (t) =>
            t.p < content.projects.length &&
            t.owner < members &&
            t.reviewer < members &&
            t.type < content.types.length,
        ) &&
          new Set(content.tasks.map((t) => t.id)).size === content.tasks.length,
      );
      const validTools = (s) =>
        !s.tools || s.tools.every((i) => i < (content.actions?.length || 0));
      check(
        (content.sops || []).every(
          (s) => validTools(s) && (s.history || []).every(validTools),
        ),
      );
      if (content.order)
        check(
          content.order.length === content.types.length &&
            new Set(content.order).size === content.order.length &&
            content.order.every((i) => i < content.types.length),
        );
      const name = z.string().trim().min(1).max(100).parse(b.name);
      const old = JSON.parse(state.data);
      // API clients may reopen work without clearing the earlier verdict.
      const priorTasks = new Map(old?.tasks.map(t => [t.id, t]));
      for (const task of content.tasks) {
        const prior = priorTasks.get(task.id);
        const before = prior?.agentNotices ?? [];
        const after = task.agentNotices ?? [];
        if (!equal(before, after)) {
          const notice = after.at(-1);
          check(prior && !task.bin && task.p === prior.p && notice?.project === task.p &&
            !old.archived?.includes(task.p) && !content.archived?.includes(task.p) &&
            after.length === before.length + 1 && equal(before,after.slice(0,-1)) &&
            !before.some(item => item.ref === notice.ref) && u.role === "owner" &&
            queue?.attemptStatus?.(task.id,notice.ref) === notice.status,
            "Check the project and the selected agent session before sharing its status.",409);
        }
        if (["Approved", "Changes requested"].includes(task.decision) && prior?.decision === task.decision &&
            ((prior.s === 3 && task.s !== 3) ||
              (task.s !== 3 && !equal(reviewEvidence(prior), reviewEvidence(task)))))
          task.decision = "Earlier decision · review updated work";
      }
      check(
        equal(old?.recurring, content.recurring),
        "Manage recurring work from Settings.",
        403,
      );
      const deliveryIssue=noteError(old,content,directory,u.id,digest)||galleryError(old,content,directory,u.id)||deliveryError(old,content,directory,u.id);
      check(!deliveryIssue,deliveryIssue);
      if(old && (privateRounds || existsSync(join(dir,"private-reviews.sqlite")))) {
        const required=new Set(content.tasks.filter(t=>t.s===3&&priorTasks.get(t.id)?.s!==3).map(t=>t.id));
        const event=content.deliveries?.[old.deliveries?.length??0];
        if(event && ["preview","approve","confirm","sent"].includes(event.kind)){
          const plan=content.deliveries.find(row=>row.id===event.delivery);
          for(const item of plan.items) required.add(item.id);
        }
        for(const t of content.tasks) if(required.has(t.id)) rounds().checkCompletion(content,t,directory);
      }
      const goalIssue = goalError(old, content, u.id);
      check(!goalIssue, goalIssue);
      const added = content.goalEvents?.[old?.goalEvents?.length ?? 0];
      if (added?.run)
        check(
          u.role === "owner" && queue?.mayCite?.(added.task, added.run),
          "Agent attempt unavailable.",
          403,
        );
      const gateIssue = gateError(old, content, directory, u);
      check(!gateIssue, gateIssue);
      const previousWorkflows = old?.workflows ?? [];
      const nextWorkflows = content.workflows ?? [];
      if (!equal(previousWorkflows, nextWorkflows)) {
        check(!["viewer", "reviewer"].includes(u.role), "Workflow editing is unavailable.", 403);
        check(new Set(nextWorkflows.map(workflow => workflow.id)).size === nextWorkflows.length,
          "Workflow identifiers must be unique.");
        for (const previous of previousWorkflows) {
          const next = nextWorkflows.find(workflow => workflow.id === previous.id);
          check(next && equal(previous.editions, next.editions.slice(0, previous.editions.length)),
            "Workflow editions changed. Reload and try again.", 409);
        }
      }
      const versionError = playbookError(old, content, u.id, u.slot);
      check(!versionError, versionError);
      const issueError = importError(old, content);
      check(!issueError, issueError);
      const actorError = assignmentError(
        old,
        content,
        directory,
        !team && u.role === "owner" ? engines : [],
        u,
        queue,
      );
      check(!actorError, actorError);
      for (const id of queue.reserved ?? []) {
        const t = content.tasks.find((t) => t.id === id);
        check(
          t &&
            !t.bin &&
            visibleTask(content, t) &&
            t.p === old?.tasks.find((item) => item.id === id)?.p,
          "Finish or cancel the agent session before moving or archiving this task.",
          409,
        );
      }
      const archiveError = validateArchive(old, content, clock());
      check(!archiveError, archiveError);
      const json = JSON.stringify(content);
      if(taskChange==="workspace")
        check(Buffer.byteLength(json)<maximumBytes-1024,"Leave room for subsequent board saves.",413);
      check(
        u.role !== "viewer" || json === state.data,
        "Viewer access is read-only.",
        403,
      );
      check(
        content.messages.every((e) => e[0] < members) &&
          content.tasks.every((t) => t.events.every((e) => e[0] < members)) &&
          content.projectInfo?.some(
            (info) =>
              info && (info.manager >= members || info.owner >= members),
          ) !== true,
      );
      const profileChanged = name !== u.name ||
        (prefs.avatar ?? null) !== (storedPrefs.avatar ?? null);
      if (json !== state.data || profileChanged) {
        if (u.role === "reviewer") verifyReviewer(old, content, u);
        verifyHistory(old, content, u, gitChange, directory, workspace,
          id => get("SELECT 1 FROM room_messages WHERE task=? LIMIT 1",id), initialBriefTask);
        check(
          !old || content.projects.length >= old.projects.length,
          "Archive projects to keep their history.",
        );
        if (old) notifyTasks(sql, u, content, old);
        recordWorkspace(audit, u.id, old, content, profileChanged);
        record(sql, old, content, u, state.revision + 1, clock());
        run("UPDATE board SET data=?, revision=revision+1", json);
      }
      run(
        "UPDATE users SET prefs=?,name=?,version=version+1 WHERE id=?",
        JSON.stringify(prefs),
        name,
        u.id,
      );
      const result = { revision: board().revision, version: u.version + 1 };
      if (mutation)
        run(
          "INSERT INTO mutations VALUES(?,?,?,?,?)",
          u.id,
          mutation,
          signature,
          result.revision,
          result.version,
        );
      return result;
    });
  }
  function pauseForAccount(id) {
    const data = JSON.parse(board().data);
    if (!data?.recurring?.length) return;
    const slot = get("SELECT slot FROM users WHERE id=?", id).slot;
    for (const r of data.recurring) if (r.actor === slot) r.paused = true;
    run("UPDATE board SET data=?", JSON.stringify(data));
  }

  function recurring(user, command, routes = []) {
    return transaction(() => {
      const { data, revision } = board();
      const content = JSON.parse(data);
      if (user) {
        check(
          get(
            "SELECT 1 FROM users WHERE id=? AND role=? AND credential=? AND role IN ('owner','admin')",
            user.id,
            user.role,
            user.credential,
          ),
          "Ask an owner or admin to manage recurring work.",
          403,
        );
        check(
          content && revision === command.revision,
          "Workspace changed. Refresh and retry.",
          409,
        );
        const error = configure(content, command, user.slot, clock(), user.role === "owner" ? routes : []);
        if (!error) audit(user.id, "recurrence");
        check(!error, error);
      } else {
        if (!content?.recurring?.length) return false;
        const accounts = sql
          .prepare("SELECT id,role FROM users ORDER BY slot")
          .all();
        const before = content.tasks.length;
        const now = clock();
        if (!runDue(content, accounts, now, routes)) return false;
        for (const task of content.tasks.slice(
          0,
          content.tasks.length - before,
        ))
          record(
            sql,
            null,
            { tasks: [task] },
            accounts[task.events[0][0]],
            revision + 1,
            now,
            "system",
          );
      }
      run(
        "UPDATE board SET data=?,revision=revision+1",
        JSON.stringify(shared.parse(content)),
      );
      return true;
    });
  }
  function admin(u, action, b) {
    check(
      get(
        "SELECT 1 FROM users WHERE id=? AND role=? AND credential=?",
        u.id,
        u.role,
        u.credential,
      ),
      "Access changed.",
      403,
    );

    check(
      workspaceActionAllowed(u.role, action),
      "Owner access required.",
      403,
    );
    if (action === "issueToken" || action === "revokeToken") {
      const apply = () => {
        check(
          get(
            "SELECT 1 FROM users WHERE id=? AND role=? AND credential=?",
            u.id,
            u.role,
            u.credential,
          ) && b.revision === board().revision,
          "Access or workspace changed. Refresh Settings.",
          409,
        );
        if (action === "revokeToken") {
          check(
            run("DELETE FROM agent_tokens WHERE id=?", z.uuid().parse(b.id))
              .changes,
            "Token unavailable.",
            404,
          );
          bump();
          return {};
        }
        check(
          Object.keys(b).every(field =>
            ["label", "revision", "version", "workspace", "workspaceId"].includes(field),
          ),
          "Agent tokens only read board totals. Send a label and the current revision.",
        );
        run("DELETE FROM agent_tokens WHERE expires<=?", clock());
        check(
          get("SELECT count(*) AS n FROM agent_tokens").n < 50,
          "Revoke an unused token first.",
        );
        const code = token(),
          id = randomUUID();
        run(
          "INSERT INTO agent_tokens VALUES(?,?,?,?,?,?)",
          id,
          u.id,
          u.credential,
          digest(code),
          z.string().trim().min(1).max(60).parse(b.label),
          clock() + 30 * day,
        );
        audit(u.id, action, id);
        bump();
        return { code };
      };
      return action === "issueToken"
        ? transaction(apply)
        : deny(u.id, action, b.id, apply);
    }
    if (["role", "remove"].includes(action) && b.previous !== undefined)
      check(
        get(
          "SELECT 1 FROM users WHERE id=? AND role=?",
          z.uuid().parse(b.id),
          z.string().parse(b.previous),
        ),
        "Role changed. Refresh and retry.",
        409,
      );
    // Preserve the reviewed revision while retiring the current verdict.
    function retireApprovals(id) {
      if (privateRounds || existsSync(join(dir, "private-reviews.sqlite")))
        rounds().withdrawAccount(id);
      const member = get("SELECT slot,role,prefs FROM users WHERE id=?", id);
      const { slot } = member;
      const state = board();
      const old = JSON.parse(state.data);
      if (old && member.role === "viewer") {
        const profile = JSON.parse(member.prefs);
        pruneInbox(profile, old, member);
        const prefs = JSON.stringify(profile);
        if (prefs !== member.prefs)
          run("UPDATE users SET prefs=?,version=version+1 WHERE id=?", prefs, id);
      }
      const affected = old?.tasks.filter(task =>
        task.decision === "Approved" &&
        task.events.findLast(e => e[3] === "decision")?.[0] === slot
      );
      if (!affected?.length) return;
      const data = structuredClone(old);
      const ids = new Set(affected.map(task => task.id));
      for (const task of data.tasks)
        if (ids.has(task.id)) task.decision = "Earlier decision · review updated work";
      recordWorkspace(audit, u.id, old, data, false);
      record(sql, old, data, u, state.revision + 1, clock());
      run("UPDATE board SET data=?", JSON.stringify(data));
    }
    if (action === "remove") {
      const id = z.uuid().parse(b.id);
      check(id !== u.id);
      return deny(u.id, "remove", id, () => {
        check(
          run(
            "UPDATE users SET role='removed',prefs=json_set(json_remove(prefs,'$.pins','$.notices','$.mutedTasks'),'$.alerts',json('[]')),password=NULL,recovery=NULL,credential=credential+1 WHERE id=? AND slot>0 AND role<>'removed'",
            id,
          ).changes,
        );
        run("DELETE FROM sessions WHERE user=?", id);
        retireApprovals(id);
        pauseForAccount(id);
        bump();
        return {};
      });
    }
    if (action === "role") {
      const roles = ["viewer", "reviewer", "member", "admin"];
      const id = z.uuid().parse(b.id);
      check(roles.includes(b.role) && id !== u.id);
      const previous = get("SELECT role FROM users WHERE id=?", id)?.role;
      check(roles.includes(previous));
      const update = () => {
        check(
          run(
            "UPDATE users SET role=? WHERE id=? AND role=?",
            b.role,
            id,
            previous,
          ).changes,
          "Role changed. Refresh and retry.",
          409,
        );
        if (b.role === "viewer" && previous !== "viewer") retireApprovals(id);
        // A later promotion must not restore a grant withdrawn on demotion.
        if (previous === "admin" && b.role !== "admin") {
          const data = JSON.parse(board().data);
          if (
            data?.goalEvents?.some((e) => e.kind === "waive" && e.actor === id)
          ) {
            for (const goal of projectGoals(data.goalEvents).values()) {
              for (const task of goal.tasks)
                for (const check of goal.checks.values()) {
                  const permission = checkPermission(goal, check, task);
                  if (permission?.grant?.actor === id) {
                    data.goalEvents.push({
                      id: randomUUID(),
                      actor: u.id,
                      at: Date.now(),
                      kind: "revoke",
                      task,
                      goal: goal.id,
                      check: check.id,
                      permission: permission.id,
                    });
                  }
                }
            }
            run("UPDATE board SET data=?", JSON.stringify(data));
          }
        }
        if (b.role !== "admin") pauseForAccount(id);
        bump();
        return {};
      };
      if (roles.indexOf(b.role) < roles.indexOf(previous))
        return deny(u.id, "role", id, update);
      return transaction(() => {
        audit(u.id, "role", id);
        return update();
      });
    }
    expire();
    if (action === "invite")
      return transaction(() => {
        const code = token(),
          inviteId = randomUUID();
        let label = z.string().trim().min(1).max(100).parse(b.label);
        let username = null,
          recipient = null,
          role = null;
        if (team) {
          if (b.resend) {
            const previous = get(
              "SELECT * FROM invites WHERE id=? AND accepted IS NULL AND username IS NOT NULL",
              z.uuid().parse(b.resend),
            );
            check(previous, "Invitation unavailable.", 404);
            ({ username, recipient, role, label } = previous);
            run("DELETE FROM invites WHERE id=?", previous.id);
          } else {
            check(
              b.verified === true,
              "Verify this recipient before inviting.",
            );
            username = z
              .string()
              .trim()
              .toLowerCase()
              .regex(/^[a-z0-9][a-z0-9._-]{1,47}$/)
              .parse(b.username);
            role = z.enum(["member", "reviewer", "viewer"]).parse(b.role);
            check(
              !get(
                "SELECT 1 FROM invites WHERE username=? AND accepted IS NULL",
                username,
              ),
              "Resend the pending invitation instead.",
              409,
            );
          }
          const existing = get(
            "SELECT id,role FROM users WHERE username=?",
            username,
          );
          check(
            !existing ||
              (existing.role === role &&
                (!recipient || recipient === existing.id)),
            "Choose an eligible recipient and their current role.",
            403,
          );
          recipient = recipient || existing?.id || randomUUID();
        }
        run(
          "INSERT INTO invites(id,key,label,expires,username,recipient,role) VALUES(?,?,?,?,?,?,?)",
          inviteId,
          digest(code),
          label,
          clock() + day,
          username,
          recipient,
          role,
        );
        audit(u.id, "invite", inviteId);
        return { code };
      });
    if (action === "revoke") {
      const id = z.uuid().parse(b.id);
      return deny(u.id, "revoke", id, () => {
        run("DELETE FROM invites WHERE id=? AND accepted IS NULL", id);
        return {};
      });
    }
    check(action === "resetMember" && b.id !== u.id);
    return transaction(() => {
      audit(u.id, "resetMember", z.uuid().parse(b.id));
      const code = token();
      check(
        run(
          "UPDATE users SET recovery=?,password=NULL,credential=credential+1 WHERE id=? AND role<>'removed'",
          digest(code),
          b.id,
        ).changes,
      );
      run("DELETE FROM sessions WHERE user=?", b.id);
      return { code };
    });
  }
  return {
    initial,
    lastRestore: () => get("SELECT MAX(at) AS at FROM audit WHERE action='restore' AND actor='operator' AND workspace=?", workspace).at,
    recurring,
    startStream(events) {return startStream(sql,events);},
    isOwnEvent(key) {
      const match = /^(?:event:)?([a-f0-9-]{36})\.[1-9]\d*$/i.exec(key);
      return !!match && match[1].toLowerCase() === sql.prepare('SELECT epoch FROM stream').get().epoch;
    },
    journalPage(stream,board,project,pending,accounts){return journalPage(sql,stream,board,project,pending,accounts);},
    createdTask(u, revision) {
      check(u.role==="owner","Owner access required.",403);
      const rows=sql.prepare("SELECT task FROM journal WHERE actor=? AND revision=? AND created=1 LIMIT 2").all(u.id,revision);
      check(rows.length===1,"Check the original task receipt.",409);
      return rows[0].task;
    },
    migrationReceipt(u, request) {
      check(u.role==="owner","Owner access required.",403);
      const row=get("SELECT revision FROM mutations WHERE actor=? AND request=?",u.id,z.uuid().parse(request));
      return {receipt: row ?? null};
    },
    saveInbox(u, b) {
      return transaction(() => {
        check(
          b.workspace === workspace && u.role !== "removed",
          "Access changed.",
          403,
        );
        const profile = JSON.parse(u.prefs);
        const known = new Set([
          ...profile.alerts,
          ...(profile.notices ?? []).map((n) => n.task),
        ]);
        profile.alerts = [
          ...new Set(
            z
              .array(index)
              .parse(b.alerts)
              .filter((id) => known.has(id)),
          ),
        ];
        profile.quiet = noticePrefs.quiet.parse(b.quiet);
        profile.mutedTasks = noticePrefs.mutedTasks.parse(b.mutedTasks);
        const content = JSON.parse(board().data);
        if (content) pruneInbox(profile, content, u);
        const prefs = JSON.stringify(profile);
        if (b.version + 1 === u.version && prefs === u.prefs)
          return { version: u.version };
        check(
          b.version === u.version &&
            run(
              "UPDATE users SET prefs=?,version=version+1 WHERE id=? AND role=? AND credential=? AND version=?",
              prefs,
              u.id,
              u.role,
              u.credential,
              u.version,
            ).changes,
          "Inbox changed. Refresh before saving.",
          409,
        );
        return { version: u.version + 1 };
      });
    },
    transferSettings(u, b) {
      return transaction(() => {
        const settings = settingsUpdate(u, b);
        check(
          b.version === u.version &&
            run(
              "UPDATE users SET prefs=?,version=version+1 WHERE id=? AND role=? AND credential=? AND version=?",
              JSON.stringify({ ...JSON.parse(u.prefs), ...settings }),
              u.id,
              u.role,
              u.credential,
              u.version,
            ).changes,
          "Preferences changed. Refresh Settings.",
          409,
        );
        return { version: u.version + 1, settings };
      });
    },
    setDefaultAgent(u, b, available) {
      return transaction(() => {
        check(
          u.role === "owner" && !team && available.length,
          "Local agent access required.",
          403,
        );
        check(
          b.engine === "" || available.includes(b.engine),
          "Agent unavailable.",
        );
        const prefs = JSON.parse(u.prefs);
        if (b.engine) prefs.defaultAgent = b.engine;
        else delete prefs.defaultAgent;
        check(
          board().revision === b.revision &&
            run(
              "UPDATE users SET prefs=?,version=version+1 WHERE id=? AND role='owner' AND credential=? AND version=?",
              JSON.stringify(prefs),
              u.id,
              u.credential,
              index.parse(b.version),
            ).changes &&
            b.version === u.version,
          "Preferences changed. Refresh Settings.",
          409,
        );
        return { version: u.version + 1 };
      });
    },
    agentSummary(code) {
      const agent = get(
        `SELECT a.id FROM agent_tokens a JOIN users u ON u.id=a.issuer
        WHERE a.digest=? AND a.expires>? AND a.credential=u.credential AND u.role IN ('owner','admin')`,
        digest(code),
        clock(),
      );
      check(agent, "Agent access expired or revoked.", 401);
      const data = JSON.parse(board().data);
      const counts = [0, 0, 0, 0];
      for (const t of data?.tasks || [])
        if (visibleTask(data, t)) counts[t.s]++;
      return { agent: agent.id, counts };
    },
    feed: (params) => feed(sql, workspace, params, check),
    metrics() {
      const { data, revision } = board();
      const rows = sql
        .prepare(
          "SELECT task,at,created,delta FROM journal WHERE json_type(delta,'$.s') IS NOT NULL OR json_type(delta,'$.started') IS NOT NULL ORDER BY seq",
        )
        .iterate();
      return { revision, events: reportHistory(JSON.parse(data), rows) };
    },
    activity({ actor = "", before = null, project = -1 }) {
      const filter = z
        .union([z.literal(""), z.uuid(), z.enum(["agent", "system"])])
        .parse(actor);
      const cursor = z
        .object({ seq: index, at: index })
        .nullable()
        .parse(before);
      const boardData = JSON.parse(board().data);
      const ids = (boardData?.tasks ?? [])
        .filter(
          (t) =>
            visibleTask(boardData, t) && (project === -1 || t.p === project),
        )
        .map((t) => t.id);
      const rows = sql
        .prepare(
          `SELECT * FROM journal
          WHERE (at,seq)<(?,?) AND task IN (SELECT value FROM json_each(?))
          AND (?='' OR (CASE WHEN origin IN ('agent','system') THEN origin ELSE actor END)=?)
          ORDER BY at DESC,seq DESC LIMIT ?`,
        )
        .all(
          cursor?.at ?? Number.MAX_SAFE_INTEGER,
          cursor?.seq ?? Number.MAX_SAFE_INTEGER,
          JSON.stringify(ids),
          filter,
          filter,
          pageSize + 1,
        );
      return activityPage(rows);
    },
    auditLog(u, input) {
      check(
        ["owner", "admin"].includes(u.role) &&
          get("SELECT 1 FROM users WHERE id=? AND role=? AND credential=?",
            u.id, u.role, u.credential),
        "Owner or admin access required.",
        403,
      );
      return auditPage(sql, workspace, input);
    },
    history({ task, before = Number.MAX_SAFE_INTEGER }) {
      const rows = sql
        .prepare(
          "SELECT * FROM journal WHERE task=? AND seq<? ORDER BY seq DESC LIMIT 51",
        )
        .all(index.parse(task), index.parse(before));
      return {
        revision: board().revision,
        rows: rows.slice(0, 50).map(unpack),
        more: rows.length > 50,
      };
    },
    session,
    browsers(key, revoke) {
      const actor = session(key);
      check(actor, "Sign in again.", 401);
      const now = clock();
      const records = sql
        .prepare(
          `SELECT s.key,s.user,s.client,s.idle,s.expires,u.role,u.username
      FROM sessions s JOIN users u ON s.user=u.id AND s.credential=u.credential
      WHERE s.workspace=? AND s.idle>? AND s.expires>? AND u.role!='removed'
      ORDER BY s.idle DESC`,
        )
        .all(workspace, now, now);
      const list = [];
      for (const r of records) {
        if (
          actor.id !== r.user &&
          actor.role !== "owner" &&
          !(actor.role === "admin" && !["owner", "admin"].includes(r.role))
        )
          continue;
        const id = digest("browser:" + r.key);
        const current = r.key === digest(key);
        if (revoke === id) {
          check(!current, "Use Sign out for this browser.", 409);
          return deny(actor.id, "revoke-browser", r.user, () => {
            check(
              run(
                "DELETE FROM sessions WHERE key=? AND user=? AND workspace=?",
                r.key,
                r.user,
                workspace,
              ).changes,
              "Session already ended.",
              409,
            );
            return {};
          });
        }
        list.push({
          id,
          current,
          user: r.user,
          username: r.username,
          client: r.client || "Browser",
          last: r.idle - day,
          expires: Math.min(r.idle, r.expires),
        });
      }
      check(revoke === undefined, "Browser session unavailable.", 404);
      return list;
    },
    discussedTasks() {
      return new Set(sql.prepare("SELECT DISTINCT task FROM room_messages WHERE task IS NOT NULL").all().map(row=>row.task));
    },
    discussion,
    sessionByHash,
    exchangeReview(profile, expires, {task,round,reply}) {
      return transaction(() => {
        const {revision,data}=board();
        const shared=JSON.parse(data);
        activeTask(shared,task);
        const accounts=sql.prepare("SELECT id,role FROM users ORDER BY slot").all();
        const principal={workspace,task,round,expires,id:profile.id,identity:profile.identity,
          role:profile.role,registered:profile};
        return rounds().exchange({workspace,shared,revision,accounts},principal,task,round,reply);
      });
    },
    reviewRound(u, input, connection) {
      return transaction(() => {
        const member=get("SELECT id,role,credential FROM users WHERE slot=?", u.slot);
        check(member?.id===u.id && member.role===u.role && member.credential===u.credential, "Account changed.",403);
        const state=read(u);
        if (input.command !== "inbox") activeTask(state.shared,z.int().nonnegative().parse(input.task));
        return rounds().handle(state,u.id,input,connection);
      });
    },
    taskOperation,
    workspace,
    team,
    ready: () =>
      !!get(
        "SELECT 1 FROM users JOIN installation ON installation.owner=users.id WHERE users.slot=0 AND users.role='owner'",
      ),
    revision: () => get("SELECT revision FROM board").revision,
    visibleTaskIds() {
      const content = JSON.parse(board().data);
      return new Set(
        content?.tasks.filter((t) => visibleTask(content, t)).map((t) => t.id),
      );
    },
    async changePassword(key, b, client, onSession) {
      check(typeof onSession === "function");
      const current = session(key);
      check(current?.password, "Sign in again.", 401);
      const old = await hash(b.current, current.password.split(".")[0]);
      check(
        timingSafeEqual(Buffer.from(old), Buffer.from(current.password)),
        "Current password is incorrect.",
        403,
      );
      const next = await hash(b.password);
      const replacement = transaction(() => {
        check(
          session(key)?.credential === current.credential,
          "Sign in again.",
          401,
        );
        audit(current.id, "password", current.id);
        run(
          "UPDATE users SET password=?,credential=credential+1 WHERE id=?",
          next,
          current.id,
        );
        run("DELETE FROM sessions WHERE user=?", current.id);
        return issue(current.id, undefined, client);
      });
      // Only deliver the new opaque session after the credential change commits.
      onSession(replacement);
    },
    async auth(action, b, oldKey, client) {
      try {
        return await auth(action, b, oldKey, client);
      } catch (error) {
        if (error.status === 403) deny("anonymous", "denied", null, () => {});
        throw error;
      }
    },
    read,
    workflowContext(actor) {
      return {
        role: get("SELECT role FROM users WHERE id=?", actor)?.role,
        board: JSON.parse(board().data),
      };
    },
    taskThread(user, thread, id) {
      return this.taskThreads(user, id).includes(thread);
    },
    taskThreads(user, id) {
      const data = JSON.parse(board().data);
      const task = data?.tasks.find((t) => t.id === id);
      if (!task || task.bin || !visibleTask(data, task)) return [];
      return (JSON.parse(user.prefs).chats || [])
        .filter((c) => c.task === id && c.project === task.p && !c.archived)
        .map((c) => c.id);
    },
    write,
    admin,
    logout: (key) => {
      const user = session(key);
      if (user)
        return deny(user.id, "logout", user.id, () =>
          run("DELETE FROM sessions WHERE key=?", digest(key)),
        );
    },
    close: () => { privateRounds?.close(); sql.close(); },
    operatorReset: (username, deliver = (code) => code) =>
      transaction(() => {
        const code = token();
        const target = get("SELECT id FROM users WHERE username=?", username);
        check(target, "Unknown user.");
        audit("operator", "operatorReset", target.id);
        check(
          run(
            "UPDATE users SET recovery=?,password=NULL,credential=credential+1 WHERE username=? AND role<>'removed'",
            digest(code),
            username,
          ).changes,
          "Unknown user.",
        );
        run(
          "DELETE FROM sessions WHERE user=(SELECT id FROM users WHERE username=?)",
          username,
        );
        return deliver(code);
      }),
  };
}

// Only the operator CLI calls this path. An unowned team cannot start an HTTP listener.
export function prepareTeam(dir, host, name, username, confirmation) {
  check(
    /^[a-z0-9-]+\.[a-z0-9-]+\.ts\.net$/.test(host) &&
      name?.trim() &&
      name.length <= 80 &&
      /^[a-z0-9][a-z0-9._-]{1,47}$/.test(username),
  );
  const plan = join(dir, "team-plan.json"),
    file = join(dir, "veritas.sqlite");
  if (!existsSync(dir)) {
    check(!confirmation);
    mkdirSync(dir, { mode: 0o700 });
    writeFileSync(plan, JSON.stringify({ host, name, username }), {
      mode: 0o600,
      flag: "wx",
      flush: true,
    });
  }
  check(
    equal(JSON.parse(readFileSync(plan, "utf8")), { host, name, username }),
  );
  refuseIncomplete(dir, true);
  const sql = new DatabaseSync(file);
  try {
    initialize(sql, dir, models, base);
    sql.exec("BEGIN EXCLUSIVE");
    const one = (q) => sql.prepare(q).get();
    const installation = one("SELECT * FROM installation");
    check(
      !installation.host ||
        (installation.host === host && installation.name === name),
    );
    const summary = { workspace: installation.id, dir, host, name, username };
    if (installation.owner && one("SELECT 1 FROM users")) {
      const owner = one("SELECT * FROM users WHERE slot=0 AND role='owner'");
      check(owner?.id === installation.owner && owner.username === username);
      check(!confirmation || confirmation === installation.id);
      return { ...summary, status: "already enrolled" };
    }
    check(
      !one("SELECT 1 FROM users") &&
        !one("SELECT 1 FROM audit") &&
        !one("SELECT 1 FROM pending_audit") &&
        !one("SELECT 1 FROM sessions") &&
        !one("SELECT 1 FROM invites") &&
        one("SELECT 1 FROM board WHERE revision=0 AND data IS NULL"),
    );
    // Reserve an identity during planning. No account, key or grant exists
    // until both inserts commit. Older empty plans must be planned again.
    if (!confirmation) {
      if (!installation.owner)
        sql.prepare("UPDATE installation SET name=?,host=?,owner=?").run(name, host, randomUUID());
      sql.exec("COMMIT");
      return { ...summary, status: "awaiting confirmation" };
    }
    check(installation.host === host && confirmation === installation.id);
    check(z.uuid().safeParse(installation.owner).success,
      "Repeat plan-team before confirming enrollment.");
    const backup = join(dir, "before-owner-" + randomUUID() + ".json");
    saveSnapshot(sql, models, backup);
    const id = installation.owner,
      code = token();
    const keyFile = join(dir, "enrollment-" + id + ".key");
    const verifier = digest(code);
    sql
      .prepare(
        "INSERT INTO users(slot,id,username,name,role,recovery,prefs) VALUES(0,?,?,?,'owner',?,?)",
      )
      .run(id, username, username, verifier, JSON.stringify(defaults));
    sql
      .prepare("INSERT INTO audit VALUES(?,?,?,?,?,?)")
      .run(randomUUID(), installation.id, "operator", "setup", id, Date.now());
    // Publish the one-use key only once the owner and audit event are durable.
    sql.exec("COMMIT");
    try {
      writeFileSync(keyFile, code + "\n", {
        mode: 0o600,
        flag: "wx",
        flush: true,
      });
    } catch {
      const error = Error(
        "Team owner enrolled, but the key could not be saved. Check directory permissions and use the operator reset for this owner.",
      );
      error.code = "ENROLLMENT_KEY_FAILED";
      throw error;
    }
    return { ...summary, status: "enrolled", keyFile, backup };
  } finally {
    sql.close();
  }
}
