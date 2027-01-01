import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';
import { compareScale } from './compare-scale.mjs';

const workerTiers = [1, 5, 10, 25];
const boardTiers = [
  ['tasks100', 100, 1], ['tasks1000', 1000, 1], ['tasks10000', 10000, 1],
  ['tasks100000', 100000, 1], ['clients50', 100, 50], ['clients100', 100, 100],
];
const driverSha256 = 'a'.repeat(64);
const nativeSha256 = 'b'.repeat(64);
const normalEvents = ['queued', 'leased', 'running', 'succeeded'];

function environment(engine, fixtureOnly) {
  return {
    fixtureOnly, engine, clean: !fixtureOnly,
    sha256: engine === 'reference' ? driverSha256 : nativeSha256,
    driverSha256, revision: 'c'.repeat(40), node: 'v26.15.1',
    platform: 'darwin', os: '27.2.0', arch: 'arm64',
    cores: 10, model: 'Fixture CPU', ram: 34359738368, load: [1, 0.5, 0.25],
  };
}

function timing(count) {
  const ms = Array.from({ length: count }, (_, i) => (count - i) / 4);
  return { ms, p95: Math.ceil(count * 0.95) / 4, max: count / 4 };
}

function board(label, tasks, clients, workers = 0) {
  return {
    label, tasks, clients, workers, coldMs: 15,
    idle: { rssKiB: 2500, cpuTime: '0:00.01' },
    inputBytes: tasks * 120, startBytes: 40000, writeMs: 40, saveStatus: 200,
    read: timing(clients * 5), heldMs: 125, contendedWriteMs: 140,
    busy: { rssKiB: 5500, cpuTime: '0:00.23' },
    liveBytes: 65000, recoveryMs: 30, recovered: tasks,
    replay: { original: 2, recovered: 2, messages: 1 },
    endBytes: 50000,
  };
}

function processes(count) {
  return {
    activeProcesses: count, startupMs: 20,
    readyRssKiB: Array(count).fill(1024), readyCpuTime: Array(count).fill('0:00.00'),
    completion: timing(count), results: count,
  };
}

function effect(label) {
  return createHash('sha256').update(JSON.stringify('- [ ] ' + label)).digest('hex');
}

function attempt(generation, status, began) {
  return { generation, status, began };
}

function demand(count, native) {
  const jobs = count === 25 ? 32 : count;
  const workerEvidence = Array.from({ length: jobs }, (_, i) => ({
    seq: i + 1, status: 'succeeded', effect: effect('Queued ' + i),
    ...(native ? { events: [...normalEvents], attempts: [attempt(1, 'succeeded', true)] } : {}),
  }));
  if (count === 1) {
    if (native) {
      workerEvidence.push({
        seq: 2, status: 'succeeded', effect: effect('Effect before interruption'),
        events: ['queued', 'leased', 'running', 'uncertain', 'reconciled', 'succeeded'],
        attempts: [attempt(1, 'uncertain', true)],
      }, {
        seq: 3, status: 'succeeded', effect: effect('Lease before interruption'),
        events: ['queued', 'leased', ...normalEvents],
        attempts: [attempt(1, 'released', false), attempt(2, 'succeeded', true)],
      });
    } else {
      workerEvidence.push({ seq: 2, status: 'succeeded', effect: effect('Queued 1') });
    }
  }
  const report = {
    jobs: timing(jobs), verified: workerEvidence.length, effects: workerEvidence.length,
    workerRecoveryMs: count === 1 && native ? 1200 : 20, workerEvidence,
  };
  if (!native) {
    return {
      ...report, label: 'workers' + count, workers: count,
      interruption: { confirmed: Number(count === 1), effectReplays: 0 },
      admission: 'standalone per-grant concurrency',
      ...(count === 1 ? { interruptionClock: 'injected expiry' } : {}),
    };
  }
  report.depth = Array.from({ length: Math.ceil(jobs / 2) }, (_, i) => jobs - 2 * i);
  report.admitted = report.depth.map((remaining) => Math.min(remaining, 2));
  report.events = workerEvidence.reduce((sum, row) => sum + row.events.length, 0);
  report.attempts = workerEvidence.reduce((sum, row) => sum + row.attempts.length, 0);
  if (count === 25) report.refusedAt = 32;
  if (count === 1) {
    report.leaseExpiryWaitMs = 1100;
    report.interruption = { confirmed: 1, released: 1, staleReportsDenied: 2, effectReplays: 0 };
  }
  return report;
}

function report(engine, fixtureOnly) {
  const native = engine === 'native';
  const records = [environment(engine, fixtureOnly)];
  if (fixtureOnly) {
    records.push(processes(1), {
      ...board('fixture', 100, 1, native ? 1 : 0),
      ...(native ? demand(1, true) : {}),
    });
    if (!native) records.push(demand(1, false));
    return records;
  }
  records.push(...boardTiers.map(([label, tasks, clients]) => board(label, tasks, clients)));
  for (const count of workerTiers) {
    records.push(processes(count), native
      ? { ...board('workers' + count, 100, 1, count), ...demand(count, true) }
      : demand(count, false));
  }
  return records;
}

const jsonl = (records) => records.map((record) => JSON.stringify(record)).join('\n') + '\n';
const tier = (records, label) => records.find((record) => record.label === label);

function compare(change = () => {}, fixtureOnly = false) {
  const reference = report('reference', fixtureOnly);
  const native = report('native', fixtureOnly);
  change(reference, native);
  return compareScale(jsonl(reference), jsonl(native), fixtureOnly);
}

function refuse(records, label, status = 413) {
  const index = records.findIndex((record) => record.label === label);
  const { tasks, clients, workers, coldMs, idle, inputBytes, startBytes, writeMs, endBytes } = records[index];
  records[index] = {
    label, tasks, clients, workers, coldMs, idle, inputBytes, startBytes, writeMs,
    saveStatus: status, unsupported: 'Board refused. Original revision retained.', endBytes,
    refusal: { original: 1, recovered: 1 },
  };
}

test('compares the six board tiers and all four worker tiers in full mode', () => {
  const result = compare((reference) => {
    // Parallel reference grants can complete in a different order.
    const effects = tier(reference, 'workers25').workerEvidence;
    [effects[0].effect, effects[1].effect] = [effects[1].effect, effects[0].effect];
  });
  assert.equal(result.fixtureOnly, false);
  assert.deepEqual(result.boards.map((row) => row.label), boardTiers.map(([label]) => label));
  assert.deepEqual(result.workers.map(({ count, reference, native }) =>
    [count, reference.verified, native.verified]), [
    [1, 2, 3], [5, 5, 5], [10, 10, 10], [25, 32, 32],
  ]);
  assert.equal(result.boards.find(({ label }) => label === 'clients100').native.read.count, 500);
});

test('allows a serial drain of the two final jobs belonging to one worker', () => {
  const result = compare((_, native) => {
    const record = tier(native, 'workers25');
    record.depth.push(1);
    record.admitted.splice(-1, 1, 1, 1);
  });
  assert.equal(result.workers.at(-1).native.verified, 32);
});

test('keeps a refused larger board distinct from a measured board', () => {
  const result = compare((_, native) => refuse(native, 'tasks100000'));
  const largest = result.boards.find(({ label }) => label === 'tasks100000');
  assert.equal(largest.reference.recovered, 100000);
  assert.deepEqual(largest.native, { unsupported: true, status: 413 });
});

test('accepts the smoke sequence only with the fixture option', () => {
  const result = compare(undefined, true);
  assert.equal(result.fixtureOnly, true);
  assert.deepEqual(result.boards.map((row) => row.label), ['fixture']);
  assert.deepEqual(result.workers.map(({ count }) => count), [1]);
  assert.throws(() => compareScale(jsonl(report('reference', true)), jsonl(report('native', true))));
  assert.throws(() => compareScale(jsonl(report('reference', false)), jsonl(report('native', false)), true));
  assert.throws(() => compareScale(jsonl(report('reference', true)), jsonl(report('native', false)), true));
});

const corruptions = [
  ['a dirty full-mode checkout', (_, native) => { native[0].clean = false; }],
  ['a missing checkout cleanliness flag', (_, native) => { delete native[0].clean; }],
  ['a nonboolean checkout cleanliness flag', (_, native) => { native[0].clean = 'true'; }],
  ['missing load measurements', (_, native) => { delete native[0].load; }],
  ['invalid load measurements', (_, native) => { native[0].load = [1, -1, 0.25]; }],
  ['different machine memory', (_, native) => { native[0].ram *= 2; }],
  ['different source revision', (_, native) => { native[0].revision = 'd'.repeat(40); }],
  ['different Node driver executable', (_, native) => { native[0].driverSha256 = 'e'.repeat(64); }],
  ['a truncated report', (_, native) => { native.pop(); }],
  ['a duplicate trailing record', (_, native) => { native.push(native.at(-1)); }],
  ['a reported workload failure', (_, native) => { tier(native, 'tasks100').failure = 'Error'; }],
  ['board tiers out of order', (_, native) => {
    [native[1], native[2]] = [native[2], native[1]];
  }],
  ['wrong board recovery count', (_, native) => { tier(native, 'tasks100').recovered = 99; }],
  ['missing board replay evidence', (_, native) => { delete tier(native, 'tasks100').replay; }],
  ['a repeated board effect', (_, native) => { tier(native, 'tasks100').replay.messages = 2; }],
  ['mismatched restored revision', (_, native) => { tier(native, 'tasks100').replay.recovered = 3; }],
  ['incorrect read sample count', (_, native) => { tier(native, 'clients50').read = timing(249); }],
  ['a forged tail percentile', (_, native) => { tier(native, 'clients50').read.p95 = 0.25; }],
  ['negative elapsed time', (_, native) => { tier(native, 'tasks100').coldMs = -1; }],
  ['a missing worker process completion', (_, native) => {
    native.find((record) => record.activeProcesses === 25).results = 24;
  }],
  ['an incorrect 25-worker refusal boundary', (_, native) => { tier(native, 'workers25').refusedAt = 31; }],
  ['a missing 25-worker refusal boundary', (_, native) => { delete tier(native, 'workers25').refusedAt; }],
  ['three admitted worker leases', (_, native) => { tier(native, 'workers25').admitted[0] = 3; }],
  ['serial admission while two distinct workers can run', (_, native) => {
    const record = tier(native, 'workers25');
    record.depth = Array.from({ length: 32 }, (_, i) => 32 - i);
    record.admitted = Array(32).fill(1);
  }],
  ['serial admission in a 10-worker final batch of two', (_, native) => {
    const record = tier(native, 'workers10');
    record.depth.push(1);
    record.admitted.splice(-1, 1, 1, 1);
  }],
  ['a missing native worker event', (_, native) => {
    const record = tier(native, 'workers1');
    record.workerEvidence[1].events.splice(4, 1);
    record.events--;
  }],
  ['a repeated native effect', (_, native) => {
    const rows = tier(native, 'workers5').workerEvidence;
    rows[1].effect = rows[0].effect;
  }],
  ['a distinct but unexpected reference effect', (reference) => {
    tier(reference, 'workers10').workerEvidence[0].effect = effect('Untracked work');
  }],
  ['a native retry which executed the released attempt', (_, native) => {
    tier(native, 'workers1').workerEvidence[2].attempts[0].began = true;
  }],
  ['a refusal of the baseline board', (_, native) => refuse(native, 'tasks100')],
  ['an unexpected refusal status', (_, native) => refuse(native, 'tasks100000', 503)],
  ['a refusal without its retained-revision claim', (_, native) => {
    refuse(native, 'tasks100000');
    delete tier(native, 'tasks100000').unsupported;
  }],
  ['a refusal without its revision proof', (_, native) => {
    refuse(native, 'tasks100000');
    delete tier(native, 'tasks100000').refusal;
  }],
  ['a refusal which advanced the workspace revision', (_, native) => {
    refuse(native, 'tasks100000');
    tier(native, 'tasks100000').refusal.recovered = 2;
  }],
];

for (const [name, change] of corruptions) {
  test('rejects ' + name, () => {
    assert.throws(() => compare(change));
  });
}
