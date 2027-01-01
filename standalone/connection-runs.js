import { subscription, deliver } from './connection-events.js';
import { createHash, randomUUID } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { z } from 'zod';

const id = z.string().trim().min(1).max(128);
const amount = z.int().nonnegative();
const policy = z.strictObject({
  caller: id,
  project: id,
  action: id,
  edition: id,
  executor: id.optional(),
  fields: z.array(id).max(100),
  expires: amount,
  maxRequests: z.int().positive(),
  maxConcurrent: z.int().positive(),
  maxMillis: z.int().positive(),
  maxCents: amount,
  approval: z.boolean(),
  subscription: subscription.optional(),
  workflow: z
    .strictObject({
      index: amount,
      version: amount,
      name: z.string().min(1).max(500),
      hash: z.string().length(64),
    })
    .optional(),
  source: z.strictObject({ type: id, map: z.record(id, id) }).optional(),
  libraryAction: amount.optional(),
}).refine(p => p.libraryAction === undefined || p.action === "work.run");
const submission = z.strictObject({
  key: id,
  project: id,
  edition: id,
  action: id,
  fields: z.record(id, z.string().max(12000)),
});
const vote = z.strictObject({
  actor: z.uuid(),
  at: amount,
  choice: z.enum(['approve', 'reject', 'return']),
  reason: z.string().trim().min(1).max(500),
});
const stored = submission.extend({
  approver: z.uuid().optional(),
  decision: vote.optional(),
  baseline: z.strictObject({title:z.string().optional(), desc:z.string().optional()}).optional(),
});
function requireThat(ok, message) {
  if (!ok) throw Object.assign(Error(message), { status: 409 });
}
function digest(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

// Internal host interface. The host authenticates the caller and prices the action.
// No request body can supply a credential, owner decision, approval flag or unit cost.
export function connectionRuns(dir, workspace, owner, now = Date.now) {
  id.parse(workspace);
  const sql = new DatabaseSync(join(dir, 'connection-runs.sqlite'));
  function transaction(fn) {
    sql.exec('BEGIN IMMEDIATE');
    try {
      const value = fn();
      sql.exec('COMMIT');
      return value;
    } catch (error) {
      sql.exec('ROLLBACK');
      throw error;
    }
  }
  try {
    sql.exec('PRAGMA busy_timeout=1500; PRAGMA synchronous=FULL;');
    sql.exec(`CREATE TABLE IF NOT EXISTS connection_stop(workspace TEXT PRIMARY KEY, paused INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS connection_policies(workspace TEXT, id TEXT, policy TEXT NOT NULL,
      state TEXT NOT NULL, generation INTEGER NOT NULL, used INTEGER NOT NULL, cents INTEGER NOT NULL,
      PRIMARY KEY(workspace,id));
    CREATE TABLE IF NOT EXISTS connection_jobs(seq INTEGER PRIMARY KEY, workspace TEXT, grantId TEXT,
      id TEXT UNIQUE, requestKey TEXT, fingerprint TEXT, edition TEXT, status TEXT, created INTEGER,
      deadline INTEGER, cents INTEGER, result TEXT,
      UNIQUE(workspace,grantId,requestKey));
    CREATE TABLE IF NOT EXISTS connection_inputs(workspace TEXT, job TEXT, payload TEXT NOT NULL,
      PRIMARY KEY(workspace,job));
    CREATE INDEX IF NOT EXISTS connection_history ON connection_jobs(workspace,grantId,seq);
    CREATE INDEX IF NOT EXISTS connection_active ON connection_jobs(workspace,grantId,status);`);
  } catch (error) {
    sql.close();
    throw error;
  }
  const get = (q, ...args) => sql.prepare(q).get(workspace, ...args);
  const run = (q, ...args) => sql.prepare(q).run(workspace, ...args);
  const stopped = () => !!get('SELECT paused FROM connection_stop WHERE workspace=?')?.paused;
  function persist({ policy, id }) {
    const updated = sql
      .prepare('UPDATE connection_policies SET policy=?,used=? WHERE workspace=? AND id=?')
      .run(JSON.stringify(policy), policy.subscription.history.length, workspace, id);
    requireThat(updated.changes === 1, 'Refresh the subscription.');
  }
  function find(grantId) {
    const row = get('SELECT * FROM connection_policies WHERE workspace=? AND id=?', grantId);
    requireThat(row, 'Connection unavailable.');
    return { ...row, policy: JSON.parse(row.policy) };
  }
  function inFlight(grantId) {
    return get(
      "SELECT count(*) n FROM connection_jobs WHERE workspace=? AND grantId=? AND status IN ('running','uncertain')",
      grantId
    ).n;
  }
  function manage(actor, command, value) {
    return transaction(() => {
      requireThat(owner(actor) === true, 'Only an owner can manage connections.');
      if (['pauseAll', 'resumeAll'].includes(command)) {
        run('INSERT OR REPLACE INTO connection_stop VALUES(?,?)', Number(command === 'pauseAll'));
        return {
          paused: stopped(),
          active: get(
            "SELECT count(*) n FROM connection_jobs WHERE workspace=? AND status IN ('running','uncertain')"
          ).n,
        };
      }
      let grantId;
      if (command === 'create') {
        const rules = policy.parse(value);
        requireThat(rules.expires > now(), 'Set a future expiry.');
        grantId = randomUUID();
        run(
          "INSERT INTO connection_policies VALUES(?,?,?,'paused',1,0,0)",
          grantId,
          JSON.stringify(rules)
        );
      } else {
        grantId = id.parse(value);
        const row = find(grantId);
        if (command !== 'inspect') {
          requireThat(row.state !== 'revoked', 'Access was revoked.');
          requireThat(
            ['revoke', 'pause', 'resume', 'rotate'].includes(command),
            'Choose a connection action.'
          );
          const state =
            command === 'revoke' ? 'revoked' : command === 'resume' ? 'active' : 'paused';
          sql
            .prepare(
              'UPDATE connection_policies SET state=?,generation=generation+? WHERE workspace=? AND id=?'
            )
            .run(state, Number(command === 'rotate'), workspace, grantId);
          // Revocation is permanent. Work already started still needs a real outcome.
          if (command === 'revoke')
            run(
              `UPDATE connection_jobs SET status='cancelled'
               WHERE workspace=? AND grantId=? AND status IN ('pending approval','queued')`,
              grantId
            );
        }
      }
      const { policy: rules, generation, state, used, cents } = find(grantId);
      return {
        ...rules,
        grantId,
        generation,
        state,
        used,
        cents,
        pausedAll: stopped(),
        active: inFlight(grantId),
      };
    });
  }
  function authorize(identity) {
    const row = find(identity.grantId);
    requireThat(
      identity.caller === row.policy.caller &&
        identity.generation === row.generation &&
        row.state !== 'revoked' &&
        identity.project === row.policy.project,
      'Connection unavailable.'
    );
    requireThat(row.policy.expires > now(), 'Connection expired.');
    return row;
  }
  function enabled(row) {
    requireThat(!stopped() && row.state === 'active', 'Automation is paused.');
  }
  // Review reconciliation notes are private. History only needs the receipt.
  const historyFields = row => row.policy.action === 'review.read'
    ? 'seq,id,requestKey,edition,status,created,deadline,cents,NULL AS result'
    : projection;
  const projection = 'seq,id,requestKey,edition,status,created,deadline,cents,result';
  const lookup = (grantId, job) =>
    get(
      'SELECT ' + projection + ' FROM connection_jobs WHERE workspace=? AND grantId=? AND id=?',
      grantId,
      job
    );
  function submit(identity, input, estimate, { lookupOnly = false, revision, baseline, summary } = {}) {
    return transaction(() => {
      const row = authorize(identity);
      enabled(row);
      const p = row.policy;
      const request = submission.parse(input);
      const keys = Object.keys(request.fields).sort();
      requireThat(
        request.project === p.project &&
          request.action === p.action &&
          request.edition === p.edition &&
          (request.fields.executor === undefined || (p.action === 'task.create' && request.fields.executor === p.executor)) &&
          keys.every((k) => p.fields.includes(k)),
        'Review the project, edition, action and fields.'
      );
      const hash = digest([
        request.project,
        request.action,
        request.edition,
        keys.map((k) => [k, request.fields[k]]),
      ]);
      const existing = get(
        'SELECT id,fingerprint FROM connection_jobs WHERE workspace=? AND grantId=? AND requestKey=?',
        row.id,
        request.key
      );
      if (existing) {
        requireThat(existing.fingerprint === hash, 'Use a new request key for changed input.');
        return lookup(row.id, existing.id);
      }
      if (lookupOnly) return null;
      if (revision !== undefined)
        requireThat(
          request.fields.revision === String(revision),
          'Check the new revision before sending this request.'
        );
      const cents = amount.parse(estimate);
      requireThat(row.used < p.maxRequests, 'Request limit reached.');
      requireThat(cents <= p.maxCents - row.cents, 'Spending limit reached.');
      const job = randomUUID();
      run(
        'INSERT INTO connection_jobs(workspace,grantId,id,requestKey,fingerprint,edition,status,created,cents) VALUES(?,?,?,?,?,?,?,?,?)',
        row.id,
        job,
        request.key,
        hash,
        p.edition,
        p.approval ? 'pending approval' : 'queued',
        now(),
        cents
      );
      // The host binds the issuing owner to this proposal. Rotation must
      // not move an outstanding decision to a different account.
      const payload = stored.parse({
        ...request,
        ...(p.approval && identity.issuer ? {approver: identity.issuer} : {}),
        ...(baseline ? {baseline: baseline(request)} : {})
      });
      run('INSERT INTO connection_inputs VALUES(?,?,?)', job, JSON.stringify(payload));
      sql
        .prepare(
          'UPDATE connection_policies SET used=used+1,cents=cents+? WHERE workspace=? AND id=?'
        )
        .run(cents, workspace, row.id);
      // This read has no external effect. Commit the snapshot and its receipt together.
      if (p.action === 'project.summary') {
        requireThat(!p.approval && summary, 'Project counts unavailable.');
        transitionJob(row.id, job, 'start');
        transitionJob(row.id, job, 'succeeded', null, summary());
      }
      return lookup(row.id, job);
    });
  }
  function history(identity, before = Number.MAX_SAFE_INTEGER, limit = 50) {
    const row = authorize(identity);
    return sql
      .prepare(
        'SELECT ' +
          historyFields(row) +
          ' FROM connection_jobs WHERE workspace=? AND grantId=? AND seq<? ORDER BY seq DESC LIMIT ?'
      )
      .all(workspace, row.id, amount.parse(before), z.int().min(1).max(200).parse(limit));
  }
  function advance(...args) {
    return transaction(() => transitionJob(...args));
  }
  // Persist the decision only if this request can also claim a run slot.
  function approveAndStart(grantId, job, actor, reason) {
    return transaction(() => {
      transitionJob(grantId, job, 'approve', actor, null, { choice: 'approve', reason });
      return transitionJob(grantId, job, 'start');
    });
  }
  function transitionJob(grantId, job, command, actor, reference = null, decision = null, attempt = null) {
    const row = find(grantId),
      current = lookup(grantId, job);
    requireThat(current, 'Receipt unavailable.');
    let request;
    if (command === 'approve' || decision) {
      request = stored.parse(JSON.parse(get(
        'SELECT payload FROM connection_inputs WHERE workspace=? AND job=?', job
      ).payload));
      if (request.approver) requireThat(actor?.id === request.approver && decision, 'Assigned owner and reason required.');
    }
    if (decision) {
      enabled(row);
      requireThat(
        owner(actor) === true &&
          row.policy.expires > now() &&
          current.status === 'pending approval',
        'Review a current, unanswered request.'
      );
      const entry = vote.parse({ ...decision, actor: actor.id, at: now() });
      requireThat(
        command === (entry.choice === 'approve' ? 'approve' : 'cancel'),
        'Check the decision.'
      );
      sql
        .prepare('UPDATE connection_inputs SET payload=? WHERE workspace=? AND job=?')
        .run(JSON.stringify({ ...request, decision: entry }), workspace, job);
    }
    const status = current.status;
    let next,
      deadline = current.deadline;
    if (command === 'start' || command === 'approve') {
      enabled(row);
      requireThat(row.policy.expires > now(), 'Connection expired.');
      if (command === 'approve') {
        requireThat(
          status === 'pending approval' && owner(actor) === true,
          'Owner decision required.'
        );
        next = 'queued';
      } else {
        requireThat(status === 'queued', 'Work is not queued.');
        requireThat(
          inFlight(grantId) < row.policy.maxConcurrent,
          'Concurrent run limit reached.'
        );
        deadline = Math.min(now() + row.policy.maxMillis, row.policy.expires);
        if(row.policy.action==='review.read'){
          requireThat(attempt && authorize(attempt.identity).id===grantId,'Review permission required.');
          deadline=Math.min(deadline,amount.parse(attempt.deadline));
          requireThat(deadline>now(),'The review deadline passed.');
        }
        next = 'running';
      }
    } else if (command === 'cancel') {
      requireThat(
        owner(actor) === true && ['pending approval', 'queued'].includes(status),
        'Only waiting work can be cancelled.'
      );
      next = 'cancelled';
    } else if (status === 'running') {
      requireThat(
        ['succeeded', 'failed', 'uncertain'].includes(command),
        'Report the run outcome.'
      );
      next = now() >= deadline ? 'uncertain' : command;
    } else {
      requireThat(
        status === 'uncertain' &&
          owner(actor) === true &&
          reference &&
          ['succeeded', 'failed'].includes(command),
        'Reconcile the effect with evidence.'
      );
      next = command;
    }
    sql
      .prepare(
        'UPDATE connection_jobs SET status=?,deadline=?,result=? WHERE workspace=? AND grantId=? AND id=?'
      )
      .run(
        next,
        deadline,
        reference === null ? null : id.parse(reference),
        workspace,
        grantId,
        job
      );
    return lookup(grantId, job);

  }
  function expire() {
    return transaction(
      () =>
        run(
          "UPDATE connection_jobs SET status='uncertain' WHERE workspace=? AND status='running' AND deadline<=?",
          now()
        ).changes
    );
  }
  expire();
  return {
    // Some relays use the delivery receipt instead of the event ID.
    // Look up only this grant, including expired and revoked subscriptions.
    isDeliveryReceipt(key) {
      const match = /^(?:event:)?([a-f0-9-]{36})\.([1-9]\d*)$/i.exec(key);
      if (!match) return false;
      const row = get('SELECT policy FROM connection_policies WHERE workspace=? AND id=?',
        match[1].toLowerCase());
      return !!row && !!JSON.parse(row.policy).subscription?.history.some(
        item => String(item.seq) === match[2]
      );
    },
    workflowReceipts(grantId, actor, after) {
      return sql.prepare(`SELECT j.id, j.result FROM connection_jobs j
        JOIN connection_inputs i ON i.workspace=j.workspace AND i.job=j.id
        WHERE j.workspace=? AND j.grantId=? AND j.status='succeeded'
          AND json_extract(i.payload,'$.approver')=?
          AND json_extract(i.payload,'$.decision.actor')=?
          AND json_extract(i.payload,'$.decision.choice')='approve'
          AND json_extract(i.payload,'$.decision.at')>?
        ORDER BY json_extract(i.payload,'$.decision.at'), j.seq`
      ).iterate(workspace, grantId, actor, actor, after);
    },
    approvals(actor, { project, urgent, before = Number.MAX_SAFE_INTEGER }) {
      requireThat(owner(actor) === true, 'Owner required.');
      const time = now();
      const rows = sql
        .prepare(
          `SELECT j.seq,j.id,j.grantId,j.cents,j.created,
        json_extract(p.policy,'$.caller') caller,json_extract(p.policy,'$.expires') expires,
        json_extract(p.policy,'$.project') project,json_extract(p.policy,'$.action') action,
        json_extract(i.payload,'$.fields.revision') revision
        FROM connection_jobs j JOIN connection_policies p ON p.workspace=j.workspace AND p.id=j.grantId
        JOIN connection_inputs i ON i.workspace=j.workspace AND i.job=j.id
        WHERE j.workspace=? AND j.status='pending approval' AND j.seq<?
        AND (json_extract(i.payload,'$.approver') IS NULL OR json_extract(i.payload,'$.approver')=?)
        AND p.state='active' AND json_extract(p.policy,'$.expires')>?
        AND (? IS NULL OR json_extract(p.policy,'$.project')=?)
        AND json_extract(p.policy,'$.expires')<=?
        ORDER BY j.seq DESC LIMIT 26`
        )
        .all(
          workspace,
          amount.parse(before),
          actor.id ?? null,
          time,
          project ?? null,
          project ?? null,
          urgent ? time + 300000 : Number.MAX_SAFE_INTEGER
        );
      return {
        paused: stopped(),
        entries: rows.slice(0, 25),
        next: rows.length > 25 ? rows[24].seq : null,
      };
    },
    decision(identity, job) {
      const row = authorize(identity);
      enabled(row);
      requireThat(lookup(row.id, job), 'Receipt unavailable.');
      const { decision } = stored.parse(
        JSON.parse(
          get('SELECT payload FROM connection_inputs WHERE workspace=? AND job=?', job).payload
        )
      );
      return {
        decision: decision
          ? { choice: decision.choice, at: decision.at, reason: decision.reason }
          : null,
      };
    },
    list(actor, before = Number.MAX_SAFE_INTEGER) {
      requireThat(owner(actor) === true, 'Owner required.');
      const rows = sql
        .prepare(
          `SELECT rowid AS seq, id FROM connection_policies
        WHERE workspace=? AND rowid<? ORDER BY rowid DESC LIMIT 26`
        )
        .all(workspace, amount.parse(before));
      const entries = rows.slice(0, 25).map(({ id }) => manage(actor, 'inspect', id));
      return { entries, paused: stopped(), next: rows.length > 25 ? rows[24].seq : null };
    },
    requests(actor, grantId, before = Number.MAX_SAFE_INTEGER) {
      requireThat(owner(actor) === true, 'Owner required.');
      const row = find(grantId);
      const rows = sql
        .prepare(
          'SELECT ' +
            historyFields(row) +
            ' FROM connection_jobs WHERE workspace=? AND grantId=? AND seq<? ORDER BY seq DESC LIMIT 26'
        )
        .all(workspace, grantId, amount.parse(before));
      return { entries: rows.slice(0, 25), next: rows.length > 25 ? rows[24].seq : null };
    },
    inspect(actor, grantId, job) {
      requireThat(owner(actor) === true, 'Owner required.');
      const receipt = lookup(grantId, job);
      requireThat(receipt, 'Receipt unavailable.');
      const input = get('SELECT payload FROM connection_inputs WHERE workspace=? AND job=?', job);
      return {
        receipt,
        request: stored.parse(JSON.parse(input.payload)),
        policy: find(grantId).policy,
      };
    },
    close: () => sql.close(),
    expire,
    cancel(identity, job) {
      return transaction(() => {
        const grant = authorize(identity);
        enabled(grant);
        const receipt = lookup(grant.id, job);
        requireThat(receipt, 'Receipt unavailable.');
        if (receipt.status === 'cancelled') return receipt;
        requireThat(
          ['pending approval', 'queued'].includes(receipt.status),
          'Only waiting work can be cancelled.'
        );
        run(
          "UPDATE connection_jobs SET status='cancelled' WHERE workspace=? AND grantId=? AND id=?",
          grant.id,
          job
        );
        return lookup(grant.id, job);
      });
    },
    resend(actor, grantId, seq, attempt) {
      requireThat(owner(actor) === true, 'Owner required.');
      return transaction(() => {
        const row = find(id.parse(grantId));
        enabled(row);
        const stream = row.policy.subscription;
        requireThat(stream && row.policy.expires > now(), 'Reconnect this subscriber.');
        const r = stream.history.find((r) => r.seq === seq);
        requireThat(
          r?.status === 'quarantined' &&
            r.attempts === attempt &&
            !stream.history.some((h) => h.status === 'pending'),
          'Refresh delivery history before retrying.'
        );
        requireThat((r.manual ?? 0) < 3, 'Manual retry limit reached.');
        r.status = 'pending';
        r.manual = (r.manual ?? 0) + 1;
        r.deferred = true;
        persist(row);
        return { status: r.status };
      });
    },
    poll(identity, read, input, secret) {
      return transaction(() => {
        const grant = authorize(identity);
        enabled(grant);
        const rules = grant.policy;
        requireThat(rules.action === 'events.read' && rules.subscription, 'Choose a subscription.');
        const before = JSON.stringify(rules);
        const result = deliver(
          rules,
          (pending) => read(rules.subscription, pending),
          input,
          now(),
          grant.id,
          secret
        );
        subscription.parse(rules.subscription);
        if (JSON.stringify(rules) !== before) persist(grant);
        return result;
      });
    },
    manage,
    submit,
    history,
    advance,
    approveAndStart,
    status: (identity, job) => lookup(authorize(identity).id, job),
  };
}

export function validPolicy(raw) {
  return policy.safeParse(JSON.parse(raw)).success;
}
export function validJob(job, raw, policyText) {
  const input = stored.parse(JSON.parse(raw)),
    rules = policy.parse(JSON.parse(policyText));
  const keys = Object.keys(input.fields).sort();
  return (
    (!input.approver || (rules.approval && (!input.decision || input.decision.actor === input.approver))) &&
    (!input.baseline || (input.action === 'task.update' &&
      Object.keys(input.baseline).every(field=>Object.hasOwn(input.fields,field)))) &&
    (!input.decision ||
      (rules.approval &&
        input.decision.at >= job.created &&
        input.decision.at < rules.expires &&
        job.status !== 'pending approval' &&
        (input.decision.choice === 'approve' || job.status === 'cancelled'))) &&
    input.key === job.requestKey &&
    input.edition === job.edition &&
    input.edition === rules.edition &&
    input.project === rules.project &&
    input.action === rules.action &&
    (input.fields.executor === undefined || (rules.action === 'task.create' && input.fields.executor === rules.executor)) &&
    keys.every((k) => rules.fields.includes(k)) &&
    job.fingerprint ===
      digest([input.project, input.action, input.edition, keys.map((k) => [k, input.fields[k]])])
  );
}
