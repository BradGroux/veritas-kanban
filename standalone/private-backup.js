// Operator backups only. These tables must never enter the browser board or a portable project.
import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { lstatSync } from 'node:fs';
import { z } from 'zod';
import { reviewRounds, validRound } from './review-rounds.js';
import { connectionRuns, validJob, validPolicy } from './connection-runs.js';
import { workflowRunRow, validWorkflowRun, workflowSchedule } from './workflow-schedule.js';

const positive = z.int().positive(),
  amount = z.int().nonnegative(),
  uuid = z.uuid();
const tables = {
  runs: workflowRunRow,
  rounds: { seq: positive, task: amount, id: uuid, data: z.string() },
  connection_stop: { paused: z.literal(0).or(z.literal(1)) },
  connection_policies: {
    id: uuid,
    policy: z.string(),
    state: z.enum(['active', 'paused', 'revoked']),
    generation: positive,
    used: amount,
    cents: amount,
  },
  connection_jobs: {
    seq: positive,
    grantId: uuid,
    id: uuid,
    requestKey: z.string(),
    fingerprint: z.string(),
    edition: z.string(),
    status: z.enum([
      'pending approval',
      'queued',
      'running',
      'uncertain',
      'succeeded',
      'failed',
      'cancelled',
    ]),
    created: amount,
    deadline: amount.nullable(),
    cents: amount,
    result: z.string().nullable(),
  },
  connection_inputs: { job: uuid, payload: z.string() },
};
export const privateState = z.strictObject(
  Object.fromEntries(
    Object.entries(tables).map(([table, shape]) => {
      const entries = z.array(z.strictObject(shape));
      return [table, table === "runs" ? entries.optional() : entries];
    })
  )
);
const files = [
  ['private-reviews.sqlite', ['rounds'], reviewRounds],
  ['workflow-runs.sqlite', ['runs'], (dir, workspace) => workflowSchedule(dir, { workspace })],
  [
    'connection-runs.sqlite',
    ['connection_stop', 'connection_policies', 'connection_jobs', 'connection_inputs'],
    connectionRuns,
  ],
];
function requireValid(ok) {
  if (!ok) throw Error('Incomplete review or request history. Keep the original workspace.');
}
export function validatePrivate(rows, accounts) {
  if (!rows) return;
  privateState.parse(rows);
  const people = new Set(accounts.map((a) => a.id));
  const runs = rows.runs ?? [];
  requireValid(new Set(runs.map(row => row.id)).size === runs.length && runs.every(row => validWorkflowRun(row, people)));
  const ids = new Set();
  let previous = 0;
  for (const r of rows.rounds) {
    requireValid(r.seq > previous && !ids.has(r.id) && validRound(r, people));
    ids.add(r.id);
    previous = r.seq;
  }
  requireValid(rows.connection_stop.length <= 1);
  const policies = new Map(),
    inputs = new Map(),
    requests = new Set();
  for (const g of rows.connection_policies) {
    requireValid(!policies.has(g.id) && validPolicy(g.policy));
    const saved=JSON.parse(g.policy);
    policies.set(g.id, { ...g, count: saved.subscription?.history.length??0, total: 0 });
  }
  for (const entry of rows.connection_inputs) {
    requireValid(!inputs.has(entry.job));
    inputs.set(entry.job, entry.payload);
  }
  previous = 0;
  for (const job of rows.connection_jobs) {
    const g = policies.get(job.grantId),
      key = job.grantId + ':' + job.requestKey;
    requireValid(
      g &&
        job.seq > previous &&
        !requests.has(key) &&
        inputs.has(job.id) &&
        validJob(job, inputs.get(job.id), g.policy)
    );
    previous = job.seq;
    requests.add(key);
    inputs.delete(job.id);
    g.count++;
    g.total += job.cents;
  }
  requireValid(
    !inputs.size && [...policies.values()].every((g) => g.used === g.count && g.cents === g.total)
  );
}
export function readPrivate(dir, workspace) {
  const rows = Object.fromEntries(Object.keys(tables).map((k) => [k, []]));
  scanPrivate(dir, workspace, (k, row) => rows[k].push({ ...row }));
  if (!rows.runs.length) delete rows.runs;
  if (Object.values(rows).some((values) => values.length)) return rows;
}
function scanPrivate(dir, workspace, visit) {
  for (const [name, keys] of files) {
    const file = join(dir, name),
      info = lstatSync(file, { throwIfNoEntry: false });
    if (!info) continue;
    requireValid(info.isFile());
    const db = new DatabaseSync(file, { readOnly: true });
    try {
      db.exec('PRAGMA busy_timeout=1500; BEGIN');
      requireValid(db.prepare('PRAGMA quick_check').get().quick_check === 'ok');
      for (const k of keys) {
        const records = db
          .prepare(
            'SELECT ' +
              Object.keys(tables[k]).join(',') +
              ' FROM ' +
              k +
              ' WHERE workspace=? ORDER BY rowid'
          )
          .iterate(workspace);
        for (const row of records) visit(k, row);
      }
    } finally {
      db.close();
    }
  }
}
// Never resume work automatically or change the original backup.
function restoredRow(k, row) {
  if (k === 'runs' && ['scheduled', 'armed', 'wait', 'approval', 'agent', 'dispatching'].includes(row.status)) {
    const record = JSON.parse(row.record);
    record.status = 'cancelled';
    record.revision++;
    record.events.push({ at: record.events.at(-1).at, action: 'Cancelled on restore' });
    return { ...row, status: record.status, record: JSON.stringify(record) };
  }
  if (k === 'connection_policies' && row.state === 'active') return { ...row, state: 'paused' };
  if (k === 'connection_jobs' && row.status === 'running') return { ...row, status: 'uncertain' };
  return row;
}
export function restorePrivate(dir, workspace, rows) {
  if (!rows) return;
  for (const [name, keys, init] of files) {
    if (!keys.some((k) => (rows[k]?.length ?? 0))) continue;
    init(dir, workspace, () => false).close();
    const db = new DatabaseSync(join(dir, name));
    try {
      db.exec('PRAGMA synchronous=FULL; BEGIN IMMEDIATE');
      for (const k of keys) {
        const cols = Object.keys(tables[k]);
        const insert = db.prepare(
          'INSERT INTO ' +
            k +
            '(workspace,' +
            cols.join(',') +
            ') VALUES (?,' +
            cols.map(() => '?').join(',') +
            ')'
        );
        for (const original of rows[k]) {
          const row = restoredRow(k, original);
          insert.run(workspace, ...cols.map((key) => row[key]));
        }
      }
      db.exec('COMMIT');
    } finally {
      db.close();
    }
  }
  // Compare every persisted field in order without retaining a second copy of the payloads.
  const counts = Object.fromEntries(Object.keys(tables).map((k) => [k, 0]));
  scanPrivate(dir, workspace, (k, row) => {
    const original = rows[k]?.[counts[k]++];
    requireValid(original);
    const expected = restoredRow(k, original);
    requireValid(Object.keys(tables[k]).every((key) => row[key] === expected[key]));
  });
  for (const k of Object.keys(tables)) requireValid(counts[k] === (rows[k]?.length ?? 0));
}
