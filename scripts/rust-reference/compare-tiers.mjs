// Compare recorded RS20 team or planning tiers. Never start a load from this command.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const team = { read: 500, write: 750, lag: 1500, reconnect: 3000 };
const planning = {
  preview: 500,
  inboxDelay: 500,
  decisionDelay: 500,
  decision: 750,
  restore: 5000,
};
const nonnegative = (n) => Number.isFinite(n) && n >= 0;
const positive = (n) => Number.isSafeInteger(n) && n > 0;

function distribution(values, count) {
  assert.ok(
    Array.isArray(values) && values.length === count && values.every(nonnegative),
    'Invalid raw sample count or timing'
  );
  const sorted = values.toSorted((a, b) => a - b);
  return { n: count, p95: sorted[Math.ceil(count * 0.95) - 1], max: sorted.at(-1) };
}

function checkTeam(row, n) {
  const { samples: s } = row;
  assert.equal(row.clients, n);
  for (const [field, expected] of Object.entries({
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
  }))
    assert.equal(row[field], expected, field);
  assert.ok(positive(row.archiveBytes) && positive(row.dbBytes));
  assert.ok([row.reviewLagMs, row.restartMs, row.contentionMs].every(nonnegative));
  assert.ok(row.reviewLagMs <= team.lag, 'Review notification budget exceeded');
  const counts = {
    reads: n * 5,
    agentReads: 10,
    reviewWrites: 3,
    writes: n * 5,
    lag: 5,
    reconnect: 1,
  };
  assert.deepEqual(Object.keys(s).sort(), Object.keys(counts).sort());
  const limits = {
    reads: team.read,
    agentReads: team.read,
    reviewWrites: team.write,
    writes: team.write,
    lag: team.lag,
    reconnect: team.reconnect,
  };
  const metrics = {};
  for (const [key, count] of Object.entries(counts)) {
    const result = distribution(s[key], count);
    metrics[key] =
      key === 'reads' ? distribution(s.reads.concat(s.agentReads), count + 10) : result;
    assert.deepEqual(row[key], metrics[key], key);
    assert.ok(
      (key === 'reviewWrites' ? result.max : metrics[key].p95) <= limits[key],
      key + ' budget exceeded'
    );
  }
  return {
    metrics,
    reviewLagMs: row.reviewLagMs,
    restartMs: row.restartMs,
    contentionMs: row.contentionMs,
    dbBytes: row.dbBytes,
    archiveBytes: row.archiveBytes,
    unique: row.unique,
    approvals: row.approvalsRestored,
  };
}

function checkPlanning(row, scale) {
  assert.equal(row.scale, scale);
  assert.equal(row.tasks, 6 * scale);
  assert.equal(row.rounds, 5 * scale);
  const contestants = Math.min(scale + 1, 20);
  assert.equal(row.conflicts, contestants - 1);
  assert.deepEqual(row.budgets, planning);
  assert.ok(positive(row.disk) && row.disk < 100000000 && positive(row.backup));
  const counts = {
    preview: row.tasks,
    open: row.rounds,
    inboxDelay: row.rounds,
    submit: row.rounds * 2,
    decisionDelay: row.rounds,
    decision: row.rounds,
    contest: contestants,
    backup: 1,
    restore: 1,
  };
  assert.deepEqual(Object.keys(row.samples).sort(), Object.keys(counts).sort());
  const metrics = {};
  for (const [key, count] of Object.entries(counts)) {
    const { p95, max } = distribution(row.samples[key], count);
    metrics[key] = { count, p95ms: +p95.toFixed(2), maxms: +max.toFixed(2) };
    if (Object.hasOwn(planning, key)) assert.ok(p95 <= planning[key], key + ' budget exceeded');
  }
  assert.deepEqual(row.metrics, metrics);
  return { metrics, disk: row.disk, backup: row.backup, tasks: row.tasks, rounds: row.rounds };
}

function parse(bytes, workload, expected, fixture) {
  const [header, ...rows] = bytes
    .toString('utf8')
    .trim()
    .split(/\r?\n/)
    .map((line) => JSON.parse(line));
  const { engine, executableSha256, ...common } = header;
  assert.equal(engine, expected);
  assert.equal(header.workload, workload);
  assert.equal(header.fixture, fixture);
  assert.match(header.revision, /^[a-f0-9]{40}$/);
  assert.equal(typeof header.clean, 'boolean');
  if (!fixture) assert.equal(header.clean, true, 'Measure from a clean checkout');
  for (const h of [header.nodeSha256, executableSha256]) assert.match(h, /^[a-f0-9]{64}$/);
  assert.equal(executableSha256 === header.nodeSha256, engine === 'node');
  for (const key of [
    'node',
    'arch',
    'platform',
    ...(workload === 'team' ? ['os', 'model'] : ['release', 'cpu', 'sqlite', 'transport']),
  ]) {
    assert.ok(typeof header[key] === 'string' && header[key].trim(), key);
  }
  assert.ok(positive(header.cores) && positive(workload === 'team' ? header.memory : header.ram));
  if (workload === 'team') assert.deepEqual(header.budgets, team);
  if (fixture) assert.deepEqual(rows.shift(), { timings: 'fixture check only' });
  const tiers = workload === 'team' ? [2, 10, 25] : [1, 10, 100];
  if (fixture) tiers.length = 1;
  assert.equal(rows.length, tiers.length, 'Incomplete or extra tiers');
  const results = rows.map((row, i) => {
    const r = row.resources;
    assert.ok(
      r &&
        r.wallMs > 0 &&
        Number.isFinite(r.wallMs) &&
        positive(r.sampledPeakTreeRssKiB) &&
        nonnegative(r.sampledTreeCpuMs),
      'Missing resources'
    );
    assert.equal(r.failedSamples, 0);
    assert.ok(
      positive(r.successfulSamples) &&
        r.successfulSamples >= 2 &&
        r.samples.length === r.successfulSamples
    );
    assert.equal(r.sampleIntervalMs, 250);
    assert.equal(r.samples[0].elapsedMs, 0);
    assert.equal(r.samples[0].descendantCpuMs, 0);
    assert.equal(r.samples.at(-1).elapsedMs, r.wallMs);
    assert.equal(r.samples.at(-1).descendantCpuMs, r.sampledDescendantCpuMs);
    assert.ok(nonnegative(r.driverCpuMs));
    assert.equal(
      r.sampledTreeCpuMs,
      Math.round((r.driverCpuMs + r.sampledDescendantCpuMs) * 1000) / 1000
    );
    assert.ok(
      r.samples.every(
        (s, j) =>
          positive(s.rssKiB) &&
          positive(s.processCount) &&
          nonnegative(s.elapsedMs) &&
          nonnegative(s.descendantCpuMs) &&
          (!j ||
            (s.elapsedMs >= r.samples[j - 1].elapsedMs &&
              s.descendantCpuMs >= r.samples[j - 1].descendantCpuMs))
      )
    );
    assert.equal(Math.max(...r.samples.map((s) => s.processCount)), r.peakProcessCount);
    assert.equal(Math.max(...r.samples.map((s) => s.rssKiB)), r.sampledPeakTreeRssKiB);
    const check = workload === 'team' ? checkTeam : checkPlanning;
    return {
      tier: tiers[i],
      ...check(row, tiers[i]),
      wallMs: r.wallMs,
      sampledTreeCpuMs: r.sampledTreeCpuMs,
      sampledPeakTreeRssKiB: r.sampledPeakTreeRssKiB,
    };
  });
  return {
    common,
    executableSha256,
    results,
    sha256: createHash('sha256').update(bytes).digest('hex'),
  };
}

export function compare(workload, left, right, fixture = false) {
  assert.ok(['team', 'planning'].includes(workload));
  const { common, ...node } = parse(left, workload, 'node', fixture);
  const { common: other, ...rust } = parse(right, workload, 'rust', fixture);
  assert.deepEqual(other, common, 'Host or build metadata differ');
  return { ...common, node, rust };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [workload, reference, native, mode, ...extra] = process.argv.slice(2);
  assert.ok(
    reference && native && (!mode || mode === '--fixture-check') && !extra.length,
    'Expected team|planning NODE.jsonl RUST.jsonl [--fixture-check]'
  );
  console.log(
    JSON.stringify(
      compare(workload, readFileSync(reference), readFileSync(native), mode === '--fixture-check')
    )
  );
}
