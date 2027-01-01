import { z } from 'zod';
import { createHmac } from 'node:crypto';
import { visibleTask } from './public/links.js';

const seq = z.int().nonnegative();
import { types as eventLabels } from './public/subscriptions.js';
import { currentTask, entries } from './public/collection.js';
const kind = z.enum(Object.keys(eventLabels));
const record = z.strictObject({
  seq,
  types: z.array(kind).min(1).max(kind.options.length),
  task: seq,
  revision: seq,
  at: seq,
  origin: z.enum(['human', 'system', 'agent']),
  attempts: seq,
  manual: seq.optional(),
  deferred: z.boolean().optional(),
  next: seq,
  firstFailure: seq.nullable(),
  status: z.enum(['pending', 'delivered', 'quarantined', 'unavailable']),
});
export const subscription = z.strictObject({
  epoch: z.uuid(),
  cursor: seq,
  events: z.array(kind).min(1).max(kind.options.length),
  history: z.array(record).max(100),
});
export function startStream(sql, events) {
  const { epoch, cursor } = sql
    .prepare('SELECT epoch,(SELECT IFNULL(MAX(seq),0) FROM journal) cursor FROM stream')
    .get();
  return subscription.parse({ epoch, cursor, events, history: [] });
}
function assert(ok, message, status = 409) {
  if (!ok) throw Object.assign(Error(message), { status });
}
// The journal is the durable source. A page advances only through examined rows.
// A project move invalidates earlier queued events, including moves out and back.
export function journalPage(sql, stream, board, project, pending, accounts = []) {
  assert(
    sql.prepare('SELECT epoch FROM stream').get()?.epoch === stream.epoch,
    'The workspace was restored. Create a new subscription.',
    410
  );
  const byId = new Map(board.tasks.map((t) => [t.id, t]));
  const current = (id, seq) => {
    const task = byId.get(id);
    return (
      visibleTask(board, task) &&
      task.p === Number(project) &&
      !sql
        .prepare(
          "SELECT 1 FROM journal WHERE task=? AND seq>? AND json_type(delta,'$.p') IS NOT NULL LIMIT 1"
        )
        .get(id, seq)
    );
  };
  function galleryType(task, index) {
    const entry = board.gallery?.[index - 1];
    if (
      !entry ||
      entry.task !== task ||
      entry.project !== Number(project) ||
      entries(board, entry.project, entry.collection).get(task) !== entry
    )
      return;
    const approved = currentTask(board, entry, accounts);
    if (approved)
      return /\n\nRecording · [0-9a-f]{64}$/.test(approved.output)
        ? 'demo.ready'
        : 'document.ready';
  }
  function awaitingDecision(id,edition){
    const latest=byId.get(id)?.briefs?.at(-1);
    return latest?.kind==='submit' && latest.edition===edition;
  }
  if (pending) {
    if (!current(pending.task, pending.seq)) return false;
    const ready = pending.types.find((type) => type.endsWith('.ready'));
    const approval=pending.types.includes('approval.requested');
    if (!ready && !approval) return true;
    const row = sql
      .prepare('SELECT delta FROM journal WHERE seq=? AND task=?')
      .get(pending.seq, pending.task);
    if (!row) return false;
    const delta=JSON.parse(row.delta);
    if (approval && !awaitingDecision(pending.task,delta.briefSubmission?.[1])) return false;
    return !ready || galleryType(pending.task, delta.galleryEntry?.[1]) === ready;
  }
  const rows = sql
    .prepare(
      'SELECT seq,revision,task,at,origin,created,delta FROM journal WHERE seq>? ORDER BY seq LIMIT 101'
    )
    .all(stream.cursor);
  for (const row of rows.slice(0, 100)) {
    const { seq, revision, task, at, origin } = row;
    const delta = JSON.parse(row.delta);
    const types = [];
    if (delta.newlyBlocked?.[1] === 1) types.push('project.blocked');
    if (delta.galleryEntry) {
      const ready = galleryType(task, delta.galleryEntry[1]);
      if (ready) types.push(ready);
    }
    const status = delta.agentStatus?.[1];
    if (status === 'completed' || status === 'failed') types.push('agent.' + status);
    if (delta.briefSubmission && awaitingDecision(task,delta.briefSubmission[1]))
      types.push('approval.requested');
    if (row.created) types.push('task.created');
    if (delta.s?.[1] === 3) types.push('task.completed');
    if (delta.s?.[1] === 2) types.push('review.requested');
    if (!row.created && (delta.decision || delta.s?.[0] === 2)) types.push('review.changed');
    const selected = types.filter((t) => stream.events.includes(t));
    if (selected.length && current(task, seq)) {
      return {
        seq,
        revision,
        task,
        at,
        origin: origin || 'human',
        types: selected,
        attempts: 0,
        next: 0,
        status: 'pending',
        firstFailure: null,
      };
    }
    stream.cursor = seq;
  }
  return rows.length > 100;
}
export function deliver(policy, read, input, now, grantId, secret) {
  const stream = policy.subscription;
  const id = (row) => stream.epoch + '.' + row.seq;
  const cursor = () => stream.epoch + '.' + stream.cursor;
  const pending = stream.history.find((r) => r.status === 'pending');
  const retry = (r) => Math.max(0, r.next - now);
  const fail = (r) => {
    r.firstFailure ??= now;
    if (r.attempts >= 4 + (r.manual ?? 0)) {
      r.status = 'quarantined';
      stream.cursor = Math.max(stream.cursor, r.seq);
    }
  };
  if (input.command === 'ack') {
    const r = stream.history.find((r) => id(r) === input.event);
    assert(r, 'Unknown event.');
    if (r.status === 'delivered') return { cursor: cursor(), status: r.status };
    assert(r === pending && r.attempts === input.attempt, 'Check the current delivery attempt.');
    if (r.deferred) {
      assert(input.retryAfterMs !== undefined, 'This attempt was already deferred.');
      return { cursor: cursor(), status: r.status };
    }
    if (input.retryAfterMs !== undefined) {
      r.deferred = true;
      const delay = z.int().min(0).max(900000).parse(input.retryAfterMs);
      fail(r);
      r.next = now + Math.max(delay, 1000 * 2 ** Math.min(3, r.attempts - 1));
    } else {
      r.status = 'delivered';
      stream.cursor = Math.max(stream.cursor, r.seq);
    }
    return { cursor: cursor(), status: r.status };
  }
  assert(input.command === 'next', 'This connection only receives events.', 403);
  if (input.cursor !== undefined)
    assert(input.cursor === cursor(), 'Read the current cursor before resuming.');
  if (pending && retry(pending)) return { cursor: cursor(), retryAfterMs: retry(pending) };
  if (pending) {
    if (!read(pending)) {
      pending.status = 'unavailable';
      stream.cursor = Math.max(stream.cursor, pending.seq);
    } else if (pending.attempts && !pending.deferred) fail(pending);
    if (pending.status !== 'pending') return { cursor: cursor(), status: pending.status };
  }
  const r = pending || read();
  if (typeof r === 'boolean') return { cursor: cursor(), more: r };
  if (!pending) {
    assert(stream.history.length < policy.maxRequests, 'Notification limit reached.', 429);
    stream.history.push(r);
  }
  r.deferred = false;
  r.attempts++;
  r.next = now + 15000 * 2 ** Math.min(3, r.attempts - 1);
  const event = {
    version: 1,
    id: id(r),
    receipt: grantId + '.' + r.seq,
    at: r.at,
    origin: r.origin,
    types: r.types,
    attempt: r.attempts,
    fields: Object.fromEntries(policy.fields.map((f) => [f, r[f]])),
  };
  const body = JSON.stringify(event);
  assert(Buffer.byteLength(body) <= 4096, 'Event exceeds 4 KiB.');
  return {
    cursor: cursor(),
    body,
    signature: createHmac('sha256', secret).update(body).digest('hex'),
  };
}
