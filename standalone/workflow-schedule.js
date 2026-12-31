import { DatabaseSync } from 'node:sqlite';
import { createHash } from 'node:crypto';
import { workflowInput } from './public/workflow-input.js';
import { join } from 'node:path';
import { z } from 'zod';
import { visibleTask } from './public/links.js';
import { simulate } from './public/automation.js';
import { actOnExercise, startWorkflowRun } from './public/workflow-exercise.js';

function check(condition, message, status = 400) {
  if (!condition) throw Object.assign(new Error(message), { status });
}

const id = z.uuid();
const schedule = z.object({
  action: z.enum(['schedule', 'arm', 'webhook']), id, workflow: id, edition: z.int().positive(),
  due: z.int().nonnegative(),
  task: z.int().nonnegative().optional(),
  project: z.int().nonnegative().optional(),
  approver: id.optional(),
  liveAgent: z.literal(true).optional(),
  webhook: z.strictObject({ grantId: id, job: id }).optional(),
  watchGrant: id.optional(),
  event: z.strictObject({ title: z.string(), units: z.number(), ready: z.boolean() }),
});
const runStates = ['scheduled', 'armed', 'wait', 'approval', 'complete', 'cancelled', 'expired', 'rejected', 'failed', 'agent', 'dispatching', 'uncertain'];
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
        record.project !== request.project || record.liveAgent !== request.liveAgent ||
        !accounts.has(record.actor) || (record.approver && !accounts.has(record.approver))) return false;
    if (request.watchGrant) {
      if (record.initiation !== 'arm' || record.definition.trigger !== 'webhook' ||
          request.task !== undefined || request.project === undefined || request.webhook ||
          record.watchGrant !== request.watchGrant || !Number.isSafeInteger(record.watchGeneration) || record.watchGeneration < 1)
        return false;
      if (record.webhook) {
        if (record.webhook.grantId !== request.watchGrant || !id.safeParse(record.webhook.job).success ||
            !Number.isSafeInteger(record.task) || record.task < 0) return false;
      } else if (record.task !== undefined) return false;
    } else if (record.task !== request.task || record.watchGrant) return false;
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

export function workflowSchedule(dir, store, now = Date.now, provider, webhookWatch) {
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
  const active = db.prepare("SELECT record FROM runs WHERE workspace=? AND status IN ('scheduled','armed','wait','approval','dispatching') AND due<=? ORDER BY due LIMIT 50");
  const records = db.prepare('SELECT record FROM runs WHERE workspace=? AND workflow=? AND (? IS NULL OR actor=?) ORDER BY rowid DESC LIMIT 100');
  const insert = db.prepare('INSERT INTO runs (id,workspace,workflow,actor,due,status,record) VALUES (?,?,?,?,?,?,?)');
  const countActive = db.prepare("SELECT count(*) AS count FROM runs WHERE workspace=? AND status IN ('scheduled','armed','wait','approval','agent','dispatching')");
  const readyAgent = db.prepare("SELECT record FROM runs WHERE workspace=? AND status='agent' ORDER BY rowid LIMIT 1");
  const usedReceipt = db.prepare(`SELECT 1 FROM runs WHERE workspace=? AND workflow=?
    AND json_extract(record,'$.webhook.grantId')=? AND json_extract(record,'$.webhook.job')=? LIMIT 1`);
  const dailyCalls = db.prepare(`SELECT count(*) AS count FROM runs, json_each(runs.record,'$.events') AS events
    WHERE workspace=? AND json_extract(events.value,'$.action')='Workspace model request started'
      AND json_extract(events.value,'$.at')>=?`);
  const read = (row) => JSON.parse(row.record);
  const load = (runId) => {
    const row = lookup.get(store.workspace, runId);
    return row && read(row);
  };
  function persist(record) {
    const next = ['armed', 'dispatching'].includes(record.status) ? record.checkAfter : record.status === 'approval' ? record.run.started + 3600000 :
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
  function observe(record, board) {
    const task = board.tasks.find(item => item.id === record.task);
    const trigger = record.definition.trigger;
    const event = workflowInput(board, trigger, task, record.project);
    if (trigger === 'agent') return {
      event, fingerprint: task.agentNotices?.at(-1)?.ref ?? null,
    };
    const source = [event, task.desc, task.checks, task.date, task.priority, task.owner, task.reviewer];
    return { event, fingerprint: createHash('sha256').update(JSON.stringify(source)).digest('hex') };
  }
  function startRecord(record, time, event = record.event) {
    try {
      record.run = startWorkflowRun(record.definition, event, [store.workspace, record.actor], time, record.id);
      record.event = event;
      record.events.push({ at: time, action: 'Started' });
      advance(record, time);
    } catch {
      record.status = 'failed';
      record.events.push({ at: time, action: 'Workflow inputs are unavailable or invalid' });
    }
  }
  function advance(record, time) {
    while (record.run.status === 'agent' && !record.liveAgent) {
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
        if (record.status === 'dispatching') {
          record.status = 'uncertain';
          record.events.push({ at: time, action: 'Provider outcome unknown. No automatic retry.' });
        } else if (!canRun(role) || !hasSource(record, board)) {
          record.status = 'cancelled';
          record.events.push({ at: time, action: 'Source or access unavailable' });
        } else if (record.status === 'armed') {
          const current = board.workflows?.find(item => item.id === record.workflow);
          if (!current || current.archived) {
            record.status = 'cancelled';
            record.events.push({ at: time, action: 'Workflow archived or unavailable' });
          } else if (time >= record.due + 30 * 86400000) {
            record.status = 'expired';
            record.events.push({ at: time, action: 'Event watch expired' });
          } else {
            const watched = record.watchGrant && webhookWatch?.(
              { id: record.actor, role }, record.watchGrant, record.project, board, record,
              job => usedReceipt.get(store.workspace, record.workflow, record.watchGrant, job),
            );
            if (record.watchGrant && (!watched || watched.unavailable)) {
              record.status = 'cancelled';
              record.events.push({ at: time, action: 'Webhook connection no longer available' });
              record.revision++;
              persist(record);
              continue;
            }
            const observed = watched || observe(record, board);
            if (!observed.event || (!watched && observed.fingerprint === record.baseline)) {
              record.checkAfter = time + 15000;
              persist(record);
              continue;
            }
            if (watched) {
              record.task = watched.task;
              record.webhook = { grantId: record.watchGrant, job: watched.job };
              record.events.push({ at: time, action: 'Approved webhook receipt used' });
            } else {
              record.events.push({ at: time, action: record.definition.trigger === 'agent' ? 'Agent result observed' : 'Task change observed' });
            }
            startRecord(record, time, observed.event);
          }
        } else if (record.status !== 'scheduled' && time >= record.run.started + 3600000) {
          record.status = 'expired';
          record.events.push({ at: time, action: 'Expired' });
        } else if (record.status === 'scheduled') {
          const definition = board.workflows?.find(item => item.id === record.workflow);
          if (!definition || definition.archived) {
            record.status = 'cancelled';
            record.events.push({ at: time, action: 'Workflow archived or unavailable' });
          } else {
            startRecord(record, time);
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
  function handle(user, input, verifiedWebhook) {
    check(canRun(user.role), 'Workflow run access required.', 403);
    if (input.action === 'list') {
      const actor = canManage(user.role) ? null : user.id;
      return records.all(store.workspace, id.parse(input.workflow), actor, actor).map(read);
    }
    return transaction(() => {
      const time = now();
      const { board, role } = store.workflowContext(user.id);
      check(canRun(role), 'Workflow run access changed.', 403);
      if (['schedule', 'arm', 'webhook'].includes(input.action)) {
        const raw = schedule.parse(input);
        const { action, ...request } = raw;
        const prior = load(raw.id);
        if (prior) {
          check(prior.actor === user.id && (prior.initiation ?? 'schedule') === action && JSON.stringify(prior.request) === JSON.stringify(request),
            'This request ID is already in use.', 409);
          return prior;
        }
        const item = board.workflows?.find(item => item.id === raw.workflow && !item.archived);
        const definition = item?.editions.at(-1);
        check(definition?.edition === raw.edition, 'The saved edition changed. Reopen the workflow.', 409);
        let watchGeneration;
        if (raw.watchGrant) {
          check(action === 'arm' && role === 'owner' && definition.trigger === 'webhook' &&
            raw.project !== undefined && raw.task === undefined && !raw.webhook,
            'Choose a saved webhook workflow and an active connection as owner.', 403);
          const watch = webhookWatch?.({ id: user.id, role }, raw.watchGrant, raw.project, board);
          check(watch && Number.isSafeInteger(watch.generation), 'Resume the webhook connection first.', 409);
          watchGeneration = watch.generation;
        } else if (action === 'webhook') {
          check(definition.trigger === 'webhook' && verifiedWebhook && raw.webhook && raw.task === verifiedWebhook.task &&
            raw.project === verifiedWebhook.project, 'Choose an approved webhook receipt.', 403);
          check(!usedReceipt.get(store.workspace, raw.workflow, raw.webhook.grantId, raw.webhook.job),
            'This workflow already used that webhook receipt.', 409);
        } else {
          check(!raw.webhook && (action === 'arm'
            ? ['task', 'agent'].includes(definition.trigger) && raw.task !== undefined && raw.project !== undefined
            : definition.trigger === 'manual'), 'Select a task to watch or use a manual workflow to schedule a time.');
        }
        if (raw.liveAgent)
          check(provider && canManage(role) && definition.steps.some(step => step.kind === 'agent'),
            'Live model steps require an enabled workspace model and an owner or admin.', 403);
        const requiresApproval = definition.steps.some(step => step.kind === 'approval');
        check(requiresApproval
          ? raw.approver && canManage(store.workflowContext(raw.approver).role)
          : raw.approver === undefined,
          'Choose an eligible owner or admin to decide on this run.', 409);
        check(raw.due >= time - 60000 &&
          raw.due <= time + (action === 'schedule' ? 30 * 86400000 : 60000),
          'Choose a current event or a time in the next 30 days.');
        check(hasSource(raw, board), 'The task or project is unavailable.', 409);
        check(countActive.get(store.workspace).count < 200, 'The workspace has too many active runs.', 429);
        const event = verifiedWebhook?.fields ?? pinEvent(raw, board);
        try { simulate(definition, event, []); }
        catch (error) { check(false, error.message); }
        const record = {
          ...request, request, ...(watchGeneration ? { watchGeneration, due: time } : {}), event, actor: user.id, definition, initiation: action,
          ...(raw.liveAgent ? { providerId: provider.id } : {}),
          status: action === 'arm' ? 'armed' : 'scheduled', revision: 1,
          events: [{ at: time, actor: user.id, action: action === 'arm' ? (watchGeneration ? 'Watching for an approved webhook' : 'Watching task') : action === 'webhook' ? 'Approved webhook receipt used' : 'Scheduled' }],
        };
        if (action === 'arm') {
          if (!watchGeneration) record.baseline = observe(record, board).fingerprint;
          record.checkAfter = time;
        }
        insert.run(record.id, store.workspace, record.workflow, record.actor, record.checkAfter ?? record.due, record.status, JSON.stringify(record));
        return record;
      }
      const change = decision.parse(input);
      const record = load(change.id);
      check(record && (record.actor === user.id || canManage(role)), 'Run unavailable.', 404);
      check(change.revision === record.revision, 'The run changed. Reload before deciding.', 409);
      if (change.action === 'cancel') {
        check(['armed', 'scheduled', 'wait', 'approval', 'agent', 'dispatching'].includes(record.status), 'This run has ended.', 409);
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
  let running = false;
  async function dispatch() {
    if (running) return;
    running = true;
    try {
      const job = transaction(() => {
        const row = readyAgent.get(store.workspace);
        if (!row) return;
        const record = read(row);
        const { board, role } = store.workflowContext(record.actor);
        const time = now();
        const midnight = Math.floor(time / 86400000) * 86400000;
        if (!provider || provider.id !== record.providerId || !canManage(role) || !hasSource(record, board) ||
            time >= record.run.started + 3600000 || dailyCalls.get(store.workspace, midnight).count >= provider.limit) {
          record.status = 'failed';
          record.events.push({ at: time, action: 'Workspace model, permission or run budget unavailable' });
          record.revision++;
          persist(record);
          return;
        }
        const step = record.definition.steps[record.run.step];
        record.status = 'dispatching';
        record.checkAfter = time + 120000;
        record.events.push({ at: time, action: 'Workspace model request started' });
        record.revision++;
        persist(record);
        return { id: record.id, revision: record.revision, instructions: step.label, input: String(record.run.values[step.field]) };
      });
      if (!job) return;
      let reply;
      try { reply = await provider.execute(job.instructions, job.input); }
      catch { /* A network error can occur after the provider receives the request. */ }
      transaction(() => {
        const record = load(job.id);
        if (record?.status !== 'dispatching' || record.revision !== job.revision) return;
        const time = now();
        const { role, board } = store.workflowContext(record.actor);
        if (!canManage(role) || !hasSource(record, board)) {
          record.status = 'cancelled';
          record.events.push({ at: time, action: 'Access changed before the reply was saved' });
        } else if (typeof reply !== 'string' || !reply.trim()) {
          record.status = 'uncertain';
          record.events.push({ at: time, action: 'Workspace model did not return a reply. No automatic retry.' });
        } else {
          record.run = actOnExercise(record.run, record.run.access, 'run', time, reply.trim().slice(0, 12000));
          record.status = record.run.status;
          record.events.push({ at: time, action: 'Workspace model reply saved' });
        }
        record.revision++;
        persist(record);
      });
    } finally {
      running = false;
    }
  }
  return { handle, tick, dispatch, close: () => db.close() };
}
