// Synthetic measurements for release-verifier and comparator tests.
import { createHash } from 'node:crypto';

const defaultRevision = 'c'.repeat(40);
const defaultBinary = 'b'.repeat(64);
const syntheticDriver = 'a'.repeat(64);
const driverDigest = (binarySha256) =>
  binarySha256 === syntheticDriver ? 'f'.repeat(64) : syntheticDriver;
const host = { node: 'v26.15.1', platform: 'darwin', arch: 'arm64', cores: 10 };
const release = '27.2.0';
const cpu = 'Fixture CPU';
const ram = 34359738368;

const workerTiers = [1, 5, 10, 25];
export const boardTiers = [
  ['tasks100', 100, 1], ['tasks1000', 1000, 1], ['tasks10000', 10000, 1],
  ['tasks100000', 100000, 1], ['clients50', 100, 50], ['clients100', 100, 100],
];
const normalEvents = ['queued', 'leased', 'running', 'succeeded'];

function environment(engine, fixtureOnly, revision, binarySha256) {
  const driverSha256 = driverDigest(binarySha256);
  return {
    fixtureOnly, engine, clean: !fixtureOnly,
    sha256: engine === 'reference' ? driverSha256 : binarySha256,
    driverSha256, revision, ...host, os: release, model: cpu, ram, load: [1, 0.5, 0.25],
  };
}

export function timing(count) {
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

export function effect(label) {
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

export function scaleReport(engine, fixtureOnly, revision = defaultRevision, binarySha256 = defaultBinary) {
  const native = engine === 'native';
  const records = [environment(engine, fixtureOnly, revision, binarySha256)];
  if (fixtureOnly) {
    records.push(processes(1), {
      ...board('fixture', 100, 1, native ? 1 : 0),
      ...(native ? demand(1, true) : {}),
    });
    if (!native) records.push(demand(1, false));
    records.push({ ...board('combined', 100, 2, 1), processes: { ...processes(1), burstMs: 500 } });
    return records;
  }
  records.push(...boardTiers.map(([label, tasks, clients]) => board(label, tasks, clients)));
  for (const count of workerTiers) {
    records.push(processes(count), native
      ? { ...board('workers' + count, 100, 1, count), ...demand(count, true) }
      : demand(count, false));
  }
  records.push({ ...board('combined', 100000, 100, 25), processes: { ...processes(25), burstMs: 500 } });
  return records;
}

export const jsonl = (records) => records.map((record) => JSON.stringify(record)).join('\n') + '\n';

const resources = {
  wallMs: 500,
  sampleIntervalMs: 250,
  driverCpuMs: 90,
  sampledDescendantCpuMs: 20,
  sampledTreeCpuMs: 110,
  sampledPeakTreeRssKiB: 100,
  peakProcessCount: 2,
  successfulSamples: 3,
  failedSamples: 0,
  samples: [0, 250, 500].map((elapsedMs, i) => ({
    elapsedMs,
    rssKiB: i === 1 ? 100 : 50,
    processCount: i === 1 ? 2 : 1,
    descendantCpuMs: i * 10,
  })),
};
const teamBudgets = { read: 500, write: 750, lag: 1500, reconnect: 3000 };

function measuredTier(workload, n) {
  if (workload === 'planning') {
    const counts = {
      preview: 6 * n,
      open: 5 * n,
      inboxDelay: 5 * n,
      submit: 10 * n,
      decisionDelay: 5 * n,
      decision: 5 * n,
      contest: Math.min(n + 1, 20),
      backup: 1,
      restore: 1,
    };
    const samples = {},
      metrics = {};
    for (const [key, count] of Object.entries(counts)) {
      samples[key] = Array(count).fill(20);
      metrics[key] = { count, p95ms: 20, maxms: 20 };
    }
    return {
      scale: n,
      resources,
      metrics,
      samples,
      tasks: 6 * n,
      rounds: 5 * n,
      conflicts: counts.contest - 1,
      disk: 120,
      backup: 50,
      budgets: { preview: 500, inboxDelay: 500, decisionDelay: 500, decision: 750, restore: 5000 },
    };
  }
  const row = {
    clients: n,
    resources,
    interruptedEnrollmentRecovered: true,
    staleDraftRejectedAfterRestore: true,
    approvalsRestored: 2,
    reviewConflicts: 1,
    staleEditsRejected: 1,
    unique: n * 5,
    lost: 0,
    duplicates: 0,
    unexpectedDenials: 0,
    deniedAfterDemotion: 2,
    staleEditsAfterDemotion: 1,
    pass: true,
    dbBytes: 100,
    archiveBytes: 50,
    restartMs: 12,
    contentionMs: 3,
    reviewLagMs: 1500,
    samples: {},
  };
  for (const [key, count] of Object.entries({
    reads: n * 5,
    agentReads: 10,
    reviewWrites: 3,
    writes: n * 5,
    lag: 5,
    reconnect: 1,
  })) {
    row.samples[key] = Array(count).fill(30);
    row[key] = { n: key === 'reads' ? count + 10 : count, p95: 30, max: 30 };
  }
  return row;
}

export function tierReport(workload, engine, revision = defaultRevision, binarySha256 = defaultBinary) {
  const nodeSha256 = driverDigest(binarySha256);
  return structuredClone([
    {
      workload,
      engine,
      clean: true,
      fixture: false,
      revision,
      executableSha256: engine === 'node' ? nodeSha256 : binarySha256,
      nodeSha256,
      ...host,
      ...(workload === 'team'
        ? { memory: ram, model: cpu, os: release, budgets: teamBudgets }
        : { ram, cpu, release, sqlite: '3', transport: 'local' }),
    },
    ...(workload === 'team' ? [2, 10, 25] : [1, 10, 100]).map((n) => measuredTier(workload, n)),
  ]);
}

export function capacityFixtures(revision, binarySha256) {
  return {
    'team-node': jsonl(tierReport('team', 'node', revision, binarySha256)),
    'team-rust': jsonl(tierReport('team', 'rust', revision, binarySha256)),
    'planning-node': jsonl(tierReport('planning', 'node', revision, binarySha256)),
    'planning-rust': jsonl(tierReport('planning', 'rust', revision, binarySha256)),
    'scale-node': jsonl(scaleReport('reference', false, revision, binarySha256)),
    'scale-rust': jsonl(scaleReport('native', false, revision, binarySha256)),
  };
}
