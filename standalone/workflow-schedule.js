import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { z } from 'zod';
import { visibleTask } from './public/links.js';
import { simulate } from './public/automation.js';
import { actOnExercise, finished, startWorkflowRun } from './public/workflow-exercise.js';

function check(condition, message, status = 400) {
  if (!condition) throw Object.assign(new Error(message), { status });
}

const id = z.uuid();
const schedule = z.object({
  action: z.literal('schedule'), id, workflow: id, edition: z.int().positive(),
  due: z.int().nonnegative(),
  task: z.int().nonnegative().optional(),
  project: z.int().nonnegative().optional(),
  approver: id.optional(),
  event: z.strictObject({ title: z.string(), units: z.number(), ready: z.boolean() }),
});
const runStates = ['scheduled', 'wait', 'approval', 'complete', 'cancelled', 'expired', 'rejected'];
export const workflowRunRow = {
  id, workflow: id, actor: id, due: z.int().nonnegative(),
  status: z.enum(runStates), record: z.string(),
};
export function validWorkflowRun(row, accounts) {
  try {
    const record = JSON.parse(row.record);
    const request = schedule.omit({ action: true }).parse(record.request);
    if (row.id !== record.id || row.actor !== record.actor || row.workflow !== record.workflow ||
        row.status !== record.status || request.id !== record.id || request.workflow !== record.workflow ||
        record.definition.edition !== request.edition || record.approver !== request.approver ||
        record.project !== request.project || record.task !== request.task ||
        !accounts.has(record.actor) || (record.approver && !accounts.has(record.approver))) return false;
    simulate(record.definition, record.event, []);
    return Number.isSafeInteger(record.revision) && record.revision > 0 &&
      Array.isArray(record.events) && record.events.length > 0;
  } catch { return false; }
}

const decision = z.object({
  action: z.enum(['approve', 'reject', 'cancel']), id, revision: z.int().positive(),
});
const canRun = (role) => ['owner', 'admin', 'member'].includes(role);
const canManage = (role) => ['owner', 'admin'].includes(role);

export function workflowSchedule(dir, store, now = Date.now) {
  const db = new DatabaseSync(join(dir, 'workflow-runs.sqlite'));
  db.exec(`PRAGMA busy_timeout=2000;
    CREATE TABLE IF NOT EXISTS runs (
      id TEXT PRIMARY KEY, workspace TEXT NOT NULL, workflow TEXT NOT NULL, actor TEXT NOT NULL,
      due INTEGER NOT NULL, status TEXT NOT NULL, record TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS runs_due ON runs(status, due);
    CREATE INDEX IF NOT EXISTS runs_workflow ON runs(workflow, due DESC);`);
  if (!db.prepare("PRAGMA table_info(runs)").all().some(column => column.name === 'workspace')) {
    db.exec("ALTER TABLE runs ADD COLUMN workspace TEXT NOT NULL DEFAULT ''");
    db.prepare("UPDATE runs SET workspace=? WHERE workspace=''").run(store.workspace);
  }
  const lookup = db.prepare('SELECT record FROM runs WHERE workspace=? AND id=?');
  const save = db.prepare('UPDATE runs SET status=?,due=?,record=? WHERE workspace=? AND id=?');
  const active = db.prepare("SELECT record FROM runs WHERE workspace=? AND status IN ('scheduled','wait','approval') AND due<=? ORDER BY due LIMIT 50");
  const records = db.prepare('SELECT record FROM runs WHERE workspace=? AND workflow=? AND (? IS NULL OR actor=?) ORDER BY rowid DESC LIMIT 100');
  const insert = db.prepare('INSERT INTO runs (id,workspace,workflow,actor,due,status,record) VALUES (?,?,?,?,?,?,?)');
  const countActive = db.prepare("SELECT count(*) AS count FROM runs WHERE workspace=? AND status IN ('scheduled','wait','approval')");
  const read = (row) => JSON.parse(row.record);
  const load = (runId) => {
    const row = lookup.get(store.workspace, runId);
    return row && read(row);
  };
  function persist(record) {
    const next = record.status === 'approval' ? record.run.started + 3600000 :
      record.status === 'wait' ? Math.min(record.run.due, record.run.started + 3600000) : record.due;
    save.run(record.status, next, JSON.stringify(record), store.workspace, record.id);
  }
  function transaction(operation) {
    // Serial write lock also covers ticks from another host process using this database.
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = operation();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  function hasSource(record, board) {
    if (record.project !== undefined &&
        (!board.projects[record.project] || board.archived?.includes(record.project))) return false;
    if (record.task === undefined) return true;
    const task = board.tasks.find(item => item.id === record.task);
    return visibleTask(board, task) && !task.bin && task.p === record.project;
  }
  function pinEvent(raw, board) {
    if (raw.task === undefined) return raw.event;
    const task = board.tasks.find(item => item.id === raw.task);
    return { title: task.title, units: (task.checks ?? []).filter(item => !item[1]).length, ready: task.s === 2 };
  }
  function advance(record, time) {
    while (record.run.status === 'agent') {
      record.run = actOnExercise(record.run, record.run.access, 'run', time);
    }
    record.status = record.run.status;
  }
  function tick() {
    return transaction(() => {
      const time = now();
      for (const row of active.all(store.workspace, time)) {
        const record = read(row);
        const { board, role } = store.workflowContext(record.actor);
        if (!canRun(role) || !hasSource(record, board)) {
          record.status = 'cancelled';
          record.events.push({ at: time, action: 'Source or access unavailable' });
        } else if (record.status !== 'scheduled' && time >= record.run.started + 3600000) {
          record.status = 'expired';
          record.events.push({ at: time, action: 'Expired' });
        } else if (record.status === 'scheduled') {
          const definition = board.workflows?.find(item => item.id === record.workflow);
          if (!definition || definition.archived) {
            record.status = 'cancelled';
            record.events.push({ at: time, action: 'Workflow archived or unavailable' });
          } else {
            record.run = startWorkflowRun(record.definition, record.event, [store.workspace, record.actor], time, record.id);
            record.events.push({ at: time, action: 'Started' });
            advance(record, time);
          }
        } else if (record.status === 'wait') {
          record.run = actOnExercise(record.run, record.run.access, 'continue', time);
          advance(record, time);
        }
        record.revision++;
        persist(record);
      }
    });
  }
  function handle(user, input) {
    check(canRun(user.role), 'Workflow run access required.', 403);
    if (input.action === 'list') {
      const actor = canManage(user.role) ? null : user.id;
      return records.all(store.workspace, id.parse(input.workflow), actor, actor).map(read);
    }
    return transaction(() => {
      const time = now();
      const { board, role } = store.workflowContext(user.id);
      check(canRun(role), 'Workflow run access changed.', 403);
      if (input.action === 'schedule') {
        const raw = schedule.parse(input);
        const { action, ...request } = raw;
        const prior = load(raw.id);
        if (prior) {
          check(prior.actor === user.id && JSON.stringify(prior.request) === JSON.stringify(request),
            'This request ID is already in use.', 409);
          return prior;
        }
        const item = board.workflows?.find(item => item.id === raw.workflow && !item.archived);
        const definition = item?.editions.at(-1);
        check(definition?.edition === raw.edition, 'The saved edition changed. Reopen the workflow.', 409);
        check(definition.trigger === 'manual', 'Choose a manual workflow for a scheduled run.');
        const requiresApproval = definition.steps.some(step => step.kind === 'approval');
        check(requiresApproval
          ? raw.approver && canManage(store.workflowContext(raw.approver).role)
          : raw.approver === undefined,
          'Choose an eligible owner or admin to decide on this run.', 409);
        check(raw.due <= time + 30 * 86400000 && raw.due >= time - 60000, 'Choose a time in the next 30 days.');
        check(hasSource(raw, board), 'The task or project is unavailable.', 409);
        check(countActive.get(store.workspace).count < 200, 'The workspace has too many active runs.', 429);
        const event = pinEvent(raw, board);
        try { simulate(definition, event, []); }
        catch (error) { check(false, error.message); }
        const record = {
          ...request, request, event, actor: user.id, definition, status: 'scheduled', revision: 1,
          events: [{ at: time, actor: user.id, action: 'Scheduled' }],
        };
        insert.run(record.id, store.workspace, record.workflow, record.actor, record.due, record.status, JSON.stringify(record));
        return record;
      }
      const change = decision.parse(input);
      const record = load(change.id);
      check(record && (record.actor === user.id || canManage(role)), 'Run unavailable.', 404);
      check(change.revision === record.revision, 'The run changed. Reload before deciding.', 409);
      if (change.action === 'cancel') {
        check(!finished(record), 'This run has ended.', 409);
        record.status = 'cancelled';
      } else {
        check(canManage(role) && (!record.approver || record.approver === user.id),
          'Only the assigned owner or admin can record this decision.', 403);
        check(record.status === 'approval' && time < record.run.started + 3600000,
          'The approval is unavailable.', 409);
        const source = store.workflowContext(record.actor);
        check(canRun(source.role) && hasSource(record, source.board), 'Source or access unavailable.', 409);
        record.run = actOnExercise(record.run, record.run.access, change.action, time);
        advance(record, time);
      }
      record.events.push({ at: time, actor: user.id, action: change.action });
      record.revision++;
      persist(record);
      return record;
    });
  }
  return { handle, tick, close: () => db.close() };
}
