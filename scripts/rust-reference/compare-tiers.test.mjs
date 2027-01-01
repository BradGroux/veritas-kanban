import assert from 'node:assert/strict';
import test from 'node:test';
import { compare } from './compare-tiers.mjs';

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

function tier(workload, n) {
  if (workload === 'planning') {
    const counts = {
      preview: 6 * n,
      open: 5 * n,
      inboxDelay: 5 * n,
      submit: 10 * n,
      decisionDelay: 5 * n,
      decision: 5 * n,
      contest: 2,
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
      conflicts: 1,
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

function inputs(workload, engine) {
  return structuredClone([
    {
      workload,
      engine,
      clean: true,
      fixture: false,
      revision: 'a'.repeat(40),
      executableSha256: (engine === 'node' ? 'b' : 'c').repeat(64),
      nodeSha256: 'b'.repeat(64),
      arch: 'arm64',
      platform: 'darwin',
      node: 'v26',
      cores: 8,
      ...(workload === 'team'
        ? { memory: 12345, model: 'test', os: '27', budgets: teamBudgets }
        : { ram: 12345, cpu: 'test', release: '27', sqlite: '3', transport: 'local' }),
    },
    ...(workload === 'team' ? [2, 10, 25] : [1, 10, 100]).map((n) => tier(workload, n)),
  ]);
}
const encode = (rows) => Buffer.from(rows.map((row) => JSON.stringify(row)).join('\n'));
for (const workload of ['team', 'planning']) {
  test(workload + ' requires complete paired tiers and matching measurements', () => {
    const node = encode(inputs(workload, 'node'));
    const check = (mutate) => {
      const rust = inputs(workload, 'rust');
      mutate(rust);
      return compare(workload, node, encode(rust));
    };
    assert.equal(check(() => {}).rust.results.length, 3);
    for (const mutate of [
      (a) => a.pop(),
      (a) => (a[0].clean = false),
      (a) => (a[0].fixture = true),
      (a) => (a[0].arch = 'x64'),
      (a) => (a[0].engine = 'node'),
      (a) => a[2].resources.failedSamples++,
      (a) => a[3].resources.samples.pop(),
      (a) => (a[1].resources.samples[1].rssKiB = 101),
      (a) => Object.values(a[2].samples)[0].pop(),
      (a) => (Object.values(a[3].samples)[0][0] = -1),
    ])
      assert.throws(() => check(mutate));
    if (workload === 'team') {
      assert.throws(() => check((a) => a[1].duplicates++));
      assert.throws(() => check((a) => a[2].reviewLagMs++));
      assert.throws(() => check((a) => a[3].reads.p95++));
      assert.throws(() => check((a) => a[0].budgets.read++));
    } else {
      assert.throws(() => check((a) => (a[3].disk = 100000000)));
      assert.throws(() => check((a) => a[2].rounds--));
      assert.throws(
        () =>
          check((a) => {
            a[1].samples.restore[0] = 5000.001;
            a[1].metrics.restore = { count: 1, p95ms: 5000, maxms: 5000 };
          }),
        /restore budget exceeded/
      );
    }
  });
}
