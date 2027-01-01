import { requirements } from './connection-prd.js';
import { demoFields, demoJobs } from './connection-demo.js';
import { quorumRequest } from './connection-quorum.js';
import { tutorial } from './connection-guide.js';
import { workflowInput } from './public/workflow-input.js';
import { randomBytes } from 'node:crypto';
import { briefFields, briefJobs } from './connection-brief.js';
import {workerOwner} from './worker-owner.js';
import { connectionFiles } from './connection-files.js';
import { recipeStep, procedureProblem } from './public/playbooks.js';
import { validSource, mapEvent } from './public/event-map.js';
import { z } from 'zod';
import { check, token, digest } from './store.js';
import { connectionRuns } from './connection-runs.js';
import { currentWorkflow, connectionTasks, createFields, fields, changes } from './connection-tasks.js';

const base = z.strictObject({
  edition: z.literal('1'),
  key: z.string().trim().min(1).max(128),
  project: z.string().regex(/^(0|[1-9]\d*)$/),
});
const summary = z.strictObject({ revision: z.string().regex(/^(0|[1-9]\d*)$/) });
const request = z.discriminatedUnion('action', [
  base.extend({ action: z.literal('project.summary'), fields: summary }),
  base.extend({ action: z.literal('task.create'), fields: createFields }),
  base.extend({ action: z.literal('prd.generate'), fields: requirements }),
  base.extend({ action: z.literal('brief.review'), fields: briefFields }),
  base.extend({ action: z.literal('demo.record'), fields: demoFields }),
  base.extend({ action: z.literal('quorum.request'), fields: quorumRequest }),
  base.extend({ action: z.literal('guide.generate'), fields: tutorial }),
  base.extend({ action: z.literal('workflow.start'), fields }),
  base.extend({ action: z.literal('task.update'), fields: changes }),
]);

// Local shared host only. Credentials last at most as long as the issuing session.
export function connectionHost(dir, store, engines = [], capacity) {
  const codes = new Map();
  const runs = connectionRuns(dir, store.workspace, (u) => u?.role === 'owner');
  const briefs = briefJobs(store, runs);
  const demos = demoJobs(dir, store, runs);
  const tasks = connectionTasks(store, runs, engines, capacity);
  const workers = workerOwner(runs,store);
  function owner(u, key, data) {
    check(u.role === 'owner', 'Owner required.', 403);
    const { command, grantId, job } = data;
    if (command === 'capabilities') {
      const board = store.read(u).shared;
      const procedures = board?.sops ?? [];
      const eligible = procedures.some(s => s.version && !procedureProblem(s, board.actions, board.removedActions) && !s.agent &&
        !s.tools?.length && !s.allowed?.length && s.steps?.length && !s.steps.some(recipeStep));
      return {version:1,caller:['project.summary','task.create','task.update','quorum.request', 'guide.generate','prd.generate','brief.review',...(demos.enabled ? ['demo.record'] : []),...(eligible?['workflow.start']:[])],
        subscriber:['events.read'],worker:[],reviewer:[]};
    }
    runs.expire();
    if (['workers','addWorker','previewWorker','runWorker'].includes(command))
      return workers.handle(u,key,data);
    if (command === 'resend') return runs.resend(u, grantId, data.seq, data.attempt);
    if (command === 'confirmSubscriber') {
      const grant = runs.manage(u, 'inspect', grantId);
      const identity = [...codes.values()].find(i => i.grantId === grantId &&
        i.generation === grant.generation && i.issuer === u.id && i.session === digest(key));
      check(grant.subscription && grant.state === 'active' && !grant.pausedAll &&
        identity && identity.expires > Date.now(), 'Use the session that issued the active code.', 403);
      check(identity.pairing && identity.pairing === data.pairing,
        'Enter the current number shown by the receiving app.', 409);
      identity.confirmed = true;
      delete identity.pairing;
      return { confirmed: true };
    }
    if (command === 'list') {
      const result = runs.list(u, data.before);
      if (demos.enabled) result.demoRunner = true;
      for (const entry of result.entries)
        if (entry.subscription) entry.confirmed = [...codes.values()].some(i =>
          i.grantId === entry.grantId && i.confirmed && i.expires > Date.now());
      if (result.entries.some(entry => entry.workflow)) {
        const board = store.read(u).shared;
        for (const entry of result.entries)
          if (entry.workflow && !currentWorkflow(board, entry.workflow)) entry.workflowBlocked = true;
      }
      return result;
    }
    if (command === 'resume' || command === 'rotate') {
      const entry = runs.manage(u, 'inspect', grantId);
      if (command === 'rotate') check(entry.action !== 'work.run','Workers have no connection code.',409);
      if (entry.workflow) check(currentWorkflow(store.read(u).shared, entry.workflow),
        'The procedure changed. Review a new connection.', 409);
    }
    if (command === 'requests') {
      const page = runs.requests(u, grantId, data.before);
      if (runs.manage(u, 'inspect', grantId).action === 'brief.review')
        for (const row of page.entries) {
          const { fields } = runs.inspect(u, grantId, row.id).request;
          row.task = Number(fields.task);
          row.briefEdition = Number(fields.edition);
        }
      return page;
    }
    if (['files','shareFile','withdrawFile'].includes(command)) {
      const identity=[...codes.values()].find(i=>i.grantId===grantId && i.issuer===u.id && i.session===digest(key) && i.expires>Date.now());
      check(identity,'Use the session that issued the current connection code.',403);
      check(runs.manage(u, 'inspect', grantId).action !== 'brief.review', 'Brief checks share field names only.', 403);
      check(runs.manage(u, 'inspect', grantId).action !== 'demo.record', 'Recording stays in VERITAS.', 403);
      if(command==='withdrawFile'){
        identity.files?.delete(job);
        identity.links?.delete(job);
        return {shared:null};
      }
      const policy=runs.manage(u,'inspect',grantId);
      check(policy.state==='active' && !policy.pausedAll && policy.generation===identity.generation,'Resume the current connection first.',409);
      return connectionFiles(identity,store.read(u),policy,runs.status(identity,z.uuid().parse(job)),command,data.fingerprint,data.previous);
    }
    if (command === 'workflowInput') {
      const grant = runs.manage(u, 'inspect', grantId);
      const {receipt, request} = runs.inspect(u, grantId, z.uuid().parse(job));
      const match = /^VK-(\d+)@\d+$/.exec(receipt.result);
      check(grant.source && grant.state === 'active' && !grant.pausedAll && grant.expires > Date.now() &&
        request.approver === u.id && receipt.status === 'succeeded' && match,
        'Choose a completed webhook from an active connection.', 403);
      const board = store.read(u).shared;
      const task = board.tasks.find(t => t.id === Number(match[1]));
      const fields = workflowInput(board,'webhook',task,Number(grant.project));
      check(fields,'The task is no longer available in this project.',409);
      return data.includeSource === true ? { fields, task: task.id, project: task.p } : fields;
    }
    if (['accept', 'preview', 'reconcile', 'reject', 'return'].includes(command) &&
        runs.manage(u, 'inspect', grantId).action === 'brief.review') {
      if (command === 'accept') return briefs.accept(u, key, grantId, job, data.revision, data.reason);
      if (command === 'reconcile') {
        check(runs.inspect(u, grantId, job).receipt.status === 'uncertain', 'Wait for the deadline.', 409);
        return runs.advance(grantId, job, 'failed', u, 'No verified worker reply');
      }
      const item = briefs.preview(u, grantId, job);
      if (command === 'preview') return item;
      check(data.revision === item.revision, 'Open this proposal again.', 409);
      return runs.advance(grantId, job, 'cancel', u, null, { choice: command, reason: data.reason });
    }
    if (['accept', 'preview', 'reconcile', 'reject', 'return'].includes(command) &&
        runs.manage(u, 'inspect', grantId).action === 'demo.record') {
      if (command === 'accept') return demos.accept(u, key, grantId, job, data.revision, data.reason);
      if (command === 'reconcile') return demos.reconcile(u, grantId, job);
      const item = demos.preview(u, grantId, job);
      if (command === 'preview') return item;
      check(data.revision === item.revision, 'Open this proposal again.', 409);
      return runs.advance(grantId, job, 'cancel', u, null, { choice: command, reason: data.reason });
    }
    if (command === 'preview') return tasks.preview(u, grantId, job);
    if (command === 'approvals')
      return runs.approvals(u, {
        project: z.string().optional().parse(data.project),
        urgent: data.urgent === true,
        before: data.before,
      });
    if (command === 'accept') return tasks.accept(u, grantId, job, data.revision, data.reason, data.quorum);
    if (command === 'return' || command === 'reject') {
      const item = tasks.preview(u, grantId, job);
      check(data.revision === item.revision, 'Open this proposal again.', 409);
      return runs.advance(grantId, job, 'cancel', u, null, {
        choice: command,
        reason: data.reason,
      });
    }
    if (command === 'reconcile') return tasks.reconcile(u, grantId, job);
    if (command === 'cancel') return runs.advance(grantId, job, 'cancel', u);
    if (command === 'create') {
      const rules = data.policy;
      check(
        rules && !Object.hasOwn(rules, 'workflow') && !Object.hasOwn(rules, 'subscription'),
        'Choose event types only.'
      );
      if (rules.executor !== undefined || rules.fields?.includes?.('executor')) {
        check(rules.action === 'task.create' && Array.isArray(rules.fields) &&
          rules.fields.includes('executor') && engines.includes(rules.executor) &&
          createFields.shape.executor.unwrap().safeParse(rules.executor).success,
          'Choose an available task agent for direct creation requests.');
      }
      if (rules.action === 'project.summary') {
        check(rules.edition === '1' && rules.approval === false && rules.maxCents === 0 &&
          rules.expires <= Date.now() + 900000 && rules.maxRequests <= 100 &&
          rules.maxConcurrent === 1 && rules.maxMillis <= 15000 && rules.source === undefined &&
          Array.isArray(rules.fields) && rules.fields.length === 1 && rules.fields[0] === 'revision',
          'Share only task counts for one project.');
      } else if (rules.action === 'events.read') {
        check(
          rules.edition === '1' &&
            rules.approval === true &&
            rules.expires <= Date.now() + 900000 &&
            rules.maxCents === 0 &&
            rules.maxRequests <= 100 &&
            !rules.source &&
            Array.isArray(rules.fields) &&
            rules.fields.length <= 2 &&
            rules.fields.every((k) => ['task', 'revision'].includes(k)),
          'Choose task number or revision only.'
        );
        rules.subscription = store.startStream(data.events);
      } else if (rules.action === 'brief.review') {
        const keys = Object.keys(briefFields.shape);
        check(rules.edition === '1' && rules.approval === true && rules.maxCents === 0 &&
          rules.expires <= Date.now() + 900000 && rules.maxRequests <= 100 && rules.maxConcurrent === 1 &&
          rules.maxMillis <= 300000 && rules.source === undefined && Array.isArray(rules.fields) &&
          rules.fields.length === keys.length && keys.every(k => rules.fields.includes(k)),
          'Review each brief before sharing it with a worker.');
      } else if (rules.action === 'demo.record') {
        const keys = Object.keys(demoFields.shape);
        check(demos.enabled && rules.edition === '1' && rules.approval === true && rules.maxCents === 0 &&
          rules.expires <= Date.now() + 900000 && rules.maxRequests <= 100 && rules.maxConcurrent === 1 &&
          rules.maxMillis <= 120000 && rules.source === undefined && Array.isArray(rules.fields) &&
          rules.fields.length === keys.length && keys.every(k => rules.fields.includes(k)),
          'Enable local recording and review each demo request.');
      } else if (['guide.generate', 'prd.generate', 'quorum.request'].includes(rules.action)) {
        const quorum = rules.action === 'quorum.request';
        const keys = Object.keys((quorum ? quorumRequest : rules.action === 'prd.generate' ? requirements : tutorial).shape);
        check(
          rules.edition === '1' && rules.approval === true && rules.maxCents === 0 &&
          rules.expires <= Date.now() + 900000 && rules.maxRequests <= 100 &&
          rules.source === undefined && Array.isArray(rules.fields) &&
          rules.fields.length === keys.length && keys.every(key => rules.fields.includes(key)),
          quorum ? 'Allow only the task, revision and review question.' :
          'Allow only the fields for this draft type and review each request.'
        );
      } else
        check(
          ['task.create', 'task.update', 'workflow.start'].includes(rules?.action) &&
            rules.edition === '1' &&
            rules.approval === true &&
            rules.maxCents === 0 &&
            rules.expires <= Date.now() + 900000 &&
            Array.isArray(rules.fields) &&
            (rules.action !== 'task.update'
              ? rules.fields.includes('title')
              : rules.fields.includes('task') &&
                (rules.fields.includes('title') || rules.fields.includes('desc'))) &&
            rules.fields.includes('revision') &&
            (rules.source === undefined || validSource(rules.source, rules.fields)) &&
            rules.fields.every(
              (f) =>
                ['title', 'desc', 'revision', 'executor'].includes(f) ||
                (rules.action === 'task.update' && f === 'task')
            ),
          'Allow only reviewed task proposals for up to 15 minutes.'
        );
      const board = store.read(u).shared;
      if (rules.action === 'workflow.start') {
        const index = z.int().nonnegative().parse(data.workflow);
        const s = board?.sops?.[index];
        check(
          s &&
            !procedureProblem(s, board.actions, board.removedActions) &&
            !s.agent &&
            !s.tools?.length &&
            !s.allowed?.length &&
            s.steps.length &&
            !s.steps.some(recipeStep) &&
            s.version === data.workflowVersion &&
            s.name === data.workflowName &&
            data.revision === store.read(u).revision,
          'Review the current published procedure first.',
          409
        );
        rules.workflow = {
          index,
          name: s.name,
          version: s.version,
          hash: digest(JSON.stringify(s)),
        };
      }
      const p = Number(rules.project);
      check(
        Number.isSafeInteger(p) &&
          p >= 0 &&
          String(p) === rules.project &&
          board?.projects[p] &&
          !board.archived?.includes(p),
        'Select an active project.'
      );
    }
    for (const [hash, entry] of codes) if (entry.expires <= Date.now()) codes.delete(hash);
    const issuing = command === 'create' || command === 'rotate';
    if (issuing)
      check(
        codes.size < 32 ||
          [...codes.values()].some((c) => command === 'rotate' && c.grantId === grantId),
        'Disconnect an unused caller.',
        429
      );
    const result = runs.manage(u, command, command === 'create' ? data.policy : grantId);
    if (command === 'pauseAll' || command === 'pause')
      for (const entry of codes.values())
        if (command === 'pauseAll' || entry.grantId === grantId) entry.links?.clear();
    if (command === 'pauseAll') briefs.stop();
    if (['pause', 'revoke', 'rotate'].includes(command)) briefs.stop(grantId);
    if (command === 'pauseAll') demos.stop();
    if (['pause', 'revoke', 'rotate'].includes(command)) demos.stop(grantId);
    if (command === 'pauseAll') workers.stop();
    if (command === 'pause' || command === 'revoke') workers.stop(grantId);
    if (command === 'revoke' || command === 'rotate')
      for (const [hash, entry] of codes) if (entry.grantId === grantId) codes.delete(hash);
    // Only new workflow and project count codes can read their setup receipt.
    // Pausing a live connection must not reopen the setup window.
    if (command === 'resume')
      for (const entry of codes.values()) if (entry.grantId === grantId) delete entry.testReceipt;
    if (!issuing) return result;
    if (result.workflow || result.action === 'project.summary') result.testReceipt = randomBytes(5).toString('hex');
    const code = token();
    codes.set(digest(code), { ...result, session: digest(key), issuer: u.id });
    return { ...result, code };
  }
  function caller(code, data) {
    const identity = codes.get(digest(code));
    check(identity && identity.expires > Date.now(), 'Reconnect the caller.', 401);
    const u = store.sessionByHash(identity.session);
    check(u?.role === 'owner' && u.id === identity.issuer, 'Reconnect the caller.', 401);
    const active = runs.manage(u, 'inspect', identity.grantId);
    const testing = data.command === 'testReceipt';
    const available = testing
      ? active.state === 'paused' && identity.testReceipt
      : active.state === 'active';
    check(
      available && !active.pausedAll && active.generation === identity.generation,
      'Caller paused or revoked.',
      403
    );
    const board = store.read(u);
    const p = Number(active.project);
    check(
      board.shared?.projects[p] && !board.shared.archived?.includes(p),
      'Project unavailable.',
      403
    );
    if (testing) {
      check(Object.keys(data).every(k => ['version', 'workspace', 'command'].includes(k)),
        'A setup check takes no task details.');
      check(!active.workflow || currentWorkflow(board.shared, active.workflow),
        'The procedure changed. Review a new connection.', 409);
      return { version: 1, testReceipt: identity.testReceipt, status: 'paused' };
    }
    if (active.action === 'events.read') {
      check(
        active.subscription && active.fields.every((k) => ['task', 'revision'].includes(k)),
        'Invalid subscription.',
        403
      );
      // A poll or receipt cannot amend the owner's saved scope.
      const allowed = ['command', 'workspace', 'version'];
      if (data.command === 'next') allowed.push('cursor');
      if (data.command === 'ack') allowed.push('event', 'attempt', 'retryAfterMs');
      check(['discover', 'next', 'ack'].includes(data.command) &&
        Object.keys(data).every(key => allowed.includes(key)),
        'Use the saved subscription. Ask the owner for a new one to change access.', 403);
      if (data.command === 'discover')
        return {
          version: 1,
          grantId: identity.grantId,
          expires: active.expires,
          project: active.project,
          caller: [],
          worker: [],
          reviewer: [],
          subscriber: active.subscription.events,
          ...(identity.confirmed ? {} : { pairing: identity.pairing ??= randomBytes(5).toString('hex') }),
          fields: active.fields,
          cursor: active.subscription.epoch + '.' + active.subscription.cursor,
        };
      check(identity.confirmed, 'Ask the owner to verify the receiving app first.', 403);
      return runs.poll(
        identity,
        (stream, pending) => store.journalPage(stream, board.shared, active.project, pending, board.accounts),
        data,
        code
      );
    }
    if (data.command === 'discover' && active.workflow)
      check(currentWorkflow(board.shared, active.workflow), 'The procedure changed. Review a new connection.', 409);
    if (data.command === 'discover')
      return {
        version: 1,
        grantId: identity.grantId,
        expires: active.expires,
        project: active.project,
        revision: board.revision,
        caller: [active.action],
        ...(active.executor ? { executor: active.executor } : {}),
        ...(active.workflow
          ? { workflow: { name: active.workflow.name, version: active.workflow.version } }
          : {}),
        ...(active.source ? { source: active.source } : {}),
        fields: active.fields,
        approval: active.approval,
        subscriber: [],
        worker: [],
        reviewer: [],
      };
    if (active.action === 'brief.review') {
      briefs.expire();
      check(['submit', 'status', 'lookup', 'history', 'cancel'].includes(data.command),
        'Brief checks return only a receipt and missing fields.', 403);
    }
    if (active.action === 'project.summary') {
      check(['submit', 'status', 'lookup', 'history'].includes(data.command),
        'This connection can only read project counts.', 403);
    }
    if (['attachment','attachment.link','attachment.download'].includes(data.command)) {
      check(active.action !== 'demo.record', 'Recording stays in VERITAS.', 403);
      const receipt = runs.status(identity, z.uuid().parse(data.job));
      return connectionFiles(identity, board, active, receipt, data.command, data.linkId);
    }
    if (data.command === 'decision') return runs.decision(identity, z.uuid().parse(data.job));
    // Only save the fields an edit touches, from the host's current revision.
    // Receipt retries return before looking up a task that may since have moved.
    const submit = input => runs.submit(identity, input, 0, {
      revision: board.revision,
      // Compute on the authorized snapshot. A retry returns the stored counts.
      summary: () => {
        let open = 0, done = 0;
        for (const task of board.shared.tasks) {
          if (task.p !== p || task.bin) continue;
          if (task.s === 3) done++;
          else open++;
        }
        return 'Open ' + open + ' · Done ' + done;
      },
      baseline: request => {
        // Let existing receipts replay, but never route a notification back
        // into its own workspace as a new event or proposed task.
        check(!store.isOwnEvent(request.key) && !runs.isDeliveryReceipt(request.key),
          'This notification came from this workspace. Acknowledge it instead.', 409);
        if (request.action === 'workflow.start')
          check(currentWorkflow(board.shared, active.workflow), 'The procedure changed. Review a new connection.', 409);
        if (request.action === 'brief.review') return briefs.validate(board, request);
        if (request.action === 'demo.record') {
          check(demos.enabled && board.shared.tasks.some(t => String(t.id) === request.fields.task &&
            t.p === p && !t.bin), 'Choose an active task on a recording host.', 409);
          return;
        }
        if (request.action !== 'task.update') return;
        const task = board.shared.tasks.find(t=>t.id === Number(request.fields.task) &&
          t.p === p && ['', 'backlog'].includes(t.bin ?? ''));
        check(task, 'Task unavailable in this project.', 409);
        return Object.fromEntries(['title','desc'].filter(k=>Object.hasOwn(request.fields,k))
          .map(k=>[k,task[k] ?? '']));
      }
    });
    if (data.command === 'event') {
      const source = active.source;
      check(source, 'Use a registered event source.', 403);
      check(Buffer.byteLength(JSON.stringify(data)) <= 65536, 'Reduce the event to 64 KiB.', 413);
      const e = data.event;
      const validId = id => typeof id === 'string' && /^[a-zA-Z0-9_.:-]{1,100}$/.test(id);
      check(
        e &&
          typeof e === 'object' &&
          Object.keys(e).every((k) => ['id', 'originalId', 'at', 'type', 'fields'].includes(k)) &&
          validId(e.id) && (e.originalId === undefined || validId(e.originalId)) &&
          e.type === source.type,
        'Check the event ID and registered event type.'
      );
      check(
        Number.isSafeInteger(e.at) && Math.abs(Date.now() - e.at) <= 300000,
        'Check the source clock. Resend the same event ID with a fresh timestamp.',
        409
      );
      // A relay may change its envelope ID on every retry. Check both identities
      // before receipt lookup so a replay cannot hide a reflected notification.
      if (e.originalId !== undefined) {
        for (const id of [e.id, e.originalId])
          check(!store.isOwnEvent(id) && !runs.isDeliveryReceipt(id),
            'This notification came from this workspace. Acknowledge it instead.', 409);
      }
      const { mapped, errors } = mapEvent(source, active.fields, e.fields, active.executor);
      check(!errors.length, errors.slice(0, 8).join(' ') + ' Correct the fields and resend.');
      const input = request.parse({
        key: 'event:' + (e.originalId ?? e.id),
        edition: active.edition,
        project: active.project,
        action: active.action,
        fields: mapped,
      });
      return submit(input);
    }
    if (active.source && ['submit', 'lookup'].includes(data.command))
      check(false, 'Send a registered event with its original ID.', 403);
    if (data.command === 'cancel') return runs.cancel(identity, z.uuid().parse(data.job));
    if (data.command === 'lookup')
      return {
        receipt: runs.submit(identity, request.parse(data.request), 0, { lookupOnly: true }),
      };
    if (data.command === 'submit')
      return submit(request.parse(data.request));
    if (data.command === 'history')
      return { receipts: runs.history(identity, data.before, data.limit) };
    check(data.command === 'status' && typeof data.job === 'string');
    const result = runs.status(identity, data.job);
    check(result, 'Receipt unavailable.', 404);
    return result;
  }
  function webhookWatch(actor, grantId, project, board, watch, used) {
    if (actor.role !== 'owner') return { unavailable: true };
    let grant;
    try { grant = runs.manage(actor, 'inspect', grantId); }
    catch (error) {
      if (error.status === 409) return { unavailable: true };
      throw error;
    }
    if (!grant.source || !grant.approval || Number(grant.project) !== project ||
        grant.state === 'revoked' || grant.expires <= Date.now() ||
        (watch && watch.watchGeneration !== grant.generation)) return { unavailable: true };
    if (!watch) return grant.state === 'active' && !grant.pausedAll
      ? { generation: grant.generation } : { unavailable: true };
    if (grant.state !== 'active' || grant.pausedAll) return {};
    for (const receipt of runs.workflowReceipts(grantId, actor.id, watch.due)) {
      const match = /^VK-(\d+)@\d+$/.exec(receipt.result);
      if (!match || used(receipt.id)) continue;
      const task = board.tasks.find(item => item.id === Number(match[1]));
      const event = workflowInput(board, 'webhook', task, project);
      if (event) return { event, task: task.id, job: receipt.id };
    }
    return {};
  }
  return { owner, caller, webhookWatch, worker: briefs.exchange, close: runs.close };
}
