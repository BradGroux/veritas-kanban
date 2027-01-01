// Local only. Run each rate in a separate disposable workspace. The three simulated
// destinations store only the job reference and padding, never the request body.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, mkdirSync, rmSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';
import { setTimeout as wait } from 'node:timers/promises';
import { connectionRuns } from '../connection-runs.js';
import { readPrivate, validatePrivate, restorePrivate } from '../private-backup.js';
import { identify } from '../../scripts/rust-reference/capacity-report.mjs';
const rate = Number(process.argv[2]);
assert.ok([1, 10, 100].includes(rate));
const preflight = process.argv[3] === '--preflight';
assert.equal(process.argv.length, preflight ? 4 : 3);
const build = identify('connections', preflight);
assert.ok(!build.engine || build.engine === 'node', 'Unset VERITAS_TEST_NATIVE for reference storage');
const seconds = preflight ? 0 : 600,
  count = preflight ? 12 : seconds * rate;
const dir = mkdtempSync(join(os.tmpdir(), 'veritas-capacity-'));
const now = () => performance.now();
const open = (where) => connectionRuns(where, 'local', (actor) => actor === 'owner');
const times = { receipt: [], queue: [], delivery: [] };
const stats = (samples) => {
  const list = samples.toSorted((a, b) => a - b);
  return { count: list.length, p95ms: list[Math.ceil(list.length * 0.95) - 1], maxMs: list.at(-1) };
};
let db, worker;
try {
  db = open(dir);
  worker = new DatabaseSync(join(dir, 'effects.sqlite'));
  worker.exec(
    'CREATE TABLE effects(job TEXT PRIMARY KEY,requestKey TEXT UNIQUE);CREATE TABLE deliveries(job TEXT,target INTEGER,body TEXT,PRIMARY KEY(job,target));'
  );
  const write = worker.prepare('INSERT INTO effects VALUES(?,?)');
  const send = worker.prepare('INSERT INTO deliveries VALUES(?,?,?)');
  const { grantId, generation } = db.manage('owner', 'create', {
    caller: 'local',
    project: 'launch',
    action: 'fixture',
    edition: '1',
    fields: ['text'],
    maxConcurrent: 1,
    maxMillis: 30000,
    maxCents: 0,
    maxRequests: count,
    approval: false,
    expires: Date.now() + 3600000,
  });
  const identity = { caller: 'local', project: 'launch', grantId, generation };
  db.manage('owner', 'resume', grantId);
  function request(i) {
    const input = {
      key: String(i),
      project: 'launch',
      action: 'fixture',
      edition: '1',
      fields: { text: '' },
    };
    input.fields.text = 'x'.repeat(4096 - Buffer.byteLength(JSON.stringify(input)));
    return input;
  }
  const cpu = process.cpuUsage(),
    start = now();
  for (let i = 0; i < count; i++) {
    const due = preflight ? now() : start + (i * 1000) / rate;
    while (now() < due) await wait(due - now());
    const input = request(i);
    const receipt = db.submit(identity, input, 0);
    times.receipt.push(now() - due);
    assert.equal(receipt.status, 'queued');
    const received = now();
    db.advance(grantId, receipt.id, 'start');
    times.queue.push(now() - received);
    worker.exec('BEGIN');
    write.run(receipt.id, input.key);
    for (let j = 0; j < 3; j++) send.run(receipt.id, j, receipt.id.padEnd(1024));
    worker.exec('COMMIT');
    times.delivery.push(now() - received);
    db.advance(grantId, receipt.id, 'succeeded', null, receipt.id);
    if (i % rate === 0) assert.equal(db.submit(identity, input, 0).id, receipt.id);
    if (i === count / 2) {
      db.close();
      db = open(dir);
    }
  }
  const elapsed = now() - start;
  const usage = process.cpuUsage(cpu);
  assert.throws(() => db.submit(identity, request(count), 0), /Request limit/);
  db.close();
  db = null;
  const bytes = readdirSync(dir).reduce((n, name) => n + statSync(join(dir, name)).size, 0);
  const peakLoadKiB = process.resourceUsage().maxRSS;
  const recovery = now();
  const snapshot = readPrivate(dir, 'local');
  validatePrivate(snapshot, []);
  const restored = join(dir, 'restored');
  mkdirSync(restored);
  restorePrivate(restored, 'local', snapshot);
  const recoveryMs = now() - recovery;
  db = open(restored);
  assert.throws(() => db.submit(identity, request(0), 0), /paused/);
  db.manage('owner', 'resume', grantId);
  const inspect = worker.prepare(
    'SELECT e.requestKey, count(d.target) AS n FROM effects e JOIN deliveries d ON d.job=e.job WHERE e.job=? AND length(d.body)=1024 AND substr(d.body,1,36)=e.job AND d.target IN (0,1,2)'
  );
  assert.equal(worker.prepare('SELECT count(*) n FROM effects').get().n, count);
  assert.equal(worker.prepare('SELECT count(*) n FROM deliveries').get().n, count * 3);
  let cursor,
    verified = 0;
  while (true) {
    const rows = db.history(identity, cursor, 200);
    if (!rows.length) break;
    for (const row of rows) {
      const match = inspect.get(row.id);
      assert.equal(match.n, 3);
      assert.equal(match.requestKey, String(count - 1 - verified++));
      assert.equal(row.requestKey, match.requestKey);
      assert.equal(row.result, row.id);
      assert.equal(row.status, 'succeeded');
      assert.equal(row.cents, 0);
    }
    cursor = rows.at(-1).seq;
  }
  assert.equal(verified, count);
  const receipt = stats(times.receipt);
  db.manage('owner', 'revoke', grantId);
  assert.throws(() => db.history(identity), /unavailable/);
  console.log(
    JSON.stringify({
      ...build,
      case: 'connections',
      preflight,
      rate,
      seconds,
      arch: process.arch,
      receiptBudgetMs: rate <= 10 ? 2000 : null,
      ...(process.env.VERITAS_CAPACITY_RAW === '1' ? { samples: times } : {}),
      elapsed,
      verified,
      deliveries: verified * 3,
      bytes,
      peakLoadKiB,
      peakTotalKiB: process.resourceUsage().maxRSS,
      usage,
      recoveryMs,
      receipt,
      queue: stats(times.queue),
      delivery: stats(times.delivery),
      billedUnits: 0,
      cents: 0,
      node: process.version,
      os: os.release(),
      cpu: os.cpus()[0].model,
    })
  );
  if (!preflight && rate <= 10) assert.ok(receipt.p95ms < 2000, 'Receipt budget exceeded');
} finally {
  db?.close();
  worker?.close();
  rmSync(dir, { recursive: true, force: true });
}
