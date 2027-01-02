// Compare saved scale logs. No services, builds or load generators run here.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const digest = (text) => createHash('sha256').update(text).digest('hex');
const effect = (label) => digest(JSON.stringify('- [ ] ' + label));
const positive = (n) => Number.isSafeInteger(n) && n > 0;
const time = (n) => Number.isFinite(n) && n >= 0;
const cpu = (s) => typeof s === 'string' && /^(?:\d+-)?(?:\d+:)?\d+:\d\d(?:\.\d+)?$/.test(s);

function timing(series, count) {
  assert.ok(
    Array.isArray(series?.ms) && series.ms.length === count && series.ms.every(time),
    'Incomplete timing samples'
  );
  const sorted = series.ms.toSorted((a, b) => a - b);
  assert.equal(series.p95, sorted[Math.ceil(count * 0.95) - 1]);
  assert.equal(series.max, sorted.at(-1));
  return { count, p95: series.p95, max: series.max };
}

function board(row, label, tasks, clients, workers) {
  assert.equal(row.label, label);
  assert.equal(row.tasks, tasks);
  assert.equal(row.clients, clients);
  assert.equal(row.workers, workers);
  for (const key of ['coldMs', 'writeMs']) assert.ok(time(row[key]), key);
  for (const key of ['inputBytes', 'startBytes', 'endBytes']) assert.ok(positive(row[key]), key);
  assert.ok(positive(row.idle.rssKiB) && cpu(row.idle.cpuTime));
  if (row.saveStatus !== 200) {
    assert.ok(tasks > 100 && [400, 413, 422].includes(row.saveStatus), 'Unexpected board refusal');
    assert.equal(row.unsupported, 'Board refused. Original revision retained.');
    for (const key of ['read', 'recovered', 'replay', 'recoveryMs']) assert.ok(!(key in row));
    assert.ok(Number.isSafeInteger(row.refusal.original) && row.refusal.original >= 0);
    assert.equal(row.refusal.recovered, row.refusal.original);
    return { unsupported: true, status: row.saveStatus };
  }
  assert.ok(!('unsupported' in row) && !('refusal' in row));
  assert.equal(row.recovered, tasks);
  assert.ok(positive(row.replay.original));
  assert.deepEqual(row.replay, {
    original: row.replay.original,
    recovered: row.replay.original,
    messages: 1,
  });
  assert.ok(positive(row.liveBytes) && positive(row.busy.rssKiB) && cpu(row.busy.cpuTime));
  for (const key of ['heldMs', 'contendedWriteMs', 'recoveryMs']) assert.ok(time(row[key]), key);
  assert.ok(row.contendedWriteMs >= row.heldMs);
  return {
    read: timing(row.read, 5 * clients),
    writeMs: row.writeMs,
    heldMs: row.heldMs,
    contendedWriteMs: row.contendedWriteMs,
    recoveryMs: row.recoveryMs,
    recovered: row.recovered,
  };
}

function processes(row, n) {
  assert.equal(row.activeProcesses, n);
  assert.equal(row.results, n);
  assert.ok(time(row.startupMs));
  assert.ok(row.readyRssKiB.length === n && row.readyRssKiB.every(positive));
  assert.ok(row.readyCpuTime.length === n && row.readyCpuTime.every(cpu));
  return timing(row.completion, n);
}

function jobs(row, n, native) {
  const count = n === 25 ? 32 : n;
  const faults = n === 1 ? (native ? 2 : 1) : 0;
  assert.equal(row.workers, n);
  assert.equal(row.verified, count + faults);
  assert.equal(row.effects, row.verified);
  assert.equal(row.workerEvidence.length, row.verified);
  assert.ok(time(row.workerRecoveryMs));
  const expected = Array.from({ length: count }, (_, i) => effect('Queued ' + i));
  if (native) {
    assert.equal(row.refusedAt, n === 25 ? 32 : undefined);
    assert.equal(row.depth.length, row.admitted.length);
    let remaining = count;
    row.depth.forEach((depth, i) => {
      assert.equal(depth, remaining);
      const admitted = row.admitted[i];
      assert.ok(positive(admitted) && admitted <= Math.min(2, n, remaining));
      // Only the largest queue reuses a lane. Its last two jobs can
      // belong to the same worker, which cannot claim both at once.
      if (n !== 25 || remaining > 2) assert.equal(admitted, Math.min(remaining, 2));
      remaining -= admitted;
    });
    assert.equal(remaining, 0);
    if (faults) {
      expected.push(effect('Effect before interruption'), effect('Lease before interruption'));
      assert.ok(time(row.leaseExpiryWaitMs));
      assert.deepEqual(row.interruption, {
        confirmed: 1,
        released: 1,
        staleReportsDenied: 2,
        effectReplays: 0,
      });
    } else assert.equal(row.interruption, undefined);
  } else {
    assert.equal(row.admission, 'standalone per-grant concurrency');
    assert.deepEqual(row.interruption, { confirmed: Number(n === 1), effectReplays: 0 });
    if (faults) {
      expected.push(effect('Queued 1'));
      assert.equal(row.interruptionClock, 'injected expiry');
    }
  }
  let events = 0,
    attempts = 0;
  for (const [i, item] of row.workerEvidence.entries()) {
    assert.equal(item.seq, i + 1);
    assert.equal(item.status, 'succeeded');
    if (!native) continue;
    assert.equal(item.effect, expected[i]);
    const confirmed = i === count,
      retry = i === count + 1;
    assert.deepEqual(item.events, [
      ...(retry ? ['queued', 'leased'] : []),
      'queued',
      'leased',
      'running',
      ...(confirmed ? ['uncertain', 'reconciled'] : []),
      'succeeded',
    ]);
    assert.deepEqual(item.attempts, [
      ...(retry ? [{ generation: 1, status: 'released', began: false }] : []),
      { generation: retry ? 2 : 1, status: confirmed ? 'uncertain' : 'succeeded', began: true },
    ]);
    events += item.events.length;
    attempts += item.attempts.length;
  }
  // Reference lanes may submit in different orders. The interruption drills
  // also differ, so verify each engine's exact outputs independently.
  assert.deepEqual(row.workerEvidence.map((r) => r.effect).sort(), expected.sort());
  if (native) {
    assert.equal(row.events, events);
    assert.equal(row.attempts, attempts);
  }
  return {
    jobs: timing(row.jobs, count),
    verified: row.verified,
    workerRecoveryMs: row.workerRecoveryMs,
  };
}

export function compareScale(referenceText, nativeText, fixtureOnly = false) {
  function parse(text, engine) {
    const [meta, ...rows] = text
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line));
    assert.equal(meta.engine, engine);
    assert.equal(meta.fixtureOnly, fixtureOnly, 'Wrong measurement mode');
    assert.equal(typeof meta.clean, 'boolean');
    if (!fixtureOnly) assert.ok(meta.clean, 'Use a clean checkout');
    assert.match(meta.revision, /^[a-f0-9]{40}$/);
    for (const h of [meta.driverSha256, meta.sha256]) assert.match(h, /^[a-f0-9]{64}$/);
    assert.equal(meta.driverSha256 === meta.sha256, engine === 'reference');
    for (const key of ['node', 'platform', 'os', 'arch', 'model'])
      assert.ok(typeof meta[key] === 'string' && meta[key].trim());
    assert.ok(Array.isArray(meta.load) && meta.load.length === 3 && meta.load.every(time));
    assert.ok(positive(meta.cores) && positive(meta.ram));
    assert.ok(
      rows.every((row) => !('failure' in row)),
      'Reported workload failure'
    );
    return { meta, rows, logSha256: digest(text) };
  }
  const ref = parse(referenceText, 'reference'),
    rust = parse(nativeText, 'native');
  for (const k of [
    'revision',
    'driverSha256',
    'clean',
    'node',
    'platform',
    'os',
    'arch',
    'model',
    'cores',
    'ram',
  ])
    assert.equal(ref.meta[k], rust.meta[k], k);
  const boards = [],
    workers = [];
  function pair(label, tasks, clients) {
    const left = ref.rows.shift(),
      right = rust.rows.shift();
    const reference = board(left, label, tasks, clients, 0);
    const native = board(right, label, tasks, clients, fixtureOnly ? 1 : 0);
    boards.push({ label, reference, native });
    return right;
  }
  if (!fixtureOnly) {
    for (const tasks of [100, 1000, 10000, 100000]) pair('tasks' + tasks, tasks, 1);
    for (const clients of [50, 100]) pair('clients' + clients, 100, clients);
  }
  for (const n of fixtureOnly ? [1] : [1, 5, 10, 25]) {
    const processTimings = {
      reference: processes(ref.rows.shift(), n),
      native: processes(rust.rows.shift(), n),
    };
    const right = fixtureOnly ? pair('fixture', 100, 1) : rust.rows.shift();
    if (!fixtureOnly) board(right, 'workers' + n, 100, 1, n);
    const left = ref.rows.shift();
    assert.equal(left.label, 'workers' + n);
    workers.push({
      count: n,
      processTimings,
      reference: jobs(left, n, false),
      native: jobs(right, n, true),
    });
  }
  function peak(input, engine) {
    const tasks = fixtureOnly ? 100 : Math.max(...boards
      .filter((row) => row.label.startsWith('tasks') && !row[engine].unsupported)
      .map((row) => row[engine].recovered));
    const clients = fixtureOnly ? 2 : 100;
    const count = fixtureOnly ? 1 : 25;
    const row = input.rows.shift();
    assert.ok(row && row.saveStatus === 200, 'Missing combined workload');
    const result = board(row, 'combined', tasks, clients, count);
    const completion = processes(row.processes, count);
    const burstMs = row.processes.burstMs;
    assert.ok(time(burstMs) && burstMs >= Math.max(...row.read.ms.slice(0, clients)));
    assert.equal(input.rows.length, 0, 'Extra scale measurements');
    return { tasks, clients, count, burstMs, completion, ...result };
  }
  const combined = { reference: peak(ref, 'reference'), native: peak(rust, 'native') };
  combined.sameSize = combined.reference.tasks === combined.native.tasks;
  return { fixtureOnly, reference: ref, native: rust, boards, workers, combined };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [left, right, mode, ...extra] = process.argv.slice(2);
  assert.ok(left && right && !extra.length && (mode === undefined || mode === '--fixture-check'));
  console.log(
    JSON.stringify(
      compareScale(
        readFileSync(left, 'utf8'),
        readFileSync(right, 'utf8'),
        mode === '--fixture-check'
      ),
      null,
      2
    )
  );
}
